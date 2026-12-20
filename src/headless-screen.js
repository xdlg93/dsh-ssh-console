/**
 * Host 侧的权威终端屏幕。
 *
 * 浏览器断线时 SSH 输出仍然写进这里，所以重新 attach 可以直接拿
 * snapshot，不需要客户端在断线期间保存全部输出。
 *
 * xterm 的 headless 包是 CJS，必须用默认导入取 Terminal；serialize
 * addon 依赖 proposed API，构造时要显式打开。
 */
import headless from '@xterm/headless'
import serialize from '@xterm/addon-serialize'

const { Terminal } = headless
const { SerializeAddon } = serialize

export class HeadlessScreen {
  #term
  #serializer
  #scrollback
  #pending = Promise.resolve()
  #pendingBytes = 0
  #disposed = false

  constructor({ cols = 120, rows = 30, scrollback = 2000 } = {}) {
    this.#scrollback = Math.max(0, Number(scrollback) || 0)
    this.#term = new Terminal({
      cols,
      rows,
      scrollback: this.#scrollback,
      allowProposedApi: true,
    })
    this.#serializer = new SerializeAddon()
    this.#term.loadAddon(this.#serializer)
  }

  get cols() {
    return this.#term.cols
  }

  get rows() {
    return this.#term.rows
  }

  /** 还在写队列里的 UTF-8 字节数，供 SessionManager 做背压。 */
  get pendingBytes() {
    return this.#pendingBytes
  }

  /**
   * 写入终端输出。内部串成 promise 链，snapshot 会等链上所有写入完成。
   * 返回的 promise 永远 resolve，写失败只记录在调用方，不阻断后续输出。
   */
  write(data) {
    if (this.#disposed) return this.#pending
    const text = String(data ?? '')
    if (!text) return this.#pending
    const bytes = Buffer.byteLength(text, 'utf8')
    this.#pendingBytes += bytes

    this.#pending = this.#pending.catch(() => {}).then(() => new Promise(resolve => {
      const done = () => {
        this.#pendingBytes = Math.max(0, this.#pendingBytes - bytes)
        resolve()
      }
      if (this.#disposed) {
        done()
        return
      }
      try {
        this.#term.write(text, done)
      } catch {
        done()
      }
    }))
    return this.#pending
  }

  resize(cols, rows) {
    if (this.#disposed) return
    this.#term.resize(cols, rows)
  }

  /** 序列化当前屏幕和 scrollback，并补一个光标定位序列。 */
  async snapshot() {
    await this.#pending
    if (this.#disposed) return ''
    const data = this.#serializer.serialize({ scrollback: this.#scrollback })
    const buffer = this.#term.buffer.active
    return data + `\x1b[${buffer.cursorY + 1};${buffer.cursorX + 1}H`
  }

  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    this.#term.dispose()
  }
}
