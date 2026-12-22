/**
 * dsh-ssh-console 的 Host 半。
 *
 * 注册两条 webServer 路由：
 *   /api/dsh-ssh/*     主机、known_hosts、会话控制面
 *   /api/dsh-ssh/ws    WebSocket attach 通道
 *
 * SSH 会话归 SessionManager 所有，WebSocket 断开只 detach，不结束会话。
 * 密码不落盘：只在认证期间存在内存里。
 */
import path from 'node:path'
import z from '@deepseek-ai/schemastery'
import { HostStore } from './src/store.js'
import { createRoutes } from './src/routes.js'
import { SessionManager } from './src/session-manager.js'
import { createWsGateway } from './src/ws.js'

export const inject = ['webServer']

export const Config = z.object({
  // 连接超时要留足用户在终端里输密码的时间，默认 5 分钟。
  readyTimeoutMs: z.number().default(300000),
  // 单次连接最多允许输错几次密码，超过即断开。
  maxPasswordAttempts: z.number().default(3),
  // 主机列表存放目录，留空表示 $DSH_HOME/dsh-ssh-console。
  dataDir: z.string().default(''),
  // 会话空闲多久后自动断开（分钟）。0 表示不自动断开。
  // 保持 volatile：老版本的 Client 仍然读它；新版本由 Host 自己计时。
  idleTimeoutMinutes: z.number().default(30).volatile(),
  // 浏览器断开后，SSH 会话保留多久（分钟）。0 表示立刻关闭。
  detachGraceMinutes: z.number().default(5),
  // 同时存在的 SSH 会话上限。
  maxSessions: z.number().default(8),
  // Host 侧终端保留的 scrollback 行数。
  scrollback: z.number().default(2000),
  // 输出 ring 的字节上限。
  ringMaxBytes: z.number().default(512 * 1024),
})

/** 解析数据目录：优先配置值，其次 $DSH_HOME，最后 ~/.dsh。 */
function resolveDataDir(config) {
  if (config.dataDir) return config.dataDir
  const home = process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh')
  return path.join(home, 'dsh-ssh-console')
}

export function apply(ctx, config) {
  const store = new HostStore(resolveDataDir(config))
  const logger = ctx.logger ?? console
  const credentials = () => ctx.get('credentials')
  const manager = new SessionManager({ store, config, logger, credentials })
  const gateway = createWsGateway({ manager, logger })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/api/dsh-ssh',
    handler: createRoutes({ store, manager, credentials }),
  }), 'ssh-console: rest routes')

  ctx.effect(() => ctx.webServer.registerUpgrade({
    kind: 'exact',
    path: '/api/dsh-ssh/ws',
    handler: (req, socket, head) => gateway.handleUpgrade(req, socket, head),
  }), 'ssh-console: terminal websocket')

  ctx.effect(() => () => {
    manager.closeAll()
    gateway.close()
    manager.dispose()
  }, 'ssh-console: close sessions on unload')
}
