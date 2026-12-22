/**
 * REST 接口：主机、known_hosts 和会话控制面。
 *
 * 会话的创建、信任指纹、关闭都走这里。WebSocket 只负责 attach 和数据。
 * 这里刻意没有“保存密码”的接口，密码只在 WebSocket 的 auth 状态里。
 */

import { newId } from './store.js'
import { deletePrivateKey, keyRefFor, parsePrivateKey, savePrivateKey } from './credentials.js'

/** 读请求体，限制大小避免大包打满内存。 */
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** 主机对外视图：不返回凭据引用，只返回公钥元数据。 */
function publicHost(host) {
  if (!host) return host
  const { credentialKey, ...rest } = host
  return rest
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function integerInRange(value, min, max) {
  const number = Number(value)
  return Number.isInteger(number) && number >= min && number <= max ? number : null
}

/**
 * 构建前缀路由处理函数。
 * @param {{ store: import('./store.js').HostStore, manager: import('./session-manager.js').SessionManager }} deps
 */
export function createRoutes({ store, manager, credentials }) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost')
    const pathname = url.pathname.replace(/\/+$/, '')
    const segments = pathname.split('/').filter(Boolean) // ['api','dsh-ssh','hosts','h1']

    // 统一剥掉 /api/dsh-ssh 前缀
    const rest = segments.slice(2)

    try {
      // GET /sessions
      if (rest[0] === 'sessions' && rest.length === 1) {
        if (req.method === 'GET') return sendJson(res, 200, { sessions: manager.list() })
        if (req.method === 'POST') {
          const body = await readBody(req)
          const host = store.get(String(body?.hostId ?? ''))
          if (!host) return sendJson(res, 404, { error: '主机不存在' })

          const cols = body.cols === undefined ? 120 : integerInRange(body.cols, 1, 500)
          const rows = body.rows === undefined ? 30 : integerInRange(body.rows, 1, 200)
          if (cols === null) return sendJson(res, 400, { error: 'cols 必须是 1-500 的整数' })
          if (rows === null) return sendJson(res, 400, { error: 'rows 必须是 1-200 的整数' })

          return sendJson(res, 201, manager.create({ host, cols, rows }))
        }
        return sendJson(res, 405, { error: '不支持的方法' })
      }

      // DELETE /sessions/:id
      if (rest[0] === 'sessions' && rest.length === 2 && req.method === 'DELETE') {
        const id = decodeURIComponent(rest[1])
        manager.close(id, 'deleted')
        return sendJson(res, 200, { ok: true })
      }

      // POST /sessions/:id/trust
      if (rest[0] === 'sessions' && rest.length === 3 && rest[2] === 'trust' && req.method === 'POST') {
        const id = decodeURIComponent(rest[1])
        const body = await readBody(req)
        const fingerprint = String(body?.fingerprint ?? '').trim()
        if (!fingerprint.startsWith('SHA256:')) {
          return sendJson(res, 400, { error: '指纹格式应为 SHA256:...' })
        }
        manager.trust(id, fingerprint, body?.confirm === true)
        return sendJson(res, 200, { ok: true })
      }

      // GET /hosts
      if (rest[0] === 'hosts' && rest.length === 1) {
        if (req.method === 'GET') return sendJson(res, 200, { hosts: store.list().map(publicHost) })
        if (req.method === 'POST') {
          const body = await readBody(req, 128 * 1024)
          const id = newId('h')
          const authType = body?.authType === 'key' ? 'key' : 'password'
          let credentialKey
          let keyMeta
          if (authType === 'key') {
            const service = credentials?.()
            if (!service) return sendJson(res, 503, { error: 'DSH 凭据服务不可用', code: 'CREDENTIALS_UNAVAILABLE' })
            if (!body?.privateKey) return sendJson(res, 400, { error: '请粘贴私钥' })
            const parsed = parsePrivateKey(body.privateKey)
            credentialKey = keyRefFor(id)
            await savePrivateKey(service, id, parsed.privateKey)
            keyMeta = parsed.keyMeta
          }
          try {
            const host = store.add({ ...body, id, authType, credentialKey, keyMeta })
            return sendJson(res, 201, { host: publicHost(host) })
          } catch (err) {
            if (credentialKey) {
              try { await deletePrivateKey(credentials?.(), id) } catch { /* best effort */ }
            }
            throw err
          }
        }
        return sendJson(res, 405, { error: '不支持的方法' })
      }

      // /hosts/:id
      if (rest[0] === 'hosts' && rest.length === 2) {
        const id = decodeURIComponent(rest[1])
        if (req.method === 'GET') {
          const host = store.get(id)
          return host ? sendJson(res, 200, { host: publicHost(host) }) : sendJson(res, 404, { error: '主机不存在' })
        }
        if (req.method === 'PUT') {
          const body = await readBody(req, 128 * 1024)
          const existing = store.get(id)
          if (!existing) return sendJson(res, 404, { error: '主机不存在' })
          const authType = body?.authType === 'key' || body?.authType === 'password'
            ? body.authType
            : (existing.authType ?? 'password')
          let credentialKey = existing.credentialKey
          let keyMeta = existing.keyMeta
          if (authType === 'key') {
            const service = credentials?.()
            if (!service) return sendJson(res, 503, { error: 'DSH 凭据服务不可用', code: 'CREDENTIALS_UNAVAILABLE' })
            if (body?.privateKey) {
              const parsed = parsePrivateKey(body.privateKey)
              credentialKey = credentialKey || keyRefFor(id)
              await savePrivateKey(service, id, parsed.privateKey)
              keyMeta = parsed.keyMeta
            } else if (!credentialKey || !keyMeta) {
              return sendJson(res, 400, { error: '请粘贴私钥' })
            }
          }
          const host = store.update(id, { ...body, id, authType, credentialKey, keyMeta })
          return sendJson(res, 200, { host: publicHost(host) })
        }
        if (req.method === 'DELETE') {
          const removed = store.remove(id)
          if (removed.credentialKey) {
            try { await deletePrivateKey(credentials?.(), id) } catch { /* best effort */ }
          }
          return sendJson(res, 200, { ok: true })
        }
        return sendJson(res, 405, { error: '不支持的方法' })
      }

      // GET /known-hosts
      if (rest[0] === 'known-hosts' && rest.length === 1) {
        if (req.method === 'GET') {
          return sendJson(res, 200, { knownHosts: store.knownHosts() })
        }
        // 不再接受直接 POST 指纹：信任必须绑定到一条正在等待确认的会话，
        // 否则任何已认证的请求都能预先信任一个没有见过的密钥。
        return sendJson(res, 405, { error: '不支持的方法，请通过会话确认指纹' })
      }

      // DELETE /known-hosts/:hostPort
      if (rest[0] === 'known-hosts' && rest.length === 2 && req.method === 'DELETE') {
        const key = decodeURIComponent(rest[1])
        const index = key.lastIndexOf(':')
        if (index <= 0) return sendJson(res, 400, { error: '格式应为 host:port' })
        store.forgetHostKey(key.slice(0, index), Number(key.slice(index + 1)))
        return sendJson(res, 200, { ok: true })
      }

      return sendJson(res, 404, { error: '接口不存在' })
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status : 400
      return sendJson(res, status, {
        error: err?.message ?? String(err),
        ...(err?.code ? { code: err.code } : {}),
      })
    }
  }
}
