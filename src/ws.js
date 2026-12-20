/**
 * WebSocket 网关。
 *
 * 一个 WebSocket 只是一次 attach。会话在 SessionManager 里，socket 断开
 * 不会结束 SSH。协议见 P1 实现规格：
 *   attach / input / resize / trust / detach
 *   attached / snapshot / 二进制输出 / hostkey / auth / ready / trusted / closed / error
 */
import { WebSocketServer, WebSocket } from 'ws'

const ATTACH_TIMEOUT_MS = 10_000
const HEARTBEAT_MS = 30_000

function sendJson(ws, value) {
  if (ws.readyState !== WebSocket.OPEN) return
  try {
    ws.send(JSON.stringify(value))
  } catch {
    // socket 可能刚关闭。
  }
}

function sendError(ws, code, message) {
  sendJson(ws, { type: 'error', code, message })
}

/**
 * 创建 WS 网关。返回的 handleUpgrade 直接交给 DSH 的 registerUpgrade。
 */
export function createWsGateway({ manager, logger = console } = {}) {
  if (!manager) throw new Error('createWsGateway 需要 manager')

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 * 1024,
    perMessageDeflate: false,
  })

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate()
        continue
      }
      ws.isAlive = false
      try {
        ws.ping()
      } catch {
        // 下一轮会 terminate。
      }
    }
  }, HEARTBEAT_MS)
  heartbeat.unref?.()

  wss.on('error', err => {
    logger?.warn?.('[dsh-ssh-console] websocket server error', err?.message ?? err)
  })

  function onConnection(ws) {
    ws.isAlive = true
    ws.sessionId = null

    const attachTimer = setTimeout(() => {
      sendError(ws, 'ATTACH_TIMEOUT', '10 秒内没有收到 attach')
      try {
        ws.close(4000, 'attach timeout')
      } catch {
        // 已经关闭。
      }
    }, ATTACH_TIMEOUT_MS)
    attachTimer.unref?.()

    ws.on('pong', () => {
      ws.isAlive = true
    })

    ws.on('message', async (data, isBinary) => {
      if (isBinary) {
        sendError(ws, 'BAD_MESSAGE', '不支持二进制客户端消息')
        return
      }

      let msg
      try {
        msg = JSON.parse(data.toString('utf8'))
      } catch {
        sendError(ws, 'BAD_JSON', '消息不是合法 JSON')
        return
      }

      try {
        if (!ws.sessionId) {
          if (msg?.type !== 'attach') {
            sendError(ws, 'ATTACH_REQUIRED', '第一条消息必须是 attach')
            return
          }
          clearTimeout(attachTimer)
          const sessionId = String(msg.sessionId ?? '')
          ws.sessionId = sessionId
          try {
            await manager.attach(sessionId, ws, {
              token: msg.token,
              cols: msg.cols,
              rows: msg.rows,
              lastSeq: msg.lastSeq,
            })
          } catch (err) {
            // attach 失败时清掉身份，后续 close 不会误 detach 别人的会话。
            ws.sessionId = null
            throw err
          }
          return
        }

        switch (msg?.type) {
          case 'input':
            manager.input(ws.sessionId, String(msg.data ?? ''))
            break
          case 'resize':
            manager.resize(ws.sessionId, msg.cols, msg.rows)
            break
          case 'trust':
            manager.trust(ws.sessionId, String(msg.fingerprint ?? ''), msg.confirm === true)
            break
          case 'detach':
            manager.detach(ws.sessionId, ws)
            try {
              ws.close(1000, 'detached')
            } catch {
              // 已经关闭。
            }
            break
          default:
            sendError(ws, 'BAD_MESSAGE', `未知消息类型：${String(msg?.type)}`)
        }
      } catch (err) {
        const code = err?.code ?? 'REQUEST_FAILED'
        sendError(ws, code, err?.message ?? String(err))
        if (!ws.sessionId || [403, 404, 410].includes(err?.status)) {
          try {
            ws.close(1008, 'attach failed')
          } catch {
            // 已经关闭。
          }
        }
      }
    })

    ws.on('close', () => {
      clearTimeout(attachTimer)
      if (ws.sessionId) manager.detach(ws.sessionId, ws)
    })

    ws.on('error', err => {
      logger?.warn?.('[dsh-ssh-console] websocket error', err?.message ?? err)
    })
  }

  return {
    handleUpgrade(req, socket, head) {
      try {
        wss.handleUpgrade(req, socket, head, ws => onConnection(ws))
      } catch (err) {
        logger?.warn?.('[dsh-ssh-console] upgrade failed', err?.message ?? err)
        try {
          socket.destroy()
        } catch {
          // 已经关闭。
        }
      }
    },

    close() {
      clearInterval(heartbeat)
      for (const ws of wss.clients) {
        try {
          ws.terminate()
        } catch {
          // 已经关闭。
        }
      }
      try {
        wss.close()
      } catch {
        // 已经关闭。
      }
    },
  }
}
