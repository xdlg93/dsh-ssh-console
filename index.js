/**
 * dsh-ssh-console 的 Host 半。
 *
 * 注册两条 webServer 路由：
 *   /api/dsh-ssh/*     主机与 known_hosts 的 REST 接口
 *   /api/dsh-ssh/ws    WebSocket 升级，一个连接一个 SSH 会话
 *
 * 密码不落盘：只在会话内存里停留到认证完成。
 */
import path from 'node:path'
import z from '@deepseek-ai/schemastery'
import { HostStore } from './src/store.js'
import { createRoutes } from './src/routes.js'
import { acceptUpgrade, bridgeSession } from './src/ws.js'

export const inject = ['webServer']

export const Config = z.object({
  // 连接超时要留足用户在终端里输密码的时间，默认 60 秒。
  readyTimeoutMs: z.number().default(60000),
  // 单次连接最多允许输错几次密码，超过即断开。
  maxPasswordAttempts: z.number().default(3),
  // 主机列表存放目录，留空表示 $DSH_HOME/dsh-ssh-console。
  dataDir: z.string().default(''),
  // 会话空闲多久后自动断开（分钟）。0 表示不自动断开。
  // 必须 volatile：浏览器端靠 SyncedConfig 读取，而它只同步 volatile 字段。
  idleTimeoutMinutes: z.number().default(30).volatile(),
})

/** 解析数据目录：优先配置值，其次 $DSH_HOME，最后 ~/.dsh。 */
function resolveDataDir(config) {
  if (config.dataDir) return config.dataDir
  const home = process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh')
  return path.join(home, 'dsh-ssh-console')
}

export function apply(ctx, config) {
  const store = new HostStore(resolveDataDir(config))
  const handleRest = createRoutes({ store })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/api/dsh-ssh',
    handler: handleRest,
  }), 'ssh-console: rest routes')

  ctx.effect(() => ctx.webServer.registerUpgrade({
    kind: 'exact',
    path: '/api/dsh-ssh/ws',
    handler: (req, socket) => {
      if (!acceptUpgrade(req, socket)) return

      // 从 query 里取主机 id，找不到就明确报错而不是静默挂起。
      const url = new URL(req.url, 'http://localhost')
      const id = url.searchParams.get('host')
      const host = id ? store.get(id) : undefined
      if (!host) {
        socket.write(Buffer.from(JSON.stringify({ type: 'error', message: '主机不存在' })))
        socket.end()
        return
      }

      bridgeSession({ socket, req, store, config, host })
    },
  }), 'ssh-console: terminal websocket')
}
