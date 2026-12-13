/**
 * dsh-ssh-console 的 Client 半。
 *
 * 侧栏「SSH」入口列出主机，点一下在主区打开一个终端标签。
 * 终端连上后自己会显示 `user@host's password:`，输密码回车即可登录，
 * 和 MobaXterm 一样。
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-console',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useMemo } = React

    // ═══ 终端实现（内联，模块表拿不到 xterm） ═══
// ── 颜色表 ──────────────────────────────────────────────────────────────
const BASE_16 = [
  '#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
  '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff',
]

/** 256 色表：前 16 是 ANSI，16-231 是 6×6×6 立方，232-255 是灰阶。 */
const PALETTE_256 = (() => {
  const table = [...BASE_16]
  const steps = [0, 95, 135, 175, 215, 255]
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        table.push(`rgb(${steps[r]},${steps[g]},${steps[b]})`)
      }
    }
  }
  for (let i = 0; i < 24; i++) {
    const v = 8 + i * 10
    table.push(`rgb(${v},${v},${v})`)
  }
  return table
})()

/** 默认样式。 */
function defaultStyle() {
  return { fg: null, bg: null, bold: false, italic: false, underline: false, inverse: false, dim: false }
}

/** 判断字符是否占两列（中文、全角标点、emoji 等）。 */
function isWide(code) {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  )
}

/**
 * 终端模型 + 渲染。
 *
 * 内部维护一个「单元格」网格，每个单元格记字符和样式。
 * 渲染时按行拼成 HTML，用 span 承载样式。
 */
class LightTerminal {
  #lineCache = []
  #rafPending = false
  #styleCache = new Map()
  #scrollPainted = -1
  #charWidthCache = 0

  constructor(container, { cols = 120, rows = 30, onInput, onResize } = {}) {
    this.container = container
    this.cols = cols
    this.rows = rows
    this.onInput = onInput
    this.onResize = onResize

    this.cursorX = 0
    this.cursorY = 0
    this.style = defaultStyle()
    this.wrapPending = false

    this.scrollback = []      // 滚出屏幕的完整行
    this.maxScrollback = 2000
    this.screen = this.#blankScreen()
    this.savedCursor = { x: 0, y: 0 }
    this.alternate = null      // 备用屏幕内容

    this.charWidth = 8
    this.parserState = 'text'  // text | esc | csi | osc
    this.csiBuffer = ''
    this.decoder = new TextDecoder('utf-8')

    this.#buildDom()
    this.#bindInput()
    this.#bindResize()
    this.render()
  }

  // ── DOM ───────────────────────────────────────────────────────────────
  #buildDom() {
    const root = document.createElement('div')
    root.className = 'dsh-ssh-term'
    root.style.cssText = [
      'position:relative',
      'overflow-y:auto',
      'overflow-x:hidden',
      'background:var(--dsw-alias-bg-base, #1e1e1e)',
      'color:var(--dsw-alias-text-l1, #d4d4d4)',
      'font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
      'font-size:13px',
      'line-height:1.25',
      'padding:8px 10px',
      'box-sizing:border-box',
      'outline:none',
      'white-space:pre-wrap',
      'overflow-wrap:anywhere',
      'word-break:break-all',
      'height:100%',
      'cursor:text',
    ].join(';')

    const pre = document.createElement('pre')
    pre.style.cssText = 'margin:0;font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-all;'
    root.appendChild(pre)

    // 隐藏的输入捕获层：让移动端和输入法也能正常输入
    const sink = document.createElement('textarea')
    sink.setAttribute('autocapitalize', 'off')
    sink.setAttribute('autocorrect', 'off')
    sink.setAttribute('spellcheck', 'false')
    sink.style.cssText = 'position:absolute;opacity:0;width:1px;height:1px;left:0;top:0;border:0;padding:0;resize:none;'
    root.appendChild(sink)

