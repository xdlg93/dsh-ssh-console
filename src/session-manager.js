/**
 * Host 侧会话管理器。
 *
 * SSH 连接、PTY、权威屏幕和输出缓冲都归它管。WebSocket 只是显示器：
 * 断开时 detach，重连时 attach。这样浏览器切后台、刷新页面都不会
 * 结束 SSH 会话，也不需要把密码存下来。
 */
import crypto from 'node:crypto'
import { SshSession } from './session.js'
import { HeadlessScreen } from './headless-screen.js'
import { OutputRing } from './output-ring.js'
import { readPrivateKey } from './credentials.js'

const WS_OPEN = 1
const HIGH_WATER = 1024 * 1024
const LOW_WATER = 256 * 1024
const MAX_INPUT_BYTES = 64 * 1024
const IDLE_TICK_MS = 60_000

export class ManagerError extends Error {
  constructor(message, status = 400, code = 'BAD_REQUEST') {
    super(message)
    this.name = 'ManagerError'
    this.status = status
    this.code = code
  }
}

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left ?? ''))
  const b = Buffer.from(String(right ?? ''))
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

function encodeOutputFrame(seq, data) {
  const body = Buffer.from(data, 'utf8')
  const header = Buffer.alloc(4)
  header.writeUInt32BE(seq >>> 0, 0)
  return Buffer.concat([header, body])
}

export class SessionManager {
  #store
  #config
  #logger
  #createSshSession
  #createScreen
  #credentials
  #sessions = new Map()
  #idleTimer = null
  #now

  constructor({
    store,
    config = {},
    logger = console,
    createSshSession,
    createScreen,
    credentials,
    now = Date.now,
  } = {}) {
    if (!store) throw new Error('SessionManager 需要 store')
    this.#store = store
    this.#logger = logger
    this.#now = now
    this.#config = {
      readyTimeoutMs: Number(config.readyTimeoutMs) || 300000,
      maxPasswordAttempts: Number(config.maxPasswordAttempts) || 3,
      idleTimeoutMinutes: Number(config.idleTimeoutMinutes) || 0,
      detachGraceMinutes: Number.isFinite(Number(config.detachGraceMinutes))
        ? Number(config.detachGraceMinutes)
        : 5,
      maxSessions: Number(config.maxSessions) || 8,
      scrollback: Number.isFinite(Number(config.scrollback)) ? Number(config.scrollback) : 2000,
      ringMaxBytes: Number(config.ringMaxBytes) || 512 * 1024,
    }
    this.#createSshSession = createSshSession ?? (opts => new SshSession(opts))
    this.#createScreen = createScreen ?? (opts => new HeadlessScreen(opts))
    this.#credentials = credentials ?? (() => undefined)

