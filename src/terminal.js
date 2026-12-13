/**
 * 一个够用的终端渲染器。
 *
 * DSH 的插件运行在浏览器模块表里，`require` 只能拿到 React 这类基础模块，
 * 拿不到 xterm，所以这里自己实现：ANSI 转义解析 + 光标定位 + 键盘编码。
 *
 * 覆盖 ssh 交互式使用需要的全部能力：
 *   颜色（SGR 16/256/24 位）、光标移动、清屏/清行、滚动、
 *   备用屏幕（vim/htop）、回车/退格/制表、UTF-8 与中文宽字符。
 */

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
export class LightTerminal {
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
      'white-space:pre',
      'cursor:text',
    ].join(';')

    const pre = document.createElement('pre')
    pre.style.cssText = 'margin:0;font:inherit;white-space:pre;'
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
    this.observer = new ResizeObserver(measure)
    this.observer.observe(this.root)
    this.measure = measure
  }

  #charWidth() {
    const probe = document.createElement('span')
    probe.style.cssText = 'position:absolute;visibility:hidden;font:inherit;'
    probe.textContent = 'MMMMMMMMMM'
    this.pre.appendChild(probe)
    const width = probe.getBoundingClientRect().width / 10
    probe.remove()
    return width || 8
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
  render() {
    const frag = document.createDocumentFragment()
    const lines = this.alternate === null ? this.scrollback : []
    const all = [...lines, ...this.screen]

    for (let y = 0; y < all.length; y++) {
      const isScreenLine = y >= lines.length
      const cells = all[y]
      const lineEl = document.createElement('div')

      // 把连续同样式的单元格合成一个 span，减少 DOM 数量
      let run = []
      let runStyle = null
      let runKey = ''
      const flush = () => {
        if (run.length === 0) return
        const text = run.join('')
        const span = document.createElement('span')
        span.textContent = text
        applyStyle(span, runStyle)
        lineEl.appendChild(span)
        run = []
      }
      for (let x = 0; x < cells.length; x++) {
        const cell = cells[x]
        const key = JSON.stringify(cell.style)
        if (key !== runKey) {
          flush()
          runKey = key
          runStyle = cell.style
        }
        run.push(cell.ch || '')
      }
      flush()

      // 行尾补空格，保证整行可选中、背景色铺满
      const pad = document.createElement('span')
      pad.textContent = ' '
      lineEl.appendChild(pad)

      frag.appendChild(lineEl)
    }

    this.pre.replaceChildren(frag)

    // 光标：画在当前行的对应位置
    if (this.alternate === null) {
      const screenLine = this.pre.children[this.scrollback.length + this.cursorY]
      if (screenLine) {
        const caret = document.createElement('span')
        caret.className = 'dsh-ssh-caret'
        caret.textContent = ' '
        caret.style.cssText = 'background:var(--dsw-alias-text-l1, #d4d4d4);color:var(--dsw-alias-bg-base,#1e1e1e);animation:dsh-ssh-blink 1.1s steps(1) infinite;'
        // 插到光标所在的 span 里，保持等宽
        const spans = screenLine.querySelectorAll('span')
        let acc = 0
        let placed = false
        for (const span of spans) {
          const len = span.textContent.length
          if (this.cursorX < acc + len) {
            const offset = this.cursorX - acc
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
        if (!placed) screenLine.appendChild(caret)
      }
    }

    // 跟随光标滚动到底部
    if (this.root.scrollHeight - this.root.scrollTop - this.root.clientHeight < 80) {
      this.root.scrollTop = this.root.scrollHeight
    }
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
export function encodeKey(e) {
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
