/**
 * 独立测试服务器：不依赖 DSH，直接验证 REST + WebSocket + SSH 全链路。
 *
 * 用法：
 *   node test/dev-server.mjs
 * 然后：
 *   curl -X POST http://127.0.0.1:18099/api/dsh-ssh/sessions \
 *     -H 'content-type: application/json' \
 *     -d '{"hostId":"<打印出来的 id>","cols":120,"rows":30}'
 * 再用 wscat 或浏览器连 ws://127.0.0.1:18099/api/dsh-ssh/ws，
 * 第一条消息发 {"type":"attach","sessionId":"...","token":"..."}。
 */
import http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { HostStore } from '../src/store.js'
import { createRoutes } from '../src/routes.js'
import { SessionManager } from '../src/session-manager.js'
import { createWsGateway } from '../src/ws.js'

const PORT = 18099
const dataDir = path.join(os.tmpdir(), 'dsh-ssh-console-dev')
fs.rmSync(dataDir, { recursive: true, force: true })

const store = new HostStore(dataDir)
const config = {
  readyTimeoutMs: 300000,
  maxPasswordAttempts: 3,
  idleTimeoutMinutes: 30,
  detachGraceMinutes: 5,
  maxSessions: 8,
  scrollback: 2000,
  ringMaxBytes: 512 * 1024,
}
const logger = {
  info: (...args) => console.log(...args),
  warn: (...args) => console.warn(...args),
  error: (...args) => console.error(...args),
}
const manager = new SessionManager({ store, config, logger })
const gateway = createWsGateway({ manager, logger })
const handleRest = createRoutes({ store, manager })

// 预置一台本机，方便直接测试
const local = store.add({
  name: '本机',
  host: '127.0.0.1',
  port: 22,
  username: process.env.USER || 'xdl',
})

const server = http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/dsh-ssh')) return handleRest(req, res)
  res.writeHead(404)
  res.end('not found')
})

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost')
  if (url.pathname !== '/api/dsh-ssh/ws') {
    socket.destroy()
    return
  }
  gateway.handleUpgrade(req, socket, head)
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`dev server on http://127.0.0.1:${PORT}`)
  console.log(`预置主机 id = ${local.id}`)
  console.log(`创建会话：curl -X POST http://127.0.0.1:${PORT}/api/dsh-ssh/sessions -H 'content-type: application/json' -d '{"hostId":"${local.id}"}'`)
})

function shutdown() {
  manager.closeAll()
  gateway.close()
  manager.dispose()
  server.close(() => process.exit(0))
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