    if (this.#config.idleTimeoutMinutes > 0) {
      this.#idleTimer = setInterval(() => this.#sweepIdle(), IDLE_TICK_MS)
      this.#idleTimer.unref?.()
    }
  }

  /** 新建会话。SSH 连接异步启动，立即返回 id 和 attach token。 */
  create({ host, cols = 120, rows = 30 } = {}) {
    if (!host) throw new ManagerError('主机不存在', 404, 'HOST_NOT_FOUND')
    if (this.#sessions.size >= this.#config.maxSessions) {
      throw new ManagerError('会话数已达上限', 429, 'MAX_SESSIONS')
    }

    const id = crypto.randomUUID()
    const attachToken = crypto.randomBytes(24).toString('base64url')
    const session = {
      id,
      attachToken,
      hostId: host.id,
      host,
      cols: clampInt(cols, 1, 500, 120),
      rows: clampInt(rows, 1, 200, 30),
      state: { kind: 'connecting' },
      ssh: null,
      screen: null,
      ring: new OutputRing({ maxBytes: this.#config.ringMaxBytes }),
      seq: 0,
      attach: null,
      attaching: false,
      paused: false,
      passwordBuf: '',
      drainTimer: null,
      graceTimer: null,
      attachTimer: null,
      detachedAt: null,
      createdAt: this.#now(),
      lastInputAt: this.#now(),
      closing: false,
      closed: false,
    }

    try {
      session.screen = this.#createScreen({
        cols: session.cols,
        rows: session.rows,
        scrollback: this.#config.scrollback,
      })
    } catch (err) {
      throw new ManagerError(`无法创建终端屏幕：${err.message}`, 500, 'SCREEN_FAILED')
    }

    this.#sessions.set(id, session)
    // 客户端创建后一直不 attach（网络失败、页面立刻关闭）时不要留一条
    // 无人使用的 SSH 会话。
    session.attachTimer = setTimeout(() => {
      session.attachTimer = null
      if (!session.attach) this.close(id, 'attach-timeout')
    }, 60_000)
    session.attachTimer.unref?.()
    this.#log('info', 'session created', session)
    void this.#startSsh(session)
    return { sessionId: id, attachToken, state: session.state.kind }
  }

  /** 浏览器 attach。token 不匹配直接拒绝。 */
  async attach(id, ws, { token, cols, rows, lastSeq } = {}) {
    const session = this.#sessions.get(id)
    if (!session) throw new ManagerError('会话不存在', 404, 'SESSION_NOT_FOUND')
    if (session.closed || session.state.kind === 'closed') {
      throw new ManagerError('会话已结束', 410, 'SESSION_CLOSED')
    }
    if (!safeEqual(token, session.attachToken)) {
      throw new ManagerError('attach token 无效', 403, 'BAD_TOKEN')
    }

    // 新的 attach 顶掉旧的。旧 socket 的 close 事件会因为 identity
    // 不匹配而变成 no-op，不会误伤新连接。
    if (session.attach && session.attach !== ws) {
      try {
        session.attach.close(4001, 'replaced')
      } catch {
        // 旧连接可能已经关了。
      }
    }
    session.attach = ws
    session.attaching = true
    session.lastInputAt = this.#now()
    if (session.attachTimer) {
      clearTimeout(session.attachTimer)
      session.attachTimer = null
    }
    this.#clearGrace(session)
    if (session.paused) this.#scheduleDrain(session)

    this.resize(id, cols, rows)

    try {
      this.#sendJson(session, {
        type: 'attached',
        sessionId: id,
        state: session.state.kind,
        cols: session.cols,
        rows: session.rows,
        seq: session.seq,
      })
      this.#sendCurrentState(session)

      const hasLastSeq = Number.isInteger(lastSeq) && lastSeq >= 0
      const from = hasLastSeq ? lastSeq : 0
      const replay = session.ring.since(from)

      // 客户端给了位置且还在 ring 里，补帧即可。没有位置说明是新页面，
      // 直接发 snapshot，避免把整段历史重放一遍。
      if (hasLastSeq && from <= session.seq && !replay.truncated) {
        for (const frame of replay.frames) this.#sendOutput(session, frame.seq, frame.data)
        session.attaching = false
        return
      }

      // 否则发 snapshot，再补 snapshot 之后的帧。极端情况下 snapshot
      // 期间输出把 ring 挤爆，重取一次，最多三次。
      let snapshotSeq = session.seq
      let snapshot = ''
      let after = replay
      for (let attempt = 0; attempt < 3; attempt++) {
        snapshotSeq = session.seq
        snapshot = await session.screen.snapshot()
        after = session.ring.since(snapshotSeq)
        if (!after.truncated) break
      }

      if (session.attach !== ws || ws.readyState !== WS_OPEN) {
        session.attaching = false
        this.detach(id, ws)
        return
      }

      this.#sendJson(session, { type: 'snapshot', seq: snapshotSeq, data: snapshot })
      for (const frame of after.frames) this.#sendOutput(session, frame.seq, frame.data)
      session.attaching = false
    } catch (err) {
      session.attaching = false
      throw err
    }
  }

  /** WebSocket 断开：只 detach，SSH 连接继续活着。 */
  detach(id, ws) {
    const session = this.#sessions.get(id)
    if (!session || session.closed || session.attach !== ws) return
    session.attach = null
    session.attaching = false
    session.detachedAt = this.#now()
    if (session.drainTimer) {
      clearTimeout(session.drainTimer)
      session.drainTimer = null
    }
    if (session.paused) this.#scheduleDrain(session)

    const graceMs = Math.max(0, this.#config.detachGraceMinutes) * 60_000
    if (graceMs <= 0) {
      this.close(id, 'detached')
      return
    }
    session.graceTimer = setTimeout(() => {
      session.graceTimer = null
      if (!session.attach) this.close(id, 'detached-timeout')
    }, graceMs)
    session.graceTimer.unref?.()
    this.#log('info', 'session detached', session)
  }

  /** 终端输入。auth 状态在 Host 侧累积密码，支持多字符粘贴。 */
  input(id, data) {
    const session = this.#sessions.get(id)
    if (!session || session.closed) return false
    const text = String(data ?? '')
    if (!text) return false
    if (Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES) {
      throw new ManagerError('输入过大', 413, 'INPUT_TOO_LARGE')
    }

    session.lastInputAt = this.#now()

    if (session.state.kind === 'auth') {
      this.#feedPassword(session, text)
      return true
    }
    if (session.state.kind === 'ready') {
      session.ssh?.write(text)
      return true
    }
    return false
  }

  /** 窗口大小变化。clamp 后同时同步 headless screen 和 SSH PTY。 */
  resize(id, cols, rows) {
    const session = this.#sessions.get(id)
    if (!session || session.closed) return
    const nextCols = clampInt(cols, 1, 500, session.cols)
    const nextRows = clampInt(rows, 1, 200, session.rows)
    if (nextCols === session.cols && nextRows === session.rows) return
    session.cols = nextCols
    session.rows = nextRows
    session.screen?.resize(nextCols, nextRows)
    session.ssh?.resize(nextCols, nextRows)
  }

  /** 信任主机指纹。变更的指纹必须显式 confirm。 */
  trust(id, fingerprint, confirm = false) {
    const session = this.#sessions.get(id)
    if (!session) throw new ManagerError('会话不存在', 404, 'SESSION_NOT_FOUND')
    if (session.state.kind !== 'hostkey') {
      throw new ManagerError('当前会话不在等待指纹确认', 409, 'NOT_WAITING_HOSTKEY')
    }
    if (session.state.fingerprint !== fingerprint) {
      throw new ManagerError('指纹与会话中待确认的值不一致', 400, 'FINGERPRINT_MISMATCH')
    }
    if (session.state.changedFrom && confirm !== true) {
      throw new ManagerError('主机密钥已变更，需要显式确认', 400, 'HOSTKEY_CHANGED_UNCONFIRMED')
    }

    this.#store.trustHostKey(session.host.host, session.host.port, fingerprint)

    // 旧连接已经因为 hostVerifier 拒绝而结束；先清掉引用，
    // 它后续的 close 事件就不会再影响新连接。
    const old = session.ssh
    session.ssh = null
    try {
      old?.close()
    } catch {
      // 已经关闭。
    }

    session.state = { kind: 'connecting' }
    session.passwordBuf = ''
    this.#sendJson(session, { type: 'trusted' })
    this.#log('warn', 'host key trusted', session)
    void this.#startSsh(session)
  }

  /** 关闭会话。幂等。 */
  close(id, reason = 'closed') {
    const session = this.#sessions.get(id)
    if (!session || session.closed) return
    session.closed = true
    session.closing = true
    if (session.graceTimer) {
      clearTimeout(session.graceTimer)
      session.graceTimer = null
    }
    if (session.attachTimer) {
      clearTimeout(session.attachTimer)
      session.attachTimer = null
    }
    if (session.drainTimer) {
      clearTimeout(session.drainTimer)
      session.drainTimer = null
    }

    if (session.attach) {
      this.#sendJson(session, { type: 'closed', reason })
      try {
        session.attach.close(1000, 'closed')
      } catch {
        // 已经关闭。
      }
      session.attach = null
    }

    try {
      session.ssh?.close()
    } catch {
      // 已经关闭。
    }
    session.ssh = null
    session.screen?.dispose()
    session.screen = null
    session.passwordBuf = ''
    this.#sessions.delete(id)
    this.#log('info', `session closed: ${reason}`, session)
  }

  closeAll() {
    for (const id of [...this.#sessions.keys()]) this.close(id, 'plugin-unload')
  }

  list() {
    return [...this.#sessions.values()].map(session => ({
      id: session.id,
      hostId: session.hostId,
      state: session.state.kind,
      attached: Boolean(session.attach),
      createdAt: session.createdAt,
    }))
  }

  dispose() {
    if (this.#idleTimer) {
      clearInterval(this.#idleTimer)
      this.#idleTimer = null
    }
    this.closeAll()
  }

  async #startSsh(session) {
    let ssh
    try {
      let privateKey
      if (session.host.authType === 'key') {
        const credentials = this.#credentials()
        if (!credentials) {
          throw new ManagerError('DSH 凭据服务不可用', 503, 'CREDENTIALS_UNAVAILABLE')
        }
        privateKey = await readPrivateKey(credentials, session.host.id)
        if (session.closed || session.closing) return
      }
      ssh = this.#createSshSession({
        host: session.host.host,
        port: session.host.port,
        username: session.host.username,
        authType: session.host.authType ?? 'password',
        privateKey,
        cols: session.cols,
        rows: session.rows,
        knownHosts: this.#store.knownHosts?.() ?? {},
        readyTimeoutMs: this.#config.readyTimeoutMs,
        maxPasswordAttempts: this.#config.maxPasswordAttempts,
        emit: event => this.#onSshEvent(session, ssh, event),
      })
      session.ssh = ssh
      ssh.connect()
    } catch (err) {
      this.#log('error', `ssh start failed: ${err.message}`, session)
      this.#sendJson(session, {
        type: 'error',
        code: err?.code ?? 'SSH_START_FAILED',
        message: err.message,
      })
      this.close(session.id, err.message)
    }
  }

  #onSshEvent(session, source, event) {
    // 旧连接（比如 trust 之前的 hostkey 连接）的事件不能再影响会话。
    if (session.closed || session.ssh !== source) return

    switch (event.type) {
      case 'output':
        this.#appendOutput(session, event.data)
        break

      case 'auth':
        session.state = { kind: 'auth', attemptsLeft: event.attemptsLeft }
        session.passwordBuf = ''
        this.#sendJson(session, { type: 'auth', attemptsLeft: event.attemptsLeft })
        this.#log('info', 'password prompt', session)
        break

      case 'hostkey':
        session.state = {
          kind: 'hostkey',
          fingerprint: event.fingerprint,
          ...(event.changedFrom ? { changedFrom: event.changedFrom } : {}),
        }
        session.passwordBuf = ''
        this.#sendJson(session, {
          type: 'hostkey',
          fingerprint: event.fingerprint,
          ...(event.changedFrom ? { changedFrom: event.changedFrom } : {}),
        })
        this.#log('warn', event.changedFrom ? 'host key changed' : 'host key unknown', session)
        break

      case 'ready':
        session.state = { kind: 'ready' }
        session.passwordBuf = ''
        this.#sendJson(session, { type: 'ready' })
        this.#log('info', 'authenticated', session)
        break

      case 'shell-opened':
        // attach 时可能已经改过尺寸；PTY 真正打开后补一次，
        // 避免 vim/htop 按创建时的旧尺寸绘制。
        session.ssh?.resize(session.cols, session.rows)
        break

      case 'error':
        this.#log('error', `ssh error: ${event.message}`, session)
        this.#sendJson(session, { type: 'error', code: 'SSH_ERROR', message: event.message })
        if (event.fatal !== false) this.close(session.id, event.message)
        break

      case 'close':
        if (session.state.kind === 'hostkey') {
          session.ssh = null
          return
        }
        this.close(session.id, event.reason ?? 'ssh-closed')
        break
    }
  }

  #appendOutput(session, data) {
    const text = String(data ?? '')
    if (!text || session.closed) return
    const seq = ++session.seq
    session.ring.push(seq, text)
    session.screen?.write(text).catch(err => {
      this.#log('warn', `screen write failed: ${err.message}`, session)
    })
    if ((session.screen?.pendingBytes ?? 0) > HIGH_WATER && !session.paused) {
      session.paused = true
      session.ssh?.pause()
      this.#scheduleDrain(session)
    }
    if (session.attach && !session.attaching) this.#sendOutput(session, seq, text)
  }

  #sendOutput(session, seq, text) {
    const ws = session.attach
    if (!ws || ws.readyState !== WS_OPEN) return
    try {
      ws.send(encodeOutputFrame(seq, text), { binary: true })
    } catch {
      return
    }
    if (ws.bufferedAmount > HIGH_WATER && !session.paused) {
      session.paused = true
      session.ssh?.pause()
      this.#scheduleDrain(session)
    }
  }

  #scheduleDrain(session) {
    if (session.drainTimer || session.closed) return
    session.drainTimer = setTimeout(() => {
      session.drainTimer = null
      if (session.closed) return
      const ws = session.attach
      const wsBusy = Boolean(ws && ws.readyState === WS_OPEN && ws.bufferedAmount >= LOW_WATER)
      const screenBusy = (session.screen?.pendingBytes ?? 0) > LOW_WATER
      if (!wsBusy && !screenBusy) {
        session.paused = false
        session.ssh?.resume()
      } else {
        this.#scheduleDrain(session)
      }
    }, 100)
    session.drainTimer.unref?.()
  }

  #sendCurrentState(session) {
    const state = session.state
    if (state.kind === 'hostkey') {
      this.#sendJson(session, {
        type: 'hostkey',
        fingerprint: state.fingerprint,
        ...(state.changedFrom ? { changedFrom: state.changedFrom } : {}),
      })
    } else if (state.kind === 'auth') {
      this.#sendJson(session, { type: 'auth', attemptsLeft: state.attemptsLeft })
    } else if (state.kind === 'ready') {
      this.#sendJson(session, { type: 'ready' })
    }
  }

  #sendJson(session, value) {
    const ws = session.attach
    if (!ws || ws.readyState !== WS_OPEN) return
    try {
      ws.send(JSON.stringify(value))
    } catch {
      // socket 可能刚关闭。
    }
  }

  #feedPassword(session, text) {
    let buffer = session.passwordBuf
    for (const ch of text) {
      if (ch === '\r' || ch === '\n') {
        session.passwordBuf = ''
        session.ssh?.submitPassword(buffer)
        return
      }
      if (ch === '\x7f' || ch === '\b') {
        buffer = buffer.slice(0, -1)
        continue
      }
      if (ch >= ' ') buffer += ch
    }
    session.passwordBuf = buffer
  }

  #clearGrace(session) {
    if (!session.graceTimer) return
    clearTimeout(session.graceTimer)
    session.graceTimer = null
  }

  #sweepIdle() {
    const idleMs = this.#config.idleTimeoutMinutes * 60_000
    if (idleMs <= 0) return
    const now = this.#now()
    for (const session of [...this.#sessions.values()]) {
      if (now - session.lastInputAt >= idleMs) this.close(session.id, 'idle-timeout')
    }
  }

  #log(level, message, session) {
    const line = `[dsh-ssh-console] ${message}`
    const detail = session
      ? `${session.host.host}:${session.host.port} ${session.host.username} session=${session.id}`
      : ''
    const logger = this.#logger
    const fn = logger?.[level]
    if (typeof fn === 'function') {
      fn.call(logger, line, detail)
    } else if (typeof logger?.log === 'function') {
      logger.log(line, detail)
    }
  }
}
