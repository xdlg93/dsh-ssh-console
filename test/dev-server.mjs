/**
 * 独立测试服务器：不依赖 DSH，直接验证 REST + WebSocket + SSH 全链路。
 *
 * 用法：
 *   node test/dev-server.mjs
 * 然后用 wscat / 浏览器连 ws://127.0.0.1:18099/api/dsh-ssh/ws?host=<id>
 */
import http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { HostStore } from '../src/store.js'
import { createRoutes } from '../src/routes.js'
import { acceptUpgrade, bridgeSession } from '../src/ws.js'

const PORT = 18099
const dataDir = path.join(os.tmpdir(), 'dsh-ssh-console-dev')
fs.rmSync(dataDir, { recursive: true, force: true })

const store = new HostStore(dataDir)
const config = { readyTimeoutMs: 60000, maxPasswordAttempts: 3 }
const handleRest = createRoutes({ store })

// 预置一台本机，方便直接测试
const local = store.add({ name: '本机', host: '127.0.0.1', port: 22, username: process.env.USER || 'xdl' })

const server = http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/dsh-ssh')) {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname !== '/api/dsh-ssh/ws') return handleRest(req, res)
  }
  res.writeHead(404)
  res.end('not found')
})

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://localhost')
  if (url.pathname !== '/api/dsh-ssh/ws') {
    socket.destroy()
    return
  }
  if (!acceptUpgrade(req, socket)) return
  const id = url.searchParams.get('host')
  const host = id ? store.get(id) : undefined
  if (!host) {
    socket.end()
    return
  }
  bridgeSession({ socket, req, store, config, host })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`dev server on http://127.0.0.1:${PORT}`)
  console.log(`预置主机 id = ${local.id}`)
})
