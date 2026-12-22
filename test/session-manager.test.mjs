import test from 'node:test'
import assert from 'node:assert/strict'
import { SessionManager } from '../src/session-manager.js'

class FakeScreen {
  constructor() {
    this.data = ''
    this.sizes = []
    this.disposed = false
  }

  write(data) {
    this.data += data
    return Promise.resolve()
  }

  resize(cols, rows) {
    this.sizes.push([cols, rows])
  }

  async snapshot() {
    return this.data
  }

  dispose() {
    this.disposed = true
  }
}

class FakeSsh {
  static instances = []

  constructor(opts) {
    this.opts = opts
    this.writes = []
    this.closed = false
    this.paused = false
    this.size = null
    this.password = null
    FakeSsh.instances.push(this)
  }

  connect() {}

  emit(event) {
    this.opts.emit(event)
  }

  write(data) {
    this.writes.push(data)
  }

  resize(cols, rows) {
    this.size = [cols, rows]
  }

  submitPassword(password) {
    this.password = password
    this.emit({ type: 'ready' })
    this.emit({ type: 'shell-opened' })
  }

  pause() {
    this.paused = true
  }

  resume() {
    this.paused = false
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.opts.emit({ type: 'close', reason: 'closed' })
  }
}

class FakeWs {
  constructor() {
    this.readyState = 1
    this.sent = []
    this.bufferedAmount = 0
    this.closed = null
  }

  send(data, opts) {
    this.sent.push({ data, opts })
  }

  close(code, reason) {
    this.readyState = 3
    this.closed = { code, reason }
  }
}

function makeManager(overrides = {}, options = {}) {
  FakeSsh.instances = []
  const known = {}
  const store = {
    knownHosts: () => ({ ...known }),
    trustHostKey: (host, port, fingerprint) => {
      known[`${host}:${port}`] = fingerprint
    },
  }
  let lastScreen = null
  const manager = new SessionManager({
    store,
    config: {
      readyTimeoutMs: 60000,
      maxPasswordAttempts: 3,
      idleTimeoutMinutes: 0,
      detachGraceMinutes: 5,
      maxSessions: 8,
      scrollback: 10,
      ringMaxBytes: 1024,
      ...overrides,
    },
    logger: { info() {}, warn() {}, error() {} },
    createSshSession: opts => new FakeSsh(opts),
    credentials: options.credentials,
    createScreen: () => {
      lastScreen = new FakeScreen()
      return lastScreen
    },
  })
  return { manager, store, known, screen: () => lastScreen }
}

const host = { id: 'h1', host: 'example.test', port: 22, username: 'alice' }

test('keeps the session alive across detach and replays or snapshots on attach', async () => {
  const { manager, known, screen } = makeManager()
  const created = manager.create({ host, cols: 80, rows: 24 })
  assert.ok(created.sessionId)
  assert.ok(created.attachToken)
  assert.equal(created.state, 'connecting')

  const ssh1 = FakeSsh.instances.at(-1)
  ssh1.emit({ type: 'hostkey', fingerprint: 'SHA256:new' })
  assert.equal(manager.list()[0].state, 'hostkey')

  const ws1 = new FakeWs()
  await manager.attach(created.sessionId, ws1, {
    token: created.attachToken,
    cols: 80,
    rows: 24,
    lastSeq: 0,
  })
  assert.equal(JSON.parse(ws1.sent[0].data).type, 'attached')
  assert.equal(JSON.parse(ws1.sent[0].data).state, 'hostkey')
  assert.equal(JSON.parse(ws1.sent[1].data).type, 'hostkey')

  manager.trust(created.sessionId, 'SHA256:new', false)
  assert.equal(known['example.test:22'], 'SHA256:new')

  const ssh2 = FakeSsh.instances.at(-1)
  assert.notEqual(ssh2, ssh1)
  ssh2.emit({ type: 'auth', attemptsLeft: 3 })
  manager.input(created.sessionId, 'p@ss word\r')
  assert.equal(ssh2.password, 'p@ss word')

  ssh2.emit({ type: 'output', data: 'hello' })
  assert.equal(screen().data, 'hello')
  const binary = ws1.sent.find(item => item.opts?.binary)
  assert.ok(binary, 'attached client should receive a binary output frame')
  assert.equal(binary.data.readUInt32BE(0), 1)
  assert.equal(binary.data.subarray(4).toString('utf8'), 'hello')

  manager.detach(created.sessionId, ws1)
  assert.equal(manager.list()[0].attached, false)
  assert.equal(ssh2.closed, false, 'detach must not close the SSH session')

  const ws2 = new FakeWs()
  await manager.attach(created.sessionId, ws2, {
    token: created.attachToken,
    cols: 80,
    rows: 24,
    lastSeq: 0,
  })
  assert.equal(JSON.parse(ws2.sent[0].data).type, 'attached')
  const replay = ws2.sent.find(item => item.opts?.binary)
  assert.ok(replay, 'ring replay should send the missing output frame')
  assert.equal(replay.data.readUInt32BE(0), 1)

  const ws3 = new FakeWs()
  await manager.attach(created.sessionId, ws3, {
    token: created.attachToken,
    cols: 80,
    rows: 24,
    lastSeq: 99,
  })
  const snapshot = ws3.sent.map(item => {
    if (typeof item.data !== 'string') return null
    return JSON.parse(item.data)
  }).find(msg => msg?.type === 'snapshot')
  assert.ok(snapshot, 'a lastSeq beyond the ring should produce a snapshot')
  assert.match(snapshot.data, /hello/)

  manager.close(created.sessionId, 'test')
  assert.equal(manager.list().length, 0)
  assert.equal(ssh2.closed, true)
  manager.dispose()
})

