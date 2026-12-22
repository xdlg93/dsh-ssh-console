/**
 * 一个 SSH 连接 = 一次 ssh2 Client + 一个 PTY。
 *
 * 这个类只负责 SSH 协议和认证，不碰 WebSocket，也不决定会话什么时候死。
 * 连接、认证、输出都通过事件交给 SessionManager。
 *
 * 密码只在这里短暂停留到认证完成，不写盘、不进日志。
 */
import crypto from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { Client } from 'ssh2'

/** 计算服务器公钥的 SHA256 指纹，格式与 OpenSSH 一致。 */
export function fingerprintOf(keyBuffer) {
  return 'SHA256:' + crypto.createHash('sha256').update(keyBuffer).digest('base64').replace(/=+$/, '')
}

/** known_hosts 的键。P1 继续用 host:port；IPv6 的歧义留到后续处理。 */
export function knownHostKey(host, port) {
  return `${host}:${port}`
}

/**
 * 一个 SSH 连接的生命周期。
 *
 * 事件：
 *   output       终端输出（已用 StringDecoder 解码）
 *   auth         需要密码，附带剩余尝试次数
 *   hostkey      主机密钥未知或变更
 *   ready        认证成功
 *   shell-opened PTY 已打开
 *   error        SSH 错误
 *   close        连接结束
 */
export class SshSession {
  #conn
  #stream
  #pendingPassword
  #attempts = 0
  #closed = false
  #hostkeyRejected = false
  #closeReason
  #emit
  #opts
  #stdoutDecoder = new StringDecoder('utf8')
  #stderrDecoder = new StringDecoder('utf8')
  #pendingInput = ''

  constructor(opts) {
    this.#opts = opts
    this.#emit = opts.emit
  }

  get closed() {
    return this.#closed
  }

  /** 开始连接。立即返回，进度通过事件汇报。 */
  connect() {
    const { host, port, username, knownHosts, readyTimeoutMs, maxPasswordAttempts, authType, privateKey } = this.#opts
    const conn = new Client()
    this.#conn = conn
    const trusted = knownHosts?.[knownHostKey(host, port)]

    conn.on('ready', () => {
      if (this.#closed) return
      // 认证完成后不再保留一份私钥字符串；ssh2 内部仍需使用的副本
      // 由 ssh2 自己管理。
      this.#opts.privateKey = undefined
      this.#emit({ type: 'ready' })
      this.openShell()
    })

    conn.on('error', err => {
      if (this.#closed) return
      // hostVerifier 拒绝后 ssh2 也会走 error。这不是致命错误，
      // 会话要留在 hostkey 状态，等用户确认指纹后重连。
      if (this.#hostkeyRejected) {
        this.finish('hostkey')
        return
      }
      this.#emit({ type: 'error', message: humanizeError(err, authType), fatal: true })
      this.finish('error')
    })

    conn.on('close', () => {
      if (!this.#closed) this.finish(this.#closeReason ?? 'closed')
    })

    const authHandler = (methodsLeft, partialSuccess, next) => {
      if (partialSuccess) {
        next(false)
        return
      }
      if (this.#attempts >= maxPasswordAttempts) {
        this.#emit({
          type: 'error',
          message: '密码错误次数过多，连接已断开。',
          fatal: true,
        })
        this.#closeReason = 'auth-failed'
        next(false)
        return
      }
      const attemptsLeft = maxPasswordAttempts - this.#attempts
      this.#attempts++
      this.#askPassword(next, attemptsLeft)
    }

    try {
      conn.connect({
        host,
        port,
        username,
        readyTimeout: readyTimeoutMs,
        ...(privateKey ? { privateKey } : {}),
        // key 认证交给 ssh2 的 privateKey 自动完成；有 authHandler 时
        // ssh2 会先问 handler，反而绕开 privateKey。
        ...(authType === 'key' ? {} : { authHandler }),

        // 定期发 SSH 心跳，减少 NAT 和中间设备回收空闲连接。
        keepaliveInterval: 15000,
        keepaliveCountMax: 4,

        // 主机指纹校验：首次连接把指纹交给用户确认，之后不匹配即阻断。
        hostVerifier: keyBuffer => {
          const fingerprint = fingerprintOf(keyBuffer)
          if (!trusted) {
            this.#hostkeyRejected = true
            this.#closeReason = 'hostkey'
            this.#emit({ type: 'hostkey', fingerprint })
            return false
          }
          if (trusted !== fingerprint) {
            this.#hostkeyRejected = true
            this.#closeReason = 'hostkey'
            this.#emit({ type: 'hostkey', fingerprint, changedFrom: trusted })
            return false
          }
          return true
        },

      })
    } catch (err) {
      this.#emit({ type: 'error', message: humanizeError(err, authType), fatal: true })
      this.finish('error')
    }
  }

  /**
   * 把密码提示写进终端输出，然后挂起等待用户输入。
   *
   * ssh2 的 authHandler 是同步回调，真正的提交发生在 submitPassword()。
   */
  #askPassword(next, attemptsLeft) {
    const { username, host } = this.#opts
    this.#emit({ type: 'output', data: `\r\n${username}@${host}'s password: ` })
    this.#pendingPassword = next
    this.#emit({ type: 'auth', attemptsLeft })
  }