    this.root = root
    this.pre = pre
    this.sink = sink
    this.container.appendChild(root)
  }

  #bindInput() {
    this.root.tabIndex = 0
    this.root.addEventListener('mousedown', e => {
      // 允许选中复制；只有没选中文本时才抢焦点
      if (window.getSelection()?.toString()) return
      e.preventDefault()
      this.root.focus()
      this.sink.focus({ preventScroll: true })
    })

    this.root.addEventListener('keydown', e => {
      const seq = encodeKey(e)
      if (seq === null) return
      e.preventDefault()
      this.onInput?.(seq)
    })

    // 粘贴：多行内容原样送过去，shell 会按行执行
    this.root.addEventListener('paste', e => {
      e.preventDefault()
      const text = e.clipboardData?.getData('text') ?? ''
      if (text) this.onInput?.(text.replace(/\r?\n/g, '\r'))
    })

    // 输入法：只在组合结束时提交
    this.sink.addEventListener('compositionend', e => {
      if (e.data) this.onInput?.(e.data)
      this.sink.value = ''
    })
  }

  #bindResize() {
    const measure = () => {
      const rect = this.root.getBoundingClientRect()
      // 标签被隐藏时宽高为 0，此时不能重算行列，否则会把远端 PTY 压成 20x5。
      if (rect.width < 40 || rect.height < 40) return
      const charWidth = this.#charWidth()
      const lineHeight = parseFloat(getComputedStyle(this.root).lineHeight) || 17
      const cols = Math.max(20, Math.floor((rect.width - 20) / charWidth))
      const rows = Math.max(5, Math.floor((rect.height - 16) / lineHeight))
      if (cols !== this.cols || rows !== this.rows) {
        this.cols = cols
        this.rows = rows
        this.screen = this.#fitScreen(this.screen)
        this.cursorX = Math.min(this.cursorX, cols - 1)
        this.cursorY = Math.min(this.cursorY, rows - 1)
        this.onResize?.(cols, rows)
        this.render()
      }
    }
    // ResizeObserver 在拖窗口时每帧都可能触发，而 measure 里的
    // getBoundingClientRect 会强制同步重排；合并到下一帧再量。
    let scheduled = false
    const schedule = () => {
      if (scheduled) return
      scheduled = true
      const run = () => { scheduled = false; measure() }
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
      else setTimeout(run, 16)
    }
    this.observer = new ResizeObserver(schedule)
    this.observer.observe(this.root)
    this.measure = schedule
  }

  /**
   * 单字符宽度。
   *
   * 首次用隐藏探针量一次就缓存下来：这个值只随字号变化，
   * 而 ResizeObserver 在拖窗口时会连续触发，每次插删探针都会强制重排。
   */
  #charWidth() {
    if (this.#charWidthCache) return this.#charWidthCache
    const probe = document.createElement('span')
    probe.style.cssText = 'position:absolute;visibility:hidden;font:inherit;white-space:pre;'
    probe.textContent = 'MMMMMMMMMM'
    this.pre.appendChild(probe)
    const width = probe.getBoundingClientRect().width / 10
    probe.remove()
    this.#charWidthCache = width || 8
    this.charWidth = this.#charWidthCache
    return this.#charWidthCache
  }

  // ── 屏幕模型 ──────────────────────────────────────────────────────────
  #blankScreen() {
    return Array.from({ length: this.rows }, () => Array.from({ length: this.cols }, () => ({ ch: ' ', style: defaultStyle() })))
  }

  /** 尺寸变化后把旧内容裁/补到新网格。 */
  #fitScreen(old) {
    const next = this.#blankScreen()
    for (let y = 0; y < Math.min(old.length, this.rows); y++) {
      for (let x = 0; x < Math.min(old[y].length, this.cols); x++) next[y][x] = old[y][x]
    }
    return next
  }

  #scrollUp() {
    const line = this.screen.shift()
    if (this.alternate === null) {
      this.scrollback.push(line)
      if (this.scrollback.length > this.maxScrollback) this.scrollback.shift()
    }
    this.screen.push(Array.from({ length: this.cols }, () => ({ ch: ' ', style: defaultStyle() })))
  }

  #lineFeed() {
    if (this.cursorY === this.rows - 1) this.#scrollUp()
    else this.cursorY++
    this.wrapPending = false
  }

  #putChar(ch, width) {
    if (this.wrapPending) {
      this.cursorX = 0
      this.#lineFeed()
      this.wrapPending = false
    }
    if (this.cursorX >= this.cols) {
      this.cursorX = 0
      this.#lineFeed()
    }
    const row = this.screen[this.cursorY]
    if (!row) return
    row[this.cursorX] = { ch, style: { ...this.style } }
    if (width === 2 && this.cursorX + 1 < this.cols) {
      row[this.cursorX + 1] = { ch: '', style: { ...this.style } }
    }
    this.cursorX += width
    if (this.cursorX >= this.cols) {
      this.cursorX = this.cols - 1
      this.wrapPending = true
    }
  }

  // ── 数据入口 ──────────────────────────────────────────────────────────
  /** 喂入一段来自远端的文本。 */
  write(text) {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (this.parserState === 'text') {
        if (ch === '\x1b') {
          this.parserState = 'esc'
        } else if (ch === '\r') {
          this.cursorX = 0
          this.wrapPending = false
        } else if (ch === '\n') {
          this.#lineFeed()
        } else if (ch === '\b') {
          if (this.cursorX > 0) this.cursorX--
          this.wrapPending = false
        } else if (ch === '\t') {
          this.cursorX = Math.min(this.cols - 1, (Math.floor(this.cursorX / 8) + 1) * 8)
        } else if (ch === '\x07') {
          // 响铃：静默忽略
        } else if (ch >= ' ') {
          const code = ch.codePointAt(0)
          if (code > 0xffff) {
            // 代理对：合成完整字符
            const full = text.slice(i, i + 2)
            i++
            this.#putChar(full, isWide(full.codePointAt(0)) ? 2 : 1)
          } else {
            this.#putChar(ch, isWide(code) ? 2 : 1)
          }
        }
      } else if (this.parserState === 'esc') {
        if (ch === '[') {
          this.parserState = 'csi'
          this.csiBuffer = ''
        } else if (ch === ']') {
          this.parserState = 'osc'
        } else if (ch === '(' || ch === ')') {
          this.parserState = 'charset'
        } else {
          this.#handleEsc(ch)
          this.parserState = 'text'
        }
      } else if (this.parserState === 'csi') {
        if (ch >= '@' && ch <= '~') {
          this.#handleCsi(this.csiBuffer, ch)
          this.parserState = 'text'
          this.csiBuffer = ''
        } else {
          this.csiBuffer += ch
        }
      } else if (this.parserState === 'osc') {
        // OSC 以 BEL 或 ST 结束，内容（如窗口标题）忽略
        if (ch === '\x07') this.parserState = 'text'
        else if (ch === '\x1b') this.parserState = 'osc-esc'
      } else if (this.parserState === 'osc-esc') {
        this.parserState = ch === '\\' ? 'text' : 'osc'
      } else if (this.parserState === 'charset') {
        this.parserState = 'text'
      }
    }
    this.render()
  }

  #handleEsc(ch) {
    switch (ch) {
      case '7': this.savedCursor = { x: this.cursorX, y: this.cursorY }; break
      case '8': this.cursorX = this.savedCursor.x; this.cursorY = this.savedCursor.y; break
      case 'D': this.#lineFeed(); break
      case 'M': if (this.cursorY > 0) this.cursorY--; break
      case 'E': this.cursorX = 0; this.#lineFeed(); break
      case 'c': this.#reset(); break
      default: break
    }
  }

  #handleCsi(params, final) {
    // 私有模式（?25h 显示光标等）只需要识别备用屏幕
    if (params.startsWith('?')) {
      const modes = params.slice(1).split(';').map(Number)
      if (modes.includes(1049) || modes.includes(47) || modes.includes(1047)) {
        if (final === 'h') {
          this.alternate = this.screen
          this.screen = this.#blankScreen()
          this.cursorX = 0
          this.cursorY = 0
        } else if (final === 'l' && this.alternate) {
          this.screen = this.alternate
          this.alternate = null
        }
      }
      return
    }

    const args = params === '' ? [] : params.split(';').map(v => (v === '' ? 0 : Number(v)))
    const n = args[0] ?? 1

    switch (final) {
      case 'A': this.cursorY = Math.max(0, this.cursorY - Math.max(1, n)); break
      case 'B': this.cursorY = Math.min(this.rows - 1, this.cursorY + Math.max(1, n)); break
      case 'C': this.cursorX = Math.min(this.cols - 1, this.cursorX + Math.max(1, n)); this.wrapPending = false; break
      case 'D': this.cursorX = Math.max(0, this.cursorX - Math.max(1, n)); this.wrapPending = false; break
      case 'E': this.cursorX = 0; this.cursorY = Math.min(this.rows - 1, this.cursorY + Math.max(1, n)); break
      case 'F': this.cursorX = 0; this.cursorY = Math.max(0, this.cursorY - Math.max(1, n)); break
      case 'G': this.cursorX = Math.min(this.cols - 1, Math.max(0, n - 1)); break
      case 'H':
      case 'f': {
        const row = Math.max(1, args[0] || 1)
        const col = Math.max(1, args[1] || 1)
        this.cursorY = Math.min(this.rows - 1, row - 1)
        this.cursorX = Math.min(this.cols - 1, col - 1)
        break
      }
      case 'J': this.#eraseDisplay(args[0] ?? 0); break
      case 'K': this.#eraseLine(args[0] ?? 0); break
      case 'L': this.#insertLines(Math.max(1, n)); break
      case 'M': this.#deleteLines(Math.max(1, n)); break
      case 'P': this.#deleteChars(Math.max(1, n)); break
      case '@': this.#insertChars(Math.max(1, n)); break
      case 'S': for (let i = 0; i < Math.max(1, n); i++) this.#scrollUp(); break
      case 'X': {
        const row = this.screen[this.cursorY]
        for (let x = this.cursorX; x < Math.min(this.cols, this.cursorX + Math.max(1, n)); x++) {
          row[x] = { ch: ' ', style: defaultStyle() }
        }
        break
      }
      case 'm': this.#applySgr(args); break
      case 'h':
      case 'l':
        break
      default:
        break
    }
  }

  #applySgr(args) {
    if (args.length === 0) {
      this.style = defaultStyle()
      return
    }
    for (let i = 0; i < args.length; i++) {
      const code = args[i]
      if (code === 0) this.style = defaultStyle()
      else if (code === 1) this.style.bold = true
      else if (code === 2) this.style.dim = true
      else if (code === 3) this.style.italic = true
      else if (code === 4) this.style.underline = true
      else if (code === 7) this.style.inverse = true
      else if (code === 22) { this.style.bold = false; this.style.dim = false }
      else if (code === 23) this.style.italic = false
      else if (code === 24) this.style.underline = false
      else if (code === 27) this.style.inverse = false
      else if (code >= 30 && code <= 37) this.style.fg = BASE_16[code - 30]
      else if (code === 39) this.style.fg = null
      else if (code >= 40 && code <= 47) this.style.bg = BASE_16[code - 40]
      else if (code === 49) this.style.bg = null
      else if (code >= 90 && code <= 97) this.style.fg = BASE_16[code - 90 + 8]
      else if (code >= 100 && code <= 107) this.style.bg = BASE_16[code - 100 + 8]
      else if (code === 38 || code === 48) {
        const target = code === 38 ? 'fg' : 'bg'
        if (args[i + 1] === 5) {
          this.style[target] = PALETTE_256[args[i + 2]] ?? null
          i += 2
        } else if (args[i + 1] === 2) {
          this.style[target] = `rgb(${args[i + 2] ?? 0},${args[i + 3] ?? 0},${args[i + 4] ?? 0})`
          i += 4
        }
      }
    }
  }

  #eraseDisplay(mode) {
    const blank = () => Array.from({ length: this.cols }, () => ({ ch: ' ', style: defaultStyle() }))
    if (mode === 0) {
      this.#eraseLine(0)
      for (let y = this.cursorY + 1; y < this.rows; y++) this.screen[y] = blank()
    } else if (mode === 1) {
      this.#eraseLine(1)
      for (let y = 0; y < this.cursorY; y++) this.screen[y] = blank()
    } else if (mode === 2) {
      for (let y = 0; y < this.rows; y++) this.screen[y] = blank()
    }
  }

  #eraseLine(mode) {
    const row = this.screen[this.cursorY]
    if (!row) return
    const from = mode === 0 ? this.cursorX : 0
    const to = mode === 0 || mode === 2 ? this.cols : this.cursorX + 1
    for (let x = from; x < to && x < this.cols; x++) row[x] = { ch: ' ', style: defaultStyle() }
  }

  #insertLines(count) {
    for (let i = 0; i < count; i++) {
      this.screen.splice(this.cursorY, 0, Array.from({ length: this.cols }, () => ({ ch: ' ', style: defaultStyle() })))
      this.screen.pop()
    }
  }

  #deleteLines(count) {
    for (let i = 0; i < count; i++) {
      this.screen.splice(this.cursorY, 1)
      this.screen.push(Array.from({ length: this.cols }, () => ({ ch: ' ', style: defaultStyle() })))
    }
  }

  #deleteChars(count) {
    const row = this.screen[this.cursorY]
    row.splice(this.cursorX, count)
    while (row.length < this.cols) row.push({ ch: ' ', style: defaultStyle() })
  }

  #insertChars(count) {
    const row = this.screen[this.cursorY]
    for (let i = 0; i < count; i++) row.splice(this.cursorX, 0, { ch: ' ', style: defaultStyle() })
    row.length = this.cols
  }

  #reset() {
    this.style = defaultStyle()
    this.screen = this.#blankScreen()
    this.cursorX = 0
    this.cursorY = 0
    this.scrollback = []
    this.alternate = null
  }

  // ── 渲染 ──────────────────────────────────────────────────────────────
  /**
   * 增量渲染：只重建内容真正变化的行。
   *
   * 之前每收到一个数据块就整页 replaceChildren，24 行屏幕加上最多 2000 行
   * scrollback 全量重建，按键回显一次就要几十毫秒，表现为输入严重卡顿。
   * 现在按行缓存签名，未变的行直接跳过。
   */
  render() {
    if (this.#rafPending) return
    this.#rafPending = true
    const flush = () => {
      this.#rafPending = false
      this.#paint()
    }
    // 优先在下一帧统一绘制，把同一帧内的多次 write 合并成一次。
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush)
    else setTimeout(flush, 16)
  }

  /** 把一行单元格画成 DOM 元素。 */
  #buildLine(cells, cursorCol) {
    const lineEl = document.createElement('div')
    let run = []
    let runStyle = null
    let runKey = ''
    const flushRun = () => {
      if (run.length === 0) return
      const span = document.createElement('span')
      span.textContent = run.join('')
      applyStyle(span, runStyle)
      lineEl.appendChild(span)
      run = []
    }
    for (let x = 0; x < cells.length; x++) {
      const cell = cells[x]
      const key = styleKey(cell.style)
      if (key !== runKey) {
        flushRun()
        runKey = key
        runStyle = cell.style
      }
      run.push(cell.ch || '')
    }
    flushRun()

    if (cursorCol !== undefined) {
      // 开了自动换行后，列号算不出像素位置，改用内联光标插到对应字符处。
      const caret = document.createElement('span')
      caret.className = 'dsh-ssh-caret'
      caret.textContent = ' '
      caret.style.cssText =
        'background:var(--dsw-alias-text-l1,#d4d4d4);color:var(--dsw-alias-bg-base,#1e1e1e);' +
        'animation:dsh-ssh-blink 1.1s steps(1) infinite;'
      const spans = lineEl.querySelectorAll('span')
      let acc = 0
      let placed = false
      for (const span of spans) {
        const len = span.textContent.length
        if (cursorCol < acc + len) {
          const offset = cursorCol - acc
          const before = span.textContent.slice(0, offset)
          const after = span.textContent.slice(offset)
          const head = span.cloneNode(false)
          head.textContent = before
          const tail = span.cloneNode(false)
          tail.textContent = after
          span.replaceWith(head, caret, tail)
          placed = true
          break
        }
        acc += len
      }
      if (!placed) lineEl.appendChild(caret)
    }

    const pad = document.createElement('span')
    pad.textContent = ' '
    lineEl.appendChild(pad)
    return lineEl
  }

  /**
   * 一行的内容签名。
   *
   * 只拼字符，样式用对象的身份来判断 —— 单元格样式对象由 #putChar 每次
   * 复制生成，内容变了身份就变，不需要再序列化一遍，避免长行拼接拖慢每一帧。
   */
  #lineSignature(cells) {
    let text = ''
    let styleToken = 0
    for (let x = 0; x < cells.length; x++) {
      const c = cells[x]
      text += c.ch || ' '
      const st = c.style
      if (st && (st.fg || st.bg || st.bold || st.inverse)) styleToken = (styleToken * 31 + this.#styleIds(st)) | 0
    }
    return text + '\u0000' + styleToken
  }

  /** 把样式对象映射成稳定的整数 id，同内容共享 id。 */
  #styleIds(st) {
    const key = st.fg + '|' + st.bg + (st.bold ? 1 : 0) + (st.inverse ? 1 : 0)
    let id = this.#styleCache.get(key)
    if (id === undefined) {
      id = this.#styleCache.size + 1
      this.#styleCache.set(key, id)
    }
    return id
  }

  #paint() {
    if (!this.pre.isConnected && this.pre.parentNode === null) return

    const scrollLines = this.alternate === null ? this.scrollback : []
    const total = scrollLines.length + this.screen.length

    // 行数变了（例如 scrollback 增长或窗口缩放）才重建容器结构
    if (this.pre.childElementCount !== total) {
      const frag = document.createDocumentFragment()
      this.#lineCache = []
      this.#scrollPainted = -1
      for (let i = 0; i < total; i++) {
        const el = document.createElement('div')
        frag.appendChild(el)
        this.#lineCache.push({ el, sig: null, painted: false })
      }
      this.pre.replaceChildren(frag)
    }

    const cursorRow = this.alternate === null ? scrollLines.length + this.cursorY : -1

    // scrollback 只在向上滚动时整行搬移，内容本身不再变化；
    // 每帧重算它们的签名纯属浪费，这里只对屏幕区做逐行比对。
    const screenStart = scrollLines.length
    for (let y = screenStart; y < total; y++) {
      const cells = this.screen[y - screenStart]
      const isCursorLine = y === cursorRow
      const sig = this.#lineSignature(cells) + (isCursorLine ? '@' + this.cursorX : '')
      const entry = this.#lineCache[y]
      if (entry.sig === sig) continue
      entry.sig = sig
      const built = this.#buildLine(cells, isCursorLine ? this.cursorX : undefined)
      entry.el.replaceWith(built)
      entry.el = built
    }

    // scrollback 只在长度变化时补画一次，之后不再碰。
    if (this.#scrollPainted !== scrollLines.length) {
      this.#scrollPainted = scrollLines.length
      for (let y = 0; y < scrollLines.length; y++) {
        const entry = this.#lineCache[y]
        if (!entry || entry.painted) continue
        entry.painted = true
        const built = this.#buildLine(scrollLines[y], undefined)
        entry.el.replaceWith(built)
        entry.el = built
      }
    }

    // 只有当前就在底部时才跟随滚动，避免打断用户回看历史。
    const nearBottom = this.root.scrollHeight - this.root.scrollTop - this.root.clientHeight < 60
    if (nearBottom) this.root.scrollTop = this.root.scrollHeight
  }

  /** 聚焦到终端，用户可以直接敲键盘。 */
  focus() {
    this.root.focus({ preventScroll: true })
    this.sink.focus({ preventScroll: true })
  }

  dispose() {
    this.observer?.disconnect()
    this.root.remove()
  }
}