test('rejects a bad token and enforces maxSessions', async () => {
  const { manager } = makeManager({ maxSessions: 1 })
  const created = manager.create({ host, cols: 80, rows: 24 })

  await assert.rejects(
    manager.attach(created.sessionId, new FakeWs(), { token: 'wrong', cols: 80, rows: 24 }),
    err => err.status === 403 && err.code === 'BAD_TOKEN',
  )
  assert.throws(
    () => manager.create({ host: { ...host, id: 'h2' }, cols: 80, rows: 24 }),
    err => err.status === 429 && err.code === 'MAX_SESSIONS',
  )
  manager.close(created.sessionId, 'test')
  manager.dispose()
})

test('requires explicit confirmation for a changed host key', async () => {
  const { manager, known } = makeManager()
  const created = manager.create({ host, cols: 80, rows: 24 })
  const ssh = FakeSsh.instances.at(-1)
  ssh.emit({ type: 'hostkey', fingerprint: 'SHA256:new', changedFrom: 'SHA256:old' })

  const ws = new FakeWs()
  await manager.attach(created.sessionId, ws, {
    token: created.attachToken,
    cols: 80,
    rows: 24,
    lastSeq: 0,
  })
  const hostkey = ws.sent.map(item => JSON.parse(item.data)).find(msg => msg.type === 'hostkey')
  assert.equal(hostkey.changedFrom, 'SHA256:old')

  assert.throws(
    () => manager.trust(created.sessionId, 'SHA256:new', false),
    err => err.status === 400 && err.code === 'HOSTKEY_CHANGED_UNCONFIRMED',
  )
  assert.equal(known['example.test:22'], undefined)

  manager.trust(created.sessionId, 'SHA256:new', true)
  assert.equal(known['example.test:22'], 'SHA256:new')
  manager.close(created.sessionId, 'test')
  manager.dispose()
})

test('snapshots when the output ring has already dropped the client position', async () => {
  const { manager, screen } = makeManager({ ringMaxBytes: 5 })
  const created = manager.create({ host, cols: 80, rows: 24 })
  const ssh = FakeSsh.instances.at(-1)
  ssh.emit({ type: 'auth', attemptsLeft: 3 })
  manager.input(created.sessionId, 'pw\r')
  ssh.emit({ type: 'output', data: 'aaaa' })
  ssh.emit({ type: 'output', data: 'bbbb' })
  assert.equal(screen().data, 'aaaabbbb')

  const ws = new FakeWs()
  await manager.attach(created.sessionId, ws, {
    token: created.attachToken,
    cols: 80,
    rows: 24,
    lastSeq: 0,
  })
  const snapshot = ws.sent.map(item => {
    if (typeof item.data !== 'string') return null
    return JSON.parse(item.data)
  }).find(msg => msg?.type === 'snapshot')
  assert.ok(snapshot, 'truncated ring should force a snapshot')
  assert.match(snapshot.data, /aaaabbbb/)
  manager.close(created.sessionId, 'test')
  manager.dispose()
})

test('clamps resize before touching the screen and PTY', async () => {
  const { manager, screen } = makeManager()
  const created = manager.create({ host, cols: 80, rows: 24 })
  const ssh = FakeSsh.instances.at(-1)
  manager.resize(created.sessionId, -5, 9999)
  assert.deepEqual(screen().sizes.at(-1), [1, 200])
  assert.deepEqual(ssh.size, [1, 200])
  manager.close(created.sessionId, 'test')
  manager.dispose()
})