  /**
   * 提交密码。密码只在参数和 next 回调之间停留，提交后立刻断开引用。
   * @returns 是否真的消费了这次输入。
   */
  submitPassword(password) {
    const next = this.#pendingPassword
    if (!next) return false
    this.#pendingPassword = undefined
    next({ type: 'password', username: this.#opts.username, password })
    password = undefined
    return true
  }

  /** 认证通过后申请 PTY 并开 shell。 */
  openShell() {
    const { cols = 120, rows = 30, term = 'xterm-256color' } = this.#opts
    this.#conn.shell({ term, cols, rows }, (err, stream) => {
      if (this.#closed) return
      if (err) {
        this.#emit({ type: 'error', message: `无法打开终端：${err.message}`, fatal: true })
        this.finish('shell-error')
        return
      }
      this.#stream = stream
      if (this.#pendingInput) {
        try {
          this.#stream.write(this.#pendingInput)
        } catch {
          // 流刚打开就失败时，下一次事件会收尾。
        }
        this.#pendingInput = ''
      }
      this.#emit({ type: 'shell-opened' })

      stream.on('data', chunk => {
        const text = this.#stdoutDecoder.write(chunk)
        if (text) this.#emit({ type: 'output', data: text })
      })
      stream.stderr.on('data', chunk => {
        const text = this.#stderrDecoder.write(chunk)
        if (text) this.#emit({ type: 'output', data: text })
      })
      stream.on('error', streamError => {
        if (this.#closed) return
        this.#emit({ type: 'error', message: streamError.message, fatal: true })
        this.finish('stream-error')
      })
      stream.on('close', () => {
        const tail = this.#stdoutDecoder.end()
        if (tail) this.#emit({ type: 'output', data: tail })
        const errTail = this.#stderrDecoder.end()
        if (errTail) this.#emit({ type: 'output', data: errTail })
        this.finish('shell-closed')
      })
    })
  }

  /** 把终端输入转发给远端 shell。 */
  write(data) {
    if (this.#closed) return
    if (!this.#stream) {
      // 认证刚成功、PTY 还没打开时用户可能已经敲键，先攒着。
      this.#pendingInput = (this.#pendingInput + String(data ?? '')).slice(-64 * 1024)
      return
    }
    try {
      this.#stream.write(data)
    } catch {
      // 流可能刚关闭，下一次事件会收尾。
    }
  }

  /** 窗口大小变化时同步给远端，否则 vim/htop 会画错。 */
  resize(cols, rows) {
    if (!this.#stream) return
    try {
      this.#stream.setWindow(rows, cols, 0, 0)
    } catch {
      // 同上。
    }
  }

  /** 背压：暂停/恢复 SSH 通道。 */
  pause() {
    try {
      this.#stream?.pause()
    } catch {
      // 忽略已关闭的流。
    }
  }

  resume() {
    try {
      this.#stream?.resume()
    } catch {
      // 忽略已关闭的流。
    }
  }

  /** 主动断开。幂等。 */
  close() {
    if (this.#closed) return
    this.#closeReason = 'closed-by-user'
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
    this.finish('closed-by-user')
  }

  /** 收尾：只触发一次 close 事件。 */
  finish(reason = 'closed') {
    if (this.#closed) return
    this.#closed = true
    this.#pendingPassword = undefined
    this.#pendingInput = ''
    this.#stream = undefined
    this.#opts.privateKey = undefined
    this.#emit({ type: 'close', reason })
  }
}

/** 把 ssh2 的错误消息换成用户看得懂的中文。 */
function humanizeError(err, authType) {
  const message = String(err?.message ?? err)
  if (authType === 'key' && /All configured authentication methods failed/i.test(message)) {
    return '公钥认证失败，请检查目标机的 authorized_keys。'
  }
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
