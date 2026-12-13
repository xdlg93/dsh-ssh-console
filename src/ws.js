/**
 * WebSocket 终端通道。
 *
 * 一个 WebSocket = 一个 SSH 会话。协议极简：
 *   服务端 → 客户端  JSON 控制帧
 *   服务端 → 客户端  二进制帧 = 终端输出
 *   客户端 → 服务端  JSON 控制帧（input / resize / password / close / trust）
 *
 * 用二进制帧传终端数据，避免 base64 把字节量膨胀 33%。
 */
import crypto from 'node:crypto'
import { SshSession } from './session.js'

/** 极小的 WebSocket 帧解析器：只处理插件需要的文本与二进制帧。 */
class FrameReader {
  #buffer = Buffer.alloc(0)
  #onMessage
  #onClose
  #closed = false

  constructor(onMessage, onClose) {
    this.#onMessage = onMessage
    this.#onClose = onClose
  }

  push(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    while (this.#buffer.length >= 2) {
      const first = this.#buffer[0]
      const second = this.#buffer[1]
      const opcode = first & 0x0f
      const masked = (second & 0x80) !== 0
      let length = second & 0x7f
      let offset = 2

      if (length === 126) {
        if (this.#buffer.length < 4) return
        length = this.#buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (this.#buffer.length < 10) return
        const big = this.#buffer.readBigUInt64BE(2)
        if (big > BigInt(16 * 1024 * 1024)) {
          this.#fail('帧过大')
          return
        }
        length = Number(big)
        offset = 10
      }

      const maskOffset = offset
      if (masked) offset += 4
      if (this.#buffer.length < offset + length) return

      let payload = this.#buffer.subarray(offset, offset + length)
      if (masked) {
        const mask = this.#buffer.subarray(maskOffset, maskOffset + 4)
        payload = Buffer.from(payload.map((byte, index) => byte ^ mask[index & 3]))
      }
      this.#buffer = this.#buffer.subarray(offset + length)

      if (opcode === 0x8) {
        this.#closed = true
        this.#onClose()
        return
      }
      if (opcode === 0x9) continue // ping：交给上层保活，这里忽略
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        this.#onMessage(payload, opcode === 0x2)
      }
    }
  }

  #fail(reason) {
    this.#closed = true
    this.#onClose(reason)
  }

  get closed() {
    return this.#closed
  }
}

/** 按 RFC 6455 编码一帧。服务端发出的帧不加掩码。 */
export function encodeFrame(payload, opcode) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  const length = data.length
  let header

  if (length < 126) {
    header = Buffer.alloc(2)
    header[1] = length
  } else if (length < 65536) {
    header = Buffer.alloc(4)
    header[1] = 126
    header.writeUInt16BE(length, 2)
  } else {
    header = Buffer.alloc(10)
    header[1] = 127
    header.writeBigUInt64BE(BigInt(length), 2)
  }
  header[0] = 0x80 | opcode
  return Buffer.concat([header, data])
}

/**
 * 完成 HTTP → WebSocket 升级握手，返回一个可以 send 的 socket 包装。
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:stream').Duplex} socket
 * @returns {boolean} 握手是否成功
 */
export function acceptUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key']
  if (!key) {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
    return false
  }
  const accept = crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64')

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  )
  return true
}

/**
 * 为一个已升级的 socket 建立 SSH 会话并桥接双向数据。
 *
 * @param {object} params
 * @param {import('node:stream').Duplex} params.socket 已升级的 socket
 * @param {import('node:http').IncomingMessage} params.req 原始请求（用于读 query）
 * @param {import('./store.js').HostStore} params.store
 * @param {object} params.config 插件配置
 */
export function bridgeSession({ socket, req, store, config, host }) {
  const url = new URL(req.url, 'http://localhost')
  const cols = Number(url.searchParams.get('cols')) || 120
  const rows = Number(url.searchParams.get('rows')) || 30

  let session

  const sendJson = obj => {
    if (socket.destroyed) return
    socket.write(encodeFrame(JSON.stringify(obj), 0x1))
  }
  const sendBinary = text => {
    if (socket.destroyed) return
    socket.write(encodeFrame(Buffer.from(text, 'utf8'), 0x2))
  }
  const shutdown = () => {
    if (socket.destroyed) return
    try {
      socket.end(encodeFrame(Buffer.alloc(0), 0x8))
    } catch {
      socket.destroy()
    }
  }

  session = new SshSession({
    host: host.host,
    port: host.port,
    username: host.username,
    cols,
    rows,
    knownHosts: store.knownHosts(),
    readyTimeoutMs: config.readyTimeoutMs,
    maxPasswordAttempts: config.maxPasswordAttempts,
    emit: event => {
      switch (event.type) {
        case 'output':
          sendBinary(event.data)
          break
        case 'need-password':
          sendJson({ type: 'need-password' })
          break
        case 'ready':
          sendJson({ type: 'ready' })
          break
        case 'shell-opened':
          sendJson({ type: 'shell-opened' })
          break
        case 'hostkey-unknown':
          sendJson({ type: 'hostkey-unknown', fingerprint: event.fingerprint })
          break
        case 'hostkey-changed':
          sendJson({
            type: 'hostkey-changed',
            oldFingerprint: event.oldFingerprint,
            newFingerprint: event.newFingerprint,
          })
          break
        case 'error':
          sendJson({ type: 'error', message: event.message })
          break
        case 'close':
          sendJson({ type: 'close' })
          shutdown()
          break
      }
    },
  })

  const reader = new FrameReader((payload, isBinary) => {
    if (isBinary) {
      // 二进制帧直接当终端输入（含密码字符，由前端决定何时提交）
      session.write(payload.toString('utf8'))
      return
    }
    let msg
    try {
      msg = JSON.parse(payload.toString('utf8'))
    } catch {
      return
    }
    switch (msg?.type) {
      case 'input':
        session.write(String(msg.data ?? ''))
        break
      case 'password':
        session.submitPassword(String(msg.data ?? ''))
        break
      case 'resize':
        session.resize(Number(msg.cols) || cols, Number(msg.rows) || rows)
        break
      case 'trust':
        // 保留兼容：正常路径下指纹确认走 REST，这里只是兜底。
        store.trustHostKey(host.host, host.port, String(msg.fingerprint ?? ''))
        sendJson({ type: 'trusted' })
        session.close()
        break
      case 'close':
        session.close()
        break
    }
  }, () => {
    session.close()
    socket.destroy()
  })

  socket.on('data', chunk => reader.push(chunk))
  socket.on('error', () => session.close())
  socket.on('close', () => session.close())

  sendJson({ type: 'hello', host: host.host, port: host.port, username: host.username })
  session.connect()
}
