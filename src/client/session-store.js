/**
 * 浏览器侧的会话视图。
 *
 * SSH 连接和权威屏幕在 Host 的 SessionManager 里。这里只保存
 * sessionId、attachToken 和 xterm 视图；WebSocket 断了就重新 attach。
 */
import { TerminalView, isDarkTheme } from './terminal.js'

export const API = '/api/dsh-ssh'
const SESSION_STORAGE_KEY = 'dsh-ssh-console.sessions'

/** 统一 REST 错误处理。 */
export async function api(path, init) {
  const res = await fetch(API + path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...init,
  })
  const text = await res.text()
  let body
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    throw new Error(text || `HTTP ${res.status}`)
  }
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
  return body
}

export class SessionStore {
  constructor() {
    this.sessions = new Map()   // hostId -> session
    this.listeners = new Set()
    this.openTabs = []
    this.activeTab = null
    this.restored = new Map()
    this.#restore()
  }

  #restore() {
    try {
      const raw = globalThis.sessionStorage?.getItem(SESSION_STORAGE_KEY)
      if (!raw) return
      const data = JSON.parse(raw)
      if (Array.isArray(data?.sessions)) {
        for (const item of data.sessions) {
          if (item?.hostId && item?.sessionId && item?.attachToken) {
            this.restored.set(item.hostId, item)
          }
        }
      }
      if (Array.isArray(data?.tabs)) this.openTabs = data.tabs
      this.activeTab = data?.active ?? null
    } catch {
      // sessionStorage 在隐私模式下可能不可用。
    }
  }

  #persist() {
    try {
      const sessions = [...this.sessions.values()]
        .filter(session => session.sessionId && session.attachToken)
        .map(session => ({
          hostId: session.hostId,
          sessionId: session.sessionId,
          attachToken: session.attachToken,
        }))
      globalThis.sessionStorage?.setItem(SESSION_STORAGE_KEY, JSON.stringify({
        sessions,
        tabs: this.openTabs,
        active: this.activeTab,
      }))
    } catch {
      // 存不下就算了，内存里的会话仍然可用。
    }
  }

  setTabs(tabs, active) {
    this.openTabs = tabs
    this.activeTab = active
    this.#persist()
    for (const fn of this.listeners) fn(null)
  }

  subscribe(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  #notify(hostId) {
    const session = hostId ? this.sessions.get(hostId) : null
    session?.hooks?.onStatus?.(session.status)
    for (const fn of this.listeners) fn(hostId)
  }

  get(hostId) {
    return this.sessions.get(hostId)
  }

  has(hostId) {
    return this.sessions.has(hostId)
  }

  /** 取一个会话对象。已有 sessionId 就 attach；没有就创建新会话。 */
  ensure(host, hooks) {
    const existing = this.sessions.get(host.id)
    if (existing) {
      existing.hooks = hooks
      if (!existing.ws && existing.sessionId && !existing.creating) this.#attach(existing)
      return existing
    }

    const restored = this.restored.get(host.id)
    const session = this.#newSession(host, hooks)
    this.sessions.set(host.id, session)

    if (restored) {
      session.sessionId = restored.sessionId
      session.attachToken = restored.attachToken
      session.status = 'detached'
      this.restored.delete(host.id)
      this.#attach(session)
    } else {
      this.#create(session)
    }
    return session
  }

  #newSession(host, hooks) {
    const session = {
      hostId: host.id,
      host,
      hooks,
      ws: null,
      term: null,
      sessionId: null,
      attachToken: null,
      lastSeq: null,
      status: 'connecting',
      message: '',
      pending: null,
      closed: false,
      creating: false,
      autoCreateTried: false,
    }
    session.term = new TerminalView({
      onInput: data => this.input(host.id, data),
      onResize: (cols, rows) => this.resize(host.id, cols, rows),
      dark: isDarkTheme(),
    })
    return session
  }

  async #create(session) {
    if (session.creating || session.closed) return
    session.creating = true
    try {
      const result = await api('/sessions', {
        method: 'POST',
        body: JSON.stringify({
          hostId: session.host.id,
          cols: session.term.cols,
          rows: session.term.rows,
        }),
      })
      if (session.closed) {
        try { await api(`/sessions/${encodeURIComponent(result.sessionId)}`, { method: 'DELETE' }) } catch {}
        return
      }
      session.sessionId = result.sessionId
      session.attachToken = result.attachToken
      session.status = result.state === 'ready' ? 'connected' : 'connecting'
      session.closed = false
      this.#persist()
      this.#notify(session.hostId)
      this.#attach(session)
    } catch (err) {
      session.status = 'error'
      session.message = err.message
      this.#notify(session.hostId)
    } finally {
      session.creating = false
    }
  }

  #attach(session) {
    if (!session.sessionId || !session.attachToken || session.closed) return
    if (session.ws && (session.ws.readyState === WebSocket.OPEN || session.ws.readyState === WebSocket.CONNECTING)) {
      return
    }
    if (session.ws) {
      try { session.ws.close() } catch {}
      session.ws = null
    }

    const url = new URL(`${API}/ws`, window.location.origin)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(url.toString())
    ws.binaryType = 'arraybuffer'
    session.ws = ws
    session.status = 'connecting'
    this.#notify(session.hostId)

    ws.onopen = () => {
      if (session.ws !== ws) return
      ws.send(JSON.stringify({
        type: 'attach',
        sessionId: session.sessionId,
        token: session.attachToken,
        cols: session.term.cols,
        rows: session.term.rows,
        lastSeq: session.lastSeq,
      }))
    }

    ws.onmessage = ev => {
      if (session.ws !== ws) return
      if (typeof ev.data !== 'string') {
        this.#onBinary(session, ev.data)
        return
      }
      let msg
      try { msg = JSON.parse(ev.data) } catch { return }
      this.#onMessage(session, msg)
    }

    ws.onerror = () => {
      if (session.ws !== ws) return
      if (session.status !== 'closed' && session.status !== 'error') {
        session.status = 'detached'
        this.#notify(session.hostId)
      }
    }

    ws.onclose = () => {
      if (session.ws !== ws) return
      session.ws = null
      if (session.status !== 'closed' && session.status !== 'error') {
        session.status = 'detached'
        this.#notify(session.hostId)
      }
    }
  }

  #onBinary(session, data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 4) return
    const bytes = new Uint8Array(data)
    const seq = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0)
    if (session.lastSeq !== null && seq <= session.lastSeq) return
    session.lastSeq = seq
    session.term?.write(new TextDecoder().decode(bytes.subarray(4)))
  }

  #onMessage(session, msg) {
    switch (msg?.type) {
      case 'attached':
        session.autoCreateTried = false
        session.status = msg.state === 'ready' ? 'connected' : (msg.state || 'connecting')
        this.#notify(session.hostId)
        break

      case 'snapshot':
        session.term?.reset()
        session.term?.write(String(msg.data ?? ''))
        if (Number.isInteger(msg.seq)) session.lastSeq = msg.seq
        this.#notify(session.hostId)
        break

      case 'hostkey':
        session.pending = {
          kind: msg.changedFrom ? 'changed' : 'unknown',
          fingerprint: msg.fingerprint,
          changedFrom: msg.changedFrom,
        }
        session.status = 'hostkey'
        this.#notify(session.hostId)
        break

      case 'auth':
        session.pending = null
        session.status = 'auth'
        session.term?.focus()
        this.#notify(session.hostId)
        break

      case 'ready':
        session.pending = null
        session.status = 'connected'
        this.#notify(session.hostId)
        break

      case 'trusted':
        session.pending = null
        session.status = 'connecting'
        this.#notify(session.hostId)
        break

      case 'closed':
        session.status = 'closed'
        session.message = msg.reason ?? ''
        session.pending = null
        session.sessionId = null
        session.attachToken = null
        session.lastSeq = null
        this.#persist()
        this.#notify(session.hostId)
        break

      case 'error': {
        const staleSession = Boolean(session.sessionId)
        if (['SESSION_CLOSED', 'SESSION_EXPIRED', 'SESSION_NOT_FOUND', 'BAD_TOKEN'].includes(msg.code)) {
          session.status = 'closed'
          session.message = msg.message ?? '会话已结束，请重新连接'
          session.pending = null
          session.sessionId = null
          session.attachToken = null
          session.lastSeq = null
          this.#persist()
          this.#notify(session.hostId)
          // 刷新页面后 Host 上的旧会话可能已经过期。不要只显示
          // “已断开”让用户再点一次，直接建一条新会话回到密码提示。
          if (staleSession && !session.closed && !session.autoCreateTried) {
            session.autoCreateTried = true
            this.#create(session)
          }
        } else {
          session.status = 'error'
          session.message = msg.message ?? '出错了'
          this.#notify(session.hostId)
        }
        break
      }
    }
  }

  input(hostId, data) {
    const session = this.sessions.get(hostId)
    const ws = session?.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify({ type: 'input', data }))
  }

  resize(hostId, cols, rows) {
    const session = this.sessions.get(hostId)
    const ws = session?.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify({ type: 'resize', cols, rows }))
  }

  /** 快捷键条的特殊键：交给 xterm 生成 onData。 */
  key(hostId, sequence) {
    const term = this.sessions.get(hostId)?.term
    if (!term) return
    term.input(sequence)
    term.focus()
  }

  /** 快捷键条的粘贴：xterm 负责 bracketed paste 和换行处理。 */
  paste(hostId, text) {
    const term = this.sessions.get(hostId)?.term
    if (!term) return
    term.paste(text)
    term.focus()
  }

  /** 信任指纹。会话继续用同一条 WebSocket，不销毁终端、不重连。 */
  async trust(session, fingerprint, confirm = false) {
    if (!session?.sessionId) return
    await api(`/sessions/${encodeURIComponent(session.sessionId)}/trust`, {
      method: 'POST',
      body: JSON.stringify({ fingerprint, confirm }),
    })
    session.pending = null
    this.#notify(session.hostId)
  }

  /** 取消指纹确认：删掉 Host 上的半开会话，保留终端内容。 */
  async cancel(session) {
    const id = session?.sessionId
    if (!session) return
    session.pending = null
    session.sessionId = null
    session.attachToken = null
    session.lastSeq = null
    session.status = 'closed'
    session.message = ''
    try { session.ws?.close() } catch {}
    session.ws = null
    this.#persist()
    this.#notify(session.hostId)
    if (id) {
      try { await api(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }) } catch {}
    }
  }

  /** 用户点重新连接。有 sessionId 就 attach，没有就新建会话。 */
  reconnect(session) {
    if (!session) return
    session.pending = null
    if (session.sessionId) {
      this.#attach(session)
      return
    }
    session.term?.reset()
    session.status = 'connecting'
    session.message = ''
    this.#create(session)
  }

  /** 只断开浏览器这一侧，Host 上的 SSH 会话保留。 */
  detach(hostId) {
    const session = this.sessions.get(hostId)
    if (!session) return
    const ws = session.ws
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ type: 'detach' })) } catch {}
    }
    try { ws?.close() } catch {}
    session.ws = null
    if (session.status !== 'closed' && session.status !== 'error') session.status = 'detached'
    this.#notify(hostId)
  }

  detachAll() {
    for (const hostId of [...this.sessions.keys()]) this.detach(hostId)
  }

  /** 关闭并删除会话。只有用户关标签或删主机时调用。 */
  async close(hostId) {
    const session = this.sessions.get(hostId)
    if (!session) return
    const id = session.sessionId
    session.closed = true
    try { session.ws?.close() } catch {}
    session.ws = null
    session.term?.dispose()
    this.sessions.delete(hostId)
    this.#persist()
    this.#notify(hostId)
    if (id) {
      try { await api(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }) } catch {}
    }
  }

  /** 页面回到前台：把没有 WebSocket 的会话重新接上。 */
  resumeAll() {
    for (const session of this.sessions.values()) {
      if (!session.ws && session.sessionId && !session.creating) this.#attach(session)
    }
  }

  /** 主题变了，xterm 只需要换 theme，不需要重建 DOM。 */
  repaintAll() {
    const dark = isDarkTheme()
    for (const session of this.sessions.values()) session.term?.setTheme(dark)
  }

  /** 插件卸载时只 detach；Host 的 grace 计时器会负责收尾。 */
  closeAll() {
    this.detachAll()
  }
}