test('rejects oversized input', () => {
  const { manager } = makeManager()
  const created = manager.create({ host, cols: 80, rows: 24 })
  const ssh = FakeSsh.instances.at(-1)
  ssh.emit({ type: 'auth', attemptsLeft: 3 })
  assert.throws(
    () => manager.input(created.sessionId, 'x'.repeat(64 * 1024 + 1)),
    err => err.status === 413 && err.code === 'INPUT_TOO_LARGE',
  )
  manager.close(created.sessionId, 'test')
  manager.dispose()
})

test('snapshots when the client has no position', async () => {
  const { manager, screen } = makeManager()
  const created = manager.create({ host, cols: 80, rows: 24 })
  const ssh = FakeSsh.instances.at(-1)
  ssh.emit({ type: 'auth', attemptsLeft: 3 })
  manager.input(created.sessionId, 'pw\r')
  ssh.emit({ type: 'output', data: 'hello' })
  assert.equal(screen().data, 'hello')

  const ws = new FakeWs()
  await manager.attach(created.sessionId, ws, {
    token: created.attachToken,
    cols: 80,
    rows: 24,
  })
  const messages = ws.sent.map(item => typeof item.data === 'string' ? JSON.parse(item.data) : null)
  assert.ok(messages.some(msg => msg?.type === 'snapshot'), 'a fresh client should get a snapshot, not a full replay')
  const snapshot = messages.find(msg => msg?.type === 'snapshot')
  assert.match(snapshot.data, /hello/)
  manager.close(created.sessionId, 'test')
  manager.dispose()
})

test('closes immediately when the detach grace is zero', async () => {
  const { manager } = makeManager({ detachGraceMinutes: 0 })
  const created = manager.create({ host, cols: 80, rows: 24 })
  const ws = new FakeWs()
  await manager.attach(created.sessionId, ws, {
    token: created.attachToken,
    cols: 80,
    rows: 24,
  })
  manager.detach(created.sessionId, ws)
  assert.equal(manager.list().length, 0)
  manager.dispose()
})

test('pauses the SSH stream while the websocket is backed up', async () => {
  const { manager } = makeManager()
  const created = manager.create({ host, cols: 80, rows: 24 })
  const ws = new FakeWs()
  await manager.attach(created.sessionId, ws, {
    token: created.attachToken,
    cols: 80,
    rows: 24,
  })
  const ssh = FakeSsh.instances.at(-1)
  ws.bufferedAmount = 2 * 1024 * 1024
  ssh.emit({ type: 'output', data: 'x' })
  assert.equal(ssh.paused, true)

  ws.bufferedAmount = 0
  await new Promise(resolve => setTimeout(resolve, 180))
  assert.equal(ssh.paused, false)
  manager.close(created.sessionId, 'test')
  manager.dispose()
})

test('rejects trust when the session is not waiting for a host key', () => {
  const { manager } = makeManager()
  const created = manager.create({ host, cols: 80, rows: 24 })
  assert.throws(
    () => manager.trust(created.sessionId, 'SHA256:new', false),
    err => err.status === 409 && err.code === 'NOT_WAITING_HOSTKEY',
  )
  manager.close(created.sessionId, 'test')
  manager.dispose()
})


test('uses the private key from credentials for key hosts', async () => {
  const credentials = {
    async readRecord() {
      return { kind: 'grant', payload: { version: 1, privateKey: 'TEST-PRIVATE-KEY' } }
    },
  }
  const { manager } = makeManager({}, { credentials: () => credentials })
  const keyHost = { ...host, id: 'hkey', authType: 'key', credentialKey: 'dsh-ssh-console/hkey' }
  manager.create({ host: keyHost, cols: 80, rows: 24 })
  await new Promise(resolve => setImmediate(resolve))
  const ssh = FakeSsh.instances.at(-1)
  assert.ok(ssh)
  assert.equal(ssh.opts.authType, 'key')
  assert.equal(ssh.opts.privateKey, 'TEST-PRIVATE-KEY')
})

test('closes a key host when credentials has no key', async () => {
  const credentials = { async readRecord() { return undefined } }
  const { manager } = makeManager({}, { credentials: () => credentials })
  const keyHost = { ...host, id: 'hkey', authType: 'key', credentialKey: 'dsh-ssh-console/hkey' }
  manager.create({ host: keyHost, cols: 80, rows: 24 })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(FakeSsh.instances.length, 0)
  assert.equal(manager.list().length, 0)
})
