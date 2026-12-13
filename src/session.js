/**
 * 一个 SSH 会话 = 一次连接 + 一个 PTY。
 *
 * 交互模型和 MobaXterm 一致：
 *   连接后终端里直接出现 `user@host's password:`，用户输入后回车提交。
 *   输错就再问一次，最多 maxPasswordAttempts 次。
 *
 * 密码只在这个对象的内存里短暂存在，认证完成立即丢弃，不写盘、不进日志。
 */
import crypto from 'node:crypto'
import { Client } from 'ssh2'

/** 计算服务器公钥的 SHA256 指纹，格式与 OpenSSH 一致。 */
export function fingerprintOf(keyBuffer) {
  return 'SHA256:' + crypto.createHash('sha256').update(keyBuffer).digest('base64').replace(/=+$/, '')
}

/**
 * 一个会话的生命周期。
 *
 * 事件通过 `emit` 回调向上抛出，由 WebSocket 层翻译成帧：
 *   output    终端输出（含密码提示）
 *   ready     登录成功
 *   error     致命错误
 *   close     连接结束
 *   need-password  需要用户输入密码
 */
export class SshSession {
  #conn
  #stream
  #pendingPassword
  #attempts = 0
  #closed = false
  #emit
  #opts

  constructor(opts) {
    this.#opts = opts
    this.#emit = opts.emit
  }

  /** 会话是否已结束。 */
  get closed() {
    return this.#closed
  }

  /** 开始连接。立即返回，进度通过事件汇报。 */
  connect() {
    const { host, port, username, knownHosts, readyTimeoutMs, maxPasswordAttempts } = this.#opts
    const conn = new Client()
    this.#conn = conn
    const trusted = knownHosts[`${host}:${port}`]

    conn.on('ready', () => {
      this.#emit({ type: 'ready' })
      this.openShell()
    })

    conn.on('error', err => {
      // 用户主动断开时 ssh2 也会抛 "Client closed"，不必当成错误展示。
      if (this.#closed) return
      this.#emit({ type: 'error', message: humanizeError(err) })
      this.finish()
    })

    conn.on('close', () => this.finish())

    conn.connect({
      host,
      port,
      username,
      readyTimeout: readyTimeoutMs,

      // 定期发 SSH 层心跳，防止中间设备把空闲连接掐掉。
      // 手机切后台、NAT 网关超时都会让静默连接被回收，
      // 配上心跳后至少 SSH 这一层不会先死。
      keepaliveInterval: 15000,
      keepaliveCountMax: 4,

      // 主机指纹校验：首次连接把指纹交给用户确认，之后不匹配即阻断。
      hostVerifier: keyBuffer => {
        const fingerprint = fingerprintOf(keyBuffer)
        if (!trusted) {
          this.#emit({ type: 'hostkey-unknown', fingerprint })
          return false
        }
        if (trusted !== fingerprint) {
          this.#emit({ type: 'hostkey-changed', oldFingerprint: trusted, newFingerprint: fingerprint })
          return false
        }
        return true
      },

      // 交互式认证：先问密码，拿到再提交。
      authHandler: (methodsLeft, partialSuccess, next) => {
        if (partialSuccess) {
          next(false)
          return
        }
        if (this.#attempts >= maxPasswordAttempts) {
          this.#emit({
            type: 'output',
            data: `\r\n\x1b[31m密码错误次数过多，连接已断开。\x1b[0m\r\n`,
          })
          next(false)
          return
        }
        this.#attempts++
        this.#askPassword(next)
      },
    })
  }

  /**
   * 把密码提示当作普通终端输出发出去，然后挂起等待用户输入。
   *
   * 这里不 await：ssh2 的 authHandler 是同步回调，真正的提交发生在
   * 用户调用 submitPassword() 时。
   */
  #askPassword(next) {
    const { username, host } = this.#opts
    const prompt = `\r\n${username}@${host}'s password: `
    this.#emit({ type: 'output', data: prompt })
    this.#pendingPassword = next
    this.#emit({ type: 'need-password' })
  }

  /**
   * 用户提交密码。由 WebSocket 层在收到回车时调用。
   * @returns 是否真的消费了这次输入（没有等待中的密码时返回 false）。
   */
  submitPassword(password) {
    const next = this.#pendingPassword
    if (!next) return false
    this.#pendingPassword = undefined
    // 密码用回显关闭的终端行为：不往输出里写任何东西。
    next({ type: 'password', username: this.#opts.username, password })
    // 提交后立刻断开对密码字符串的引用，交给 GC。
    password = undefined
    return true
  }

  /** 认证通过后申请 PTY 并开 shell。 */
  openShell() {
    const { cols = 120, rows = 30, term = 'xterm-256color' } = this.#opts
    this.#conn.shell({ term, cols, rows }, (err, stream) => {
      if (err) {
        this.#emit({ type: 'error', message: `无法打开终端：${err.message}` })
        this.finish()
        return
      }
      this.#stream = stream
      this.#emit({ type: 'shell-opened' })

      stream.on('data', chunk => this.#emit({ type: 'output', data: chunk.toString('utf8') }))
      stream.stderr.on('data', chunk => this.#emit({ type: 'output', data: chunk.toString('utf8') }))
      stream.on('close', () => this.finish())
    })
  }

  /** 把终端输入转发给远端 shell。 */
  write(data) {
    if (this.#stream) this.#stream.write(data)
  }

  /** 窗口大小变化时同步给远端，否则 vim/htop 会画错。 */
  resize(cols, rows) {
    if (this.#stream) this.#stream.setWindow(rows, cols, 0, 0)
  }

  /** 主动断开。幂等。 */
  close() {
    if (this.#closed) return
    try {
      this.#stream?.close()
    } catch {
      // 流可能已经没了。
    }
    try {
      this.#conn?.end()
    } catch {
      // 同上。
    }
    this.finish()
  }

  /** 收尾：只触发一次 close 事件。 */
  finish() {
    if (this.#closed) return
    this.#closed = true
    this.#pendingPassword = undefined
    this.#stream = undefined
    this.#emit({ type: 'close' })
  }
}

/** 把 ssh2 的错误消息换成用户看得懂的中文。 */
function humanizeError(err) {
  const message = String(err?.message ?? err)
  if (/All configured authentication methods failed/i.test(message)) {
    return '认证失败：密码错误或该账号不允许密码登录'
  }
  if (/connect ECONNREFUSED/i.test(message)) {
    return '连接被拒绝：目标端口没有服务在监听'
  }
  if (/ETIMEDOUT|Timed out/i.test(message)) {
    return '连接超时：目标不可达或防火墙拦截'
  }
  if (/ENOTFOUND|getaddrinfo/i.test(message)) {
    return '无法解析主机名'
  }
  if (/Host denied|host key/i.test(message)) {
    return '主机指纹校验未通过，连接已阻断'
  }
  return message
}
