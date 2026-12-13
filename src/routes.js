/**
 * REST 接口：主机的增删改查 + known_hosts 管理。
 *
 * 这里刻意没有"保存密码"的接口——密码只在 WebSocket 会话里用一次。
 */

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

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/**
 * 构建前缀路由处理函数。
 * @param {{ store: import('./store.js').HostStore }} deps
 */
export function createRoutes({ store }) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost')
    const pathname = url.pathname.replace(/\/+$/, '')
    const segments = pathname.split('/').filter(Boolean) // ['api','dsh-ssh','hosts','h1']

    // 统一剥掉 /api/dsh-ssh 前缀
    const rest = segments.slice(2)

    try {
      // GET /hosts
      if (rest[0] === 'hosts' && rest.length === 1) {
        if (req.method === 'GET') return sendJson(res, 200, { hosts: store.list() })
        if (req.method === 'POST') {
          const body = await readBody(req)
          return sendJson(res, 201, { host: store.add(body) })
        }
        return sendJson(res, 405, { error: '不支持的方法' })
      }

      // /hosts/:id
      if (rest[0] === 'hosts' && rest.length === 2) {
        const id = decodeURIComponent(rest[1])
        if (req.method === 'GET') {
          const host = store.get(id)
          return host ? sendJson(res, 200, { host }) : sendJson(res, 404, { error: '主机不存在' })
        }
        if (req.method === 'PUT') {
          const body = await readBody(req)
          return sendJson(res, 200, { host: store.update(id, body) })
        }
        if (req.method === 'DELETE') {
          store.remove(id)
          return sendJson(res, 200, { ok: true })
        }
        return sendJson(res, 405, { error: '不支持的方法' })
      }

      // GET /known-hosts
      if (rest[0] === 'known-hosts' && rest.length === 1) {
        if (req.method === 'GET') {
          return sendJson(res, 200, { knownHosts: store.knownHosts() })
        }
        // POST /known-hosts：信任一台主机的指纹。
        // 指纹确认发生在 SSH 握手失败之后，那时 WebSocket 已被服务端关闭，
        // 所以这一步必须走 REST，不能复用会话连接。
        if (req.method === 'POST') {
          const body = await readBody(req)
          const host = String(body?.host ?? '').trim()
          const port = Number(body?.port ?? 22)
          const fingerprint = String(body?.fingerprint ?? '').trim()
          if (!host) return sendJson(res, 400, { error: '缺少 host' })
          if (!Number.isInteger(port) || port < 1 || port > 65535) {
            return sendJson(res, 400, { error: '端口不合法' })
          }
          if (!fingerprint.startsWith('SHA256:')) {
            return sendJson(res, 400, { error: '指纹格式应为 SHA256:...' })
          }
          store.trustHostKey(host, port, fingerprint)
          return sendJson(res, 200, { ok: true })
        }
        return sendJson(res, 405, { error: '不支持的方法' })
      }

      // DELETE /known-hosts/:hostPort  （hostPort 形如 192.0.2.1:22，需 URL 编码）
      if (rest[0] === 'known-hosts' && rest.length === 2 && req.method === 'DELETE') {
        const key = decodeURIComponent(rest[1])
        const index = key.lastIndexOf(':')
        if (index <= 0) return sendJson(res, 400, { error: '格式应为 host:port' })
        store.forgetHostKey(key.slice(0, index), Number(key.slice(index + 1)))
        return sendJson(res, 200, { ok: true })
      }

      return sendJson(res, 404, { error: '接口不存在' })
    } catch (err) {
      return sendJson(res, 400, { error: err?.message ?? String(err) })
    }
  }
}
