/**
 * 有字节上限的输出帧缓冲。
 *
 * 每个会话把终端输出按 seq 存进来。浏览器重新 attach 时，如果它记得
 * lastSeq，就从这里补发缺失的帧；如果帧已经被挤掉，调用方改发 snapshot。
 */
export class OutputRing {
  #maxBytes
  #frames = []
  #bytes = 0
  #newestSeq = 0

  constructor({ maxBytes = 512 * 1024 } = {}) {
    const limit = Number(maxBytes)
    this.#maxBytes = Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 512 * 1024
  }

  get oldestSeq() {
    return this.#frames[0]?.seq ?? 0
  }

  get newestSeq() {
    return this.#newestSeq
  }

  get bytes() {
    return this.#bytes
  }

  /** 追加一帧。空输出不占 seq，也不进缓冲。 */
  push(seq, data) {
    const text = String(data ?? '')
    if (!text) return
    const bytes = Buffer.byteLength(text, 'utf8')
    this.#frames.push({ seq, data: text, bytes })
    this.#bytes += bytes
    this.#newestSeq = seq

    // 至少保留一帧：单帧超过上限时也要能补发，否则客户端只能拿 snapshot。
    while (this.#bytes > this.#maxBytes && this.#frames.length > 1) {
      const removed = this.#frames.shift()
      this.#bytes -= removed.bytes
    }
  }

  /**
   * 返回 `seq` 之后的帧。
   *
   * `truncated` 只在客户端确实缺帧时为 true：客户端有 seq，下一帧是
   * seq+1；如果缓冲里最旧的一帧比 seq+1 还新，说明中间有洞。
   */
  since(seq) {
    const from = Number.isInteger(seq) && seq >= 0 ? seq : 0
    const oldestSeq = this.oldestSeq
    return {
      frames: this.#frames.filter(frame => frame.seq > from),
      truncated: from < oldestSeq - 1,
      oldestSeq,
      newestSeq: this.#newestSeq,
    }
  }

  clear() {
    this.#frames = []
    this.#bytes = 0
    this.#newestSeq = 0
  }
}