/** 样式对象的稳定字符串表示，用于比较。 */
function styleKey(style) {
  if (!style) return ''
  return style.fg + '|' + style.bg + '|' + (style.bold ? 1 : 0) + (style.italic ? 1 : 0) +
    (style.underline ? 1 : 0) + (style.inverse ? 1 : 0) + (style.dim ? 1 : 0)
}

/** 把内部样式对象变成行内 CSS。 */
function applyStyle(el, style) {
  if (!style) return
  let fg = style.fg
  let bg = style.bg
  if (style.inverse) {
    const t = fg
    fg = bg ?? 'var(--dsw-alias-bg-base, #1e1e1e)'
    bg = t ?? 'var(--dsw-alias-text-l1, #d4d4d4)'
  }
  if (fg) el.style.color = fg
  if (bg) el.style.background = bg
  if (style.bold) el.style.fontWeight = 'bold'
  if (style.italic) el.style.fontStyle = 'italic'
  if (style.underline) el.style.textDecoration = 'underline'
  if (style.dim) el.style.opacity = '0.6'
}

/** 把浏览器按键事件编码成终端序列。 */
function encodeKey(e) {
  const { key, ctrlKey, altKey, metaKey, shiftKey } = e

  // Ctrl + 字母 → 控制字符
  if (ctrlKey && !altKey && !metaKey && key.length === 1) {
    const code = key.toUpperCase().charCodeAt(0)
    if (code >= 64 && code <= 95) return String.fromCharCode(code - 64)
    if (key === ' ') return '\x00'
  }
  if (ctrlKey && key === '[') return '\x1b'

  switch (key) {
    case 'Enter': return '\r'
    case 'Backspace': return ctrlKey ? '\x08' : '\x7f'
    case 'Tab': return shiftKey ? '\x1b[Z' : '\t'
    case 'Escape': return '\x1b'
    case 'ArrowUp': return '\x1b[A'
    case 'ArrowDown': return '\x1b[B'
    case 'ArrowRight': return '\x1b[C'
    case 'ArrowLeft': return '\x1b[D'
    case 'Home': return '\x1b[H'
    case 'End': return '\x1b[F'
    case 'PageUp': return '\x1b[5~'
    case 'PageDown': return '\x1b[6~'
    case 'Insert': return '\x1b[2~'
    case 'Delete': return '\x1b[3~'
    default: break
  }

  // 普通可打印字符交给 keypress，避免和输入法冲突
  if (key.length === 1 && !ctrlKey && !metaKey) {
    return altKey ? '\x1b' + key : key
  }
  return null
}
    // ═══ 终端实现结束 ═══

    const API = '/api/dsh-ssh'

    const zh = {
      nav: 'SSH',
      title: 'SSH 终端',
      subtitle: '点主机名打开终端，登录密码在终端里输入',
      empty: '还没有主机',
      emptyHint: '点右上角「新建」添加一台服务器',
      pickHost: '从左侧选择一台主机',
      pickHostHint: '点主机名即可打开终端',
      add: '新建',
      collapse: '收起列表',
      expand: '展开列表',
      edit: '编辑',
      remove: '删除',
      cancel: '取消',
      save: '保存',
      name: '名称',
      host: '地址',
      port: '端口',
      username: '用户名',
      namePlaceholder: '可留空，默认 user@host',
      hostPlaceholder: '192.0.2.1 或域名',
      confirmRemove: '删除主机「{name}」？',
      connecting: '正在连接 {host} …',
      connected: '已连接',
      disconnected: '连接已断开',
      reconnect: '重新连接',
      close: '关闭',
      trustTitle: '首次连接这台服务器',
      trustBody: '无法确认这是你要连的服务器。请核对指纹：',
      trustAccept: '信任并继续',
      trustChangedTitle: '主机指纹已变化',
      trustChangedBody: '这可能意味着服务器被重装，也可能是有人在冒充它。',
      forgetHost: '忘记指纹',
      error: '出错了',
    }

    const en = {
      nav: 'SSH',
      title: 'SSH terminals',
      subtitle: 'Open a host and type the password right in the terminal',
      empty: 'No hosts yet',
      emptyHint: 'Use “New” to add a server',
      pickHost: 'Pick a host on the left',
      pickHostHint: 'Click a host name to open its terminal',
      add: 'New',
      collapse: 'Collapse list',
      expand: 'Expand list',
      edit: 'Edit',
      remove: 'Delete',
      cancel: 'Cancel',
      save: 'Save',
      name: 'Name',
      host: 'Host',
      port: 'Port',
      username: 'User',
      namePlaceholder: 'Optional, defaults to user@host',
      hostPlaceholder: '192.0.2.1 or a domain',
      confirmRemove: 'Delete host “{name}”?',
      connecting: 'Connecting to {host} …',
      connected: 'Connected',
      disconnected: 'Disconnected',
      reconnect: 'Reconnect',
      close: 'Close',
      trustTitle: 'First connection to this server',
      trustBody: 'This host cannot be verified. Compare the fingerprint:',
      trustAccept: 'Trust and continue',
      trustChangedTitle: 'Host key changed',
      trustChangedBody: 'The server may have been reinstalled, or someone may be impersonating it.',
      forgetHost: 'Forget key',
      error: 'Error',
    }

    // ── 样式（只用 DSH 主题 token） ─────────────────────────────────────
    const styles = {
      page: {
        display: 'flex', height: '100%', width: '100%', minHeight: 0, minWidth: 0,
        overflow: 'hidden',
        position: 'relative', zIndex: 1,
        background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-text-l1)',
      },
      sidebar: {
        width: 240, flex: '0 0 240px', display: 'flex', flexDirection: 'column',
        borderRight: '1px solid var(--dsw-alias-border-l1)',
        minHeight: 0, height: '100%', overflow: 'hidden',
        background: 'var(--dsw-alias-bg-base)',
      },
      sidebarCollapsed: { width: 44, flex: '0 0 44px' },
      iconBtn: {
        border: 'none', background: 'transparent', color: 'inherit',
        cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: '3px 4px',
        borderRadius: 4, fontFamily: 'inherit',
      },
      sidebarHead: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '10px 12px', borderBottom: '1px solid var(--dsw-alias-border-l1)',
        fontSize: 13, fontWeight: 600,
      },
      hostList: { flex: 1, minHeight: 0, overflowY: 'auto', padding: 6 },
      sidebarBody: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' },
      hostRow: {
        display: 'flex', alignItems: 'center', gap: 8, padding: '7px 8px',
        borderRadius: 6, cursor: 'pointer', fontSize: 13, userSelect: 'none',
      },
      hostRowActive: { background: 'var(--dsw-alias-appearance-selected-fill)' },
      hostName: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      hostAddr: { fontSize: 11, opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      main: { flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, background: 'var(--dsw-alias-bg-base)' },
      tabBar: {
        display: 'flex', alignItems: 'center', gap: 4, padding: '6px 8px',
        borderBottom: '1px solid var(--dsw-alias-border-l1)', overflowX: 'auto', flex: '0 0 auto',
      },
      tab: {
        display: 'flex', alignItems: 'center', gap: 6, padding: '5px 10px',
        borderRadius: 6, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
        background: 'var(--dsw-alias-bg-l2)', border: '1px solid transparent',
      },
      tabActive: {
        background: 'var(--dsw-alias-appearance-selected-fill)',
        borderColor: 'var(--dsw-alias-appearance-selected-border)',
      },
      tabDot: { width: 6, height: 6, borderRadius: 3, flex: '0 0 auto' },
      termArea: { flex: 1, minHeight: 0, minWidth: 0, position: 'relative', overflow: 'hidden' },
      btn: {
        border: '1px solid var(--dsw-alias-border-l1)', background: 'transparent',
        color: 'inherit', borderRadius: 6, padding: '4px 10px', fontSize: 12,
        cursor: 'pointer', fontFamily: 'inherit',
      },
      btnPrimary: {
        border: '1px solid var(--dsw-alias-appearance-selected-border)',
        background: 'var(--dsw-alias-appearance-selected-fill)',
        color: 'inherit', borderRadius: 6, padding: '4px 10px', fontSize: 12,
        cursor: 'pointer', fontFamily: 'inherit',
      },
      empty: {
        flex: 1, display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: 8, opacity: 0.6, fontSize: 13,
      },
      banner: {
        padding: '6px 12px', fontSize: 12,
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-l2)',
      },
      modalMask: {
        position: 'absolute', inset: 0, display: 'flex', alignItems: 'center',
        justifyContent: 'center', background: 'var(--dsw-alias-bg-mask-1, rgba(0,0,0,.4))', zIndex: 20,
      },
      modal: {
        width: 380, background: 'var(--dsw-alias-bg-overlay)',
        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10,
        padding: 16, display: 'flex', flexDirection: 'column', gap: 12,
        boxShadow: '0 12px 40px rgba(0,0,0,.35)',
      },
      field: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 },
      input: {
        padding: '6px 8px', borderRadius: 6, fontSize: 13, fontFamily: 'inherit',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-l1)', color: 'inherit', outline: 'none',
      },
      modalActions: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 },
      error: { color: '#e5534b', fontSize: 12 },
    }

    // ── 工具 ────────────────────────────────────────────────────────────
    async function api(path, init) {
      const res = await fetch(API + path, {
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        ...init,
      })
      const text = await res.text()
      let body
      try {
        body = text ? JSON.parse(text) : {}
      } catch {
        throw new Error(text || `HTTP ${res.status}`)
      }
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
      return body
    }

    // ── 主机列表行（悬停显示编辑/删除） ─────────────────────────────────
    function HostRow({ host, active, t, onOpen, onEdit, onRemove }) {
      const [hover, setHover] = useState(false)
      return h('div', {
        style: { ...styles.hostRow, ...(active ? styles.hostRowActive : {}) },
        onClick: onOpen,
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        title: `${host.username}@${host.host}:${host.port}`,
      },
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { style: styles.hostName }, host.name),
          h('div', { style: styles.hostAddr }, `${host.username}@${host.host}:${host.port}`)),
        h('div', {
          style: { display: 'flex', gap: 2, opacity: hover ? 1 : 0, transition: 'opacity .12s', flex: '0 0 auto' },
        },
          h('button', {
            style: styles.iconBtn,
            title: t('edit'),
            onClick: e => { e.stopPropagation(); onEdit() },
          }, '✎'),
          h('button', {
            style: { ...styles.iconBtn, color: '#e5534b' },
            title: t('remove'),
            onClick: e => { e.stopPropagation(); onRemove() },
          }, '✕')))
    }

    // ── 主机编辑对话框 ───────────────────────────────────────────────────
    function HostDialog({ t, initial, onCancel, onSubmit }) {
      const [form, setForm] = useState(initial ?? { name: '', host: '', port: 22, username: '' })
      const [error, setError] = useState('')
      const firstRef = useRef(null)

      useEffect(() => { firstRef.current?.focus() }, [])

      const submit = async () => {
        setError('')
        try {
          await onSubmit({
            name: form.name,
            host: form.host,
            port: Number(form.port) || 22,
            username: form.username,
          })
        } catch (err) {
          setError(err.message)
        }
      }

      const field = (label, key, extra = {}) => h('label', { style: styles.field },
        h('span', null, label),
        h('input', {
          style: styles.input,
          value: form[key] ?? '',
          onChange: e => setForm(f => ({ ...f, [key]: e.target.value })),
          onKeyDown: e => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') onCancel() },
          ...extra,
        }))

      return h('div', { style: styles.modalMask, onMouseDown: e => { if (e.target === e.currentTarget) onCancel() } },
        h('div', { style: styles.modal },
          h('div', { style: { fontSize: 14, fontWeight: 600 } }, initial ? t('edit') : t('add')),
          field(t('name'), 'name', { ref: firstRef, placeholder: t('namePlaceholder') }),
          field(t('host'), 'host', { placeholder: t('hostPlaceholder') }),
          field(t('port'), 'port'),
          field(t('username'), 'username'),
          error ? h('div', { style: styles.error }, error) : null,
          h('div', { style: styles.modalActions },
            h('button', { style: styles.btn, onClick: onCancel }, t('cancel')),
            h('button', { style: styles.btnPrimary, onClick: submit }, t('save')))))
    }

    // ── 单个终端标签 ─────────────────────────────────────────────────────
    function TerminalTab({ host, t, active, onStatus }) {
      const holderRef = useRef(null)
      const termRef = useRef(null)
      const wsRef = useRef(null)
      const [status, setStatus] = useState('connecting')
      const [message, setMessage] = useState('')
      const [pending, setPending] = useState(null)  // {kind:'unknown'|'changed', fingerprint, oldFingerprint}

      // onStatus 每次父组件渲染都会是新函数；用 ref 存住它，
      // 否则 connect 的依赖会跟着变，useEffect 就会反复重连。
      const onStatusRef = useRef(onStatus)
      onStatusRef.current = onStatus

      const setStatusBoth = useCallback(s => {
        setStatus(s)
        onStatusRef.current?.(s)
      }, [])

      const connect = useCallback(() => {
        const holder = holderRef.current
        if (!holder) return

        termRef.current?.dispose()
        const term = new LightTerminal(holder, {
          cols: 120, rows: 30,
          onInput: data => {
            const ws = wsRef.current
            if (!ws || ws.readyState !== WebSocket.OPEN) return
            // 密码阶段：把字符攒起来，回车时一次性提交
            if (termRef.current.__awaitingPassword) {
              const buf = termRef.current.__passwordBuf ?? ''
              if (data === '\r') {
                termRef.current.__awaitingPassword = false
                termRef.current.__passwordBuf = ''
                ws.send(JSON.stringify({ type: 'password', data: buf }))
                return
              }
              if (data === '\x7f' || data === '\b') {
                termRef.current.__passwordBuf = buf.slice(0, -1)
                return
              }
              if (data.length === 1 && data >= ' ') {
                termRef.current.__passwordBuf = buf + data
              }
              return
            }
            ws.send(JSON.stringify({ type: 'input', data }))
          },
          onResize: (cols, rows) => {
            const ws = wsRef.current
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'resize', cols, rows }))
            }
          },
        })
        termRef.current = term
        term.focus()

        const url = new URL(`${API}/ws`, window.location.origin)
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
        url.searchParams.set('host', host.id)
        url.searchParams.set('cols', String(term.cols))
        url.searchParams.set('rows', String(term.rows))

        const ws = new WebSocket(url.toString())
        ws.binaryType = 'arraybuffer'
        wsRef.current = ws
        setStatusBoth('connecting')
        setMessage('')

        ws.onmessage = ev => {
          if (typeof ev.data !== 'string') {
            term.write(new TextDecoder().decode(new Uint8Array(ev.data)))
            return
          }
          let msg
          try { msg = JSON.parse(ev.data) } catch { return }
          switch (msg.type) {
            case 'need-password':
              term.__awaitingPassword = true
              term.__passwordBuf = ''
              term.focus()
              break
            case 'ready':
              term.__awaitingPassword = false
              setStatusBoth('connected')
              break
            case 'shell-opened':
              term.focus()
              break
            case 'hostkey-unknown':
              // 指纹待确认：服务器随即会发 error + close，这是预期行为，
              // 不能让它们把指纹弹框冲掉。
              term.__awaitingTrust = true
              setPending({ kind: 'unknown', fingerprint: msg.fingerprint })
              break
            case 'hostkey-changed':
              term.__awaitingTrust = true
              setPending({ kind: 'changed', fingerprint: msg.newFingerprint, oldFingerprint: msg.oldFingerprint })
              break
            case 'error':
              if (term.__awaitingTrust) break
              setMessage(msg.message)
              setStatusBoth('error')
              break
            case 'close':
              if (term.__awaitingTrust) break
              setStatusBoth(s => (s === 'error' ? s : 'closed'))
              break
          }
        }
        ws.onerror = () => {
          if (term.__awaitingTrust) return
          setMessage('WebSocket 连接失败')
          setStatusBoth('error')
        }
        ws.onclose = () => {
          if (term.__awaitingTrust) return
          setStatusBoth(s => (s === 'error' ? s : 'closed'))
        }
      }, [host.id, setStatusBoth])

      useEffect(() => {
        connect()
        return () => {
          wsRef.current?.close()
          termRef.current?.dispose()
          termRef.current = null
        }
      }, [connect])

      // 标签被切回来时，隐藏期间 ResizeObserver 拿到的尺寸是 0，
      // 这里重新量一次并把新尺寸同步给远端，否则 vim/htop 会画错。
      useEffect(() => {
        if (!active) return
        const term = termRef.current
        if (!term) return
        // 等一帧，等 display:flex 生效后再测量
        const id = requestAnimationFrame(() => {
          term.measure?.()
          term.focus()
        })
        return () => cancelAnimationFrame(id)
      }, [active])

      const acceptKey = async () => {
        // 指纹确认必须走 REST：指纹校验失败时服务端已关闭这条 WebSocket，
        // 没法再通过它发消息。
        try {
          await api('/known-hosts', {
            method: 'POST',
            body: JSON.stringify({
              host: host.host,
              port: host.port,
              fingerprint: pending.fingerprint,
            }),
          })
        } catch (err) {
          setMessage(`保存指纹失败：${err.message}`)
          setStatusBoth('error')
          setPending(null)
          return
        }
        setPending(null)
        if (termRef.current) termRef.current.__awaitingTrust = false
        connect()
      }

      return h('div', { style: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' } },
        status === 'closed' || status === 'error'
          ? h('div', { style: styles.banner },
              h('span', null, status === 'error' ? `${t('error')}: ${message}` : t('disconnected')),
              h('button', {
                style: { ...styles.btn, marginLeft: 10 },
                onClick: connect,
              }, t('reconnect')))
          : null,
        h('div', { ref: holderRef, style: { flex: 1, minHeight: 0 } }),
        pending
          ? h('div', { style: styles.modalMask },
              h('div', { style: styles.modal },
                h('div', { style: { fontSize: 14, fontWeight: 600 } },
                  pending.kind === 'changed' ? t('trustChangedTitle') : t('trustTitle')),
                h('div', { style: { fontSize: 12, opacity: 0.85 } },
                  pending.kind === 'changed' ? t('trustChangedBody') : t('trustBody')),
                pending.kind === 'changed'
                  ? h('div', { style: { fontSize: 11, opacity: 0.7 } },
                      h('div', null, `old: ${pending.oldFingerprint}`),
                      h('div', null, `new: ${pending.fingerprint}`))
                  : null,
                h('code', {
                  style: {
                    fontSize: 12, wordBreak: 'break-all', padding: 8, borderRadius: 6,
                    background: 'var(--dsw-alias-bg-l1)',
                  },
                }, pending.fingerprint),
                h('div', { style: styles.modalActions },
                  h('button', {
                    style: styles.btn,
                    onClick: () => {
                      if (termRef.current) termRef.current.__awaitingTrust = false
                      setPending(null)
                      wsRef.current?.close()
                      setStatusBoth('closed')
                    },
                  }, t('cancel')),
                  h('button', { style: styles.btnPrimary, onClick: acceptKey }, t('trustAccept')))))
          : null)
    }

    // ── 主页面 ───────────────────────────────────────────────────────────
    function ConsolePanel({ t }) {
      const [hosts, setHosts] = useState([])
      const [tabs, setTabs] = useState([])      // [{hostId, title, status}]
      const [activeTab, setActiveTab] = useState(null)
      const [editing, setEditing] = useState(null) // null | {} | host
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [collapsed, setCollapsed] = useState(false)

      const refresh = useCallback(async () => {
        try {
          const { hosts } = await api('/hosts')
          setHosts(hosts)
          setError('')
        } catch (err) {
          setError(err.message)
        } finally {
          setLoading(false)
        }
      }, [])

      useEffect(() => { refresh() }, [refresh])

      const openHost = useCallback(host => {
        setTabs(prev => {
          const existing = prev.find(tab => tab.hostId === host.id)
          if (existing) return prev
          return [...prev, { hostId: host.id, title: `${host.username}@${host.host}`, status: 'connecting' }]
        })
        setActiveTab(host.id)
      }, [])

      const closeTab = useCallback(hostId => {
        setTabs(prev => {
          const next = prev.filter(tab => tab.hostId !== hostId)
          if (activeTab === hostId) setActiveTab(next.length ? next[next.length - 1].hostId : null)
          return next
        })
      }, [activeTab])

      const updateTabStatus = useCallback((hostId, status) => {
        setTabs(prev => prev.map(tab => (tab.hostId === hostId ? { ...tab, status } : tab)))
      }, [])

      const saveHost = async form => {
        if (editing?.id) await api(`/hosts/${encodeURIComponent(editing.id)}`, { method: 'PUT', body: JSON.stringify(form) })
        else await api('/hosts', { method: 'POST', body: JSON.stringify(form) })
        setEditing(null)
        await refresh()
      }

      const removeHost = async host => {
        if (!window.confirm(t('confirmRemove').replace('{name}', host.name))) return
        await api(`/hosts/${encodeURIComponent(host.id)}`, { method: 'DELETE' })
        closeTab(host.id)
        await refresh()
      }

      const activeHost = hosts.find(host => host.id === activeTab)

      const statusColor = s =>
        s === 'connected' ? '#0dbc79' : s === 'error' ? '#e5534b' : s === 'closed' ? '#888' : '#e5e510'

      return h('div', { style: styles.page },
        // 侧栏
        h('div', { style: { ...styles.sidebar, ...(collapsed ? styles.sidebarCollapsed : {}) } },
          h('div', { style: styles.sidebarHead },
            collapsed
              ? null
              : h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t('title')),
            h('div', { style: { display: 'flex', gap: 4, flex: '0 0 auto' } },
              collapsed ? null : h('button', {
                style: styles.btn,
                title: t('add'),
                onClick: () => setEditing({}),
              }, '+'),
              h('button', {
                style: styles.btn,
                title: collapsed ? t('expand') : t('collapse'),
                onClick: () => setCollapsed(v => !v),
              }, collapsed ? '»' : '«'))),
          collapsed
            ? null
            : h('div', { style: styles.hostList },
                loading
                  ? h('div', { style: { padding: 12, fontSize: 12, opacity: 0.6 } }, '…')
                  : hosts.length === 0
                    ? h('div', { style: { padding: 12, fontSize: 12, opacity: 0.6 } },
                        h('div', null, t('empty')),
                        h('div', { style: { marginTop: 4 } }, t('emptyHint')))
                    : hosts.map(host => h(HostRow, {
                        key: host.id,
                        host,
                        active: activeTab === host.id,
                        t,
                        onOpen: () => openHost(host),
                        onEdit: () => setEditing(host),
                        onRemove: () => removeHost(host),
                      })))),
        // 主区
        h('div', { style: styles.main },
          tabs.length > 0
            ? h('div', { style: styles.tabBar },
                tabs.map(tab => h('div', {
                  key: tab.hostId,
                  style: { ...styles.tab, ...(activeTab === tab.hostId ? styles.tabActive : {}) },
                  onClick: () => setActiveTab(tab.hostId),
                },
                  h('span', { style: { ...styles.tabDot, background: statusColor(tab.status) } }),
                  h('span', null, tab.title),
                  h('span', {
                    style: { marginLeft: 4, opacity: 0.5, cursor: 'pointer' },
                    onClick: e => { e.stopPropagation(); closeTab(tab.hostId) },
                  }, '×'))))
            : null,
          h('div', { style: styles.termArea },
            tabs.length === 0
              // 有主机但还没打开任何标签时，提示「点左侧主机打开终端」，
              // 而不是误报「还没有主机」。
              ? h('div', { style: styles.empty },
                  hosts.length === 0
                    ? h('div', { style: { fontSize: 14 } }, t('empty'))
                    : h('div', { style: { fontSize: 14 } }, t('pickHost')),
                  h('div', null, hosts.length === 0 ? t('emptyHint') : t('pickHostHint')))
              : tabs.map(tab => {
                  // 每个标签绑定自己的主机；全部常驻挂载，只用 display 切换，
                  // 这样切标签不会销毁 WebSocket，也就不会要求重新输密码。
                  const tabHost = hosts.find(item => item.id === tab.hostId)
                  if (!tabHost) return null
                  return h('div', {
                    key: tab.hostId,
                    style: { position: 'absolute', inset: 0, display: activeTab === tab.hostId ? 'flex' : 'none' },
                  }, h(TerminalTab, {
                    host: tabHost,
                    t,
                    active: activeTab === tab.hostId,
                    onStatus: status => updateTabStatus(tab.hostId, status),
                  }))
                })),
          error ? h('div', { style: styles.banner }, error) : null),
        editing ? h(HostDialog, {
          t,
          initial: editing.id ? editing : null,
          onCancel: () => setEditing(null),
          onSubmit: saveHost,
        }) : null)
    }

    /**
     * 侧栏入口。
     *
     * sidebar.panellist 是全局面板图标槽位，宿主已经把内容渲染进导航行并负责
     * 按钮、选中态和无障碍标签。这里必须直接返回 svg —— 再包一层 button/span
     * 会让它变成行内盒基线，图标比原生面板高出几像素。
     */
    function NavButton({ size }) {
      return h('svg', {
        width: size || 16,
        height: size || 16,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      },
        h('rect', { x: 2, y: 4, width: 20, height: 16, rx: 2 }),
        h('path', { d: 'M7 9l3 3-3 3M13 15h4' }))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // 注入一次 blink 动画
        ctx.effect(() => {
          const style = document.createElement('style')
          style.textContent = '@keyframes dsh-ssh-blink{0%,49%{opacity:1}50%,100%{opacity:0}}'
          document.head.appendChild(style)
          return () => style.remove()
        }, 'ssh-console: caret style')

        ctx.effect(() => ctx.locale.register('ssh-console', { zh, en }), 'ssh-console: locale')
        const t = ctx.locale.bind('ssh-console')

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'dsh-ssh-console',
          order: 55,
          label: () => t('nav'),
        }, NavButton))

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'dsh-ssh-console',
          inject: () => ({ t }),
        }, ConsolePanel))
      },
    }
  },
})
