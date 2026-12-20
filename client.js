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
// 16 色 ANSI 调色板，分深色底与浅色底两套。
//
// 深色底用亮色档（终端惯例）；浅色底不能照搬——亮黄、亮白在白底上几乎
// 看不见，所以浅色档整体压暗，保证对比度。
const PALETTE_DARK = [
  '#1e1e1e', '#f14c4c', '#3fbf7f', '#e0c341', '#4b8fe0', '#c678dd', '#3fbcd6', '#d8d8d8',
  '#7a7a7a', '#ff6b6b', '#5fe08f', '#ffd93d', '#6ba8ff', '#e08ff0', '#5fd0e8', '#ffffff',
]
const PALETTE_LIGHT = [
  '#1f2328', '#c62828', '#1b7f4b', '#8a6100', '#1a5fb4', '#7b3fa0', '#0b6e8c', '#3d444d',
  '#6e7781', '#d1242f', '#1a7f37', '#9a6700', '#0969da', '#8250df', '#1b7c83', '#57606a',
]

/** 当前主题是深色还是浅色。DSH 用 body[data-ds-dark-theme] 标记。 */
function isDarkTheme() {
  return document.body?.hasAttribute('data-ds-dark-theme') ?? false
}

/** 取当前主题对应的 16 色板。 */
function palette16() {
  return isDarkTheme() ? PALETTE_DARK : PALETTE_LIGHT
}

/** 256 色表：前 16 是 ANSI，16-231 是 6×6×6 立方，232-255 是灰阶。 */
const PALETTE_256_CACHE = { dark: null, light: null }

/** 256 色表按主题缓存：前 16 色随主题变，后 240 色固定。 */
function palette256() {
  const dark = isDarkTheme()
  const key = dark ? 'dark' : 'light'
  if (PALETTE_256_CACHE[key]) return PALETTE_256_CACHE[key]
  const table = [...(dark ? PALETTE_DARK : PALETTE_LIGHT)]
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
  PALETTE_256_CACHE[key] = table
  return table
}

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
    // 是否跟随输出滚到底部。用户往上翻历史时置 false。
    this.followOutput = true
    // 正在程序滚动时为 true，用来忽略自己触发的 scroll 事件
    this.autoScrolling = false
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
      // iOS 上滚动容器别用 relative：它会让 Safari 在滚动时反复重排，
      // 表现就是内容跳动、被截断、滚一半停住。
      'position:static',
      'overflow-y:auto',
      'overflow-x:hidden',
      // iOS 惯性滚动必需，缺了这行滚起来又涩又容易卡住
      '-webkit-overflow-scrolling:touch',
      // 滚动到边界时不要把滚动传给外层（否则整个页面跟着弹）
      'overscroll-behavior:contain',
      // 纵向也不要把滚动甩给外层，否则整页会跟着弹
      'overscroll-behavior-y:contain',
      // 底色跟随 DSH 主题：浅色用浅底深字，深色用深底亮字。
      // 具体值由注入的 CSS 变量决定，见 apply() 里的主题样式。
      'background:var(--ssh-term-bg, #1e1e1e)',
      'color:var(--ssh-term-fg, #e6e6e6)',
      'font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
      'font-size:13px',
      'line-height:1.25',
      'padding:8px 10px',
      'box-sizing:border-box',
      'outline:none',
      'white-space:pre-wrap',
      'overflow-wrap:anywhere',
      'word-break:break-all',
      'min-height:0',
      'flex:1 1 auto',
      'cursor:text',
      // iOS 上显式声明可选中，否则长按不会出选择手柄和"拷贝"菜单
      '-webkit-user-select:text',
      'user-select:text',
      // 关掉长按弹出的"链接预览"和点击高亮，这两样在终端里很碍事
      '-webkit-touch-callout:none',
      '-webkit-tap-highlight-color:transparent',
    ].join(';')

    const pre = document.createElement('pre')
    // 不要给 pre 设 min-height:100%。
    // 那会让内容区永远至少撑满容器：键盘弹出时容器变矮、屏幕行数减少，
    // 但 pre 仍按旧高度算，多出来的部分就变成一条长滚动条 + 一大片空白。
    // 防橡皮筋交给容器的 overscroll-behavior，不用撑高度。
    pre.style.cssText = 'margin:0;font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-all;'
    root.appendChild(pre)

    // 隐藏的输入捕获层：让移动端和输入法也能正常输入
    const sink = document.createElement('textarea')
    sink.setAttribute('autocapitalize', 'off')
    sink.setAttribute('autocorrect', 'off')
    sink.setAttribute('spellcheck', 'false')
    // -webkit-touch-callout:none 关掉长按菜单；user-select:none 让它不能被选中，
    // 两者合起来 iOS 就不会在它上面弹"粘贴"。
    sink.style.cssText = 'position:absolute;opacity:0;width:1px;height:1px;left:0;top:0;border:0;padding:0;resize:none;'
      + '-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;'
    // sink 是真正的输入元素，iOS 会在它上面弹"粘贴"菜单。
    // 点快捷键条时焦点会落到它身上，那个菜单就会冒出来——
    // 这正是"点 ↑↓ 却弹出剪贴板"的原因。这里把菜单全部掐掉。
    sink.setAttribute('autocorrect', 'off')
    sink.addEventListener('contextmenu', e => e.preventDefault())
    root.appendChild(sink)

    this.root = root
    this.pre = pre
    this.sink = sink
    this.container.appendChild(root)
  }

  #bindInput() {
    this.root.tabIndex = 0
    // 鼠标：点空白处抢焦点，但已有选中时不打断（方便复制）。
    // 触摸完全不拦截——长按选择、放大镜、系统菜单都交给 iOS/Android 自己处理，
    // 一旦 preventDefault 了长按，用户就选不中任何东西。
    this.root.addEventListener('mousedown', e => {
      if (e.pointerType === 'touch') return
      if (window.getSelection()?.toString()) return
      e.preventDefault()
      this.root.focus()
      this.sink.focus({ preventScroll: true })
    })

    // 触摸点一下：只聚焦，不阻止默认行为。
    // 用 touchend 而不是 touchstart，让系统的长按/双击选词有机会先触发。
    this.root.addEventListener('touchend', e => {
      if (window.getSelection()?.toString()) return
      // 不 preventDefault：否则会掐掉 iOS 的放大镜与"拷贝"菜单
      this.sink.focus({ preventScroll: true })
    })

    // 用户自己滚动：离开底部就暂停跟随，滑回底部就恢复。
    //
    // 关键是区分"用户滚的"和"程序滚的"：scrollToBottom() 改 scrollTop
    // 同样会触发 scroll 事件，如果一律按距离判断，程序刚滚到底又会被
    // 判成"用户往上翻了"，自动跟随就永久失效——这正是"内容不自动滚动"。
    this.root.addEventListener('scroll', () => {
      if (this.autoScrolling) return
      const distance = this.root.scrollHeight - this.root.scrollTop - this.root.clientHeight
      this.followOutput = distance < 80
    }, { passive: true })

    // 触摸/滚轮一开始就说明是用户操作
    this.root.addEventListener('touchmove', () => { this.autoScrolling = false }, { passive: true })
    this.root.addEventListener('wheel', () => { this.autoScrolling = false }, { passive: true })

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

    // 移动端软键盘：普通字符走 input 事件，中文等输入法走 compositionend。
    // 用 composing 标记避免输入法组合过程中把中间态发出去。
    let composing = false
    this.sink.addEventListener('compositionstart', () => { composing = true })
    this.sink.addEventListener('compositionend', e => {
      composing = false
      if (e.data) this.onInput?.(e.data)
      this.sink.value = ''
    })
    this.sink.addEventListener('input', () => {
      if (composing) return
      const value = this.sink.value
      if (!value) return
      this.sink.value = ''
      // 软键盘的回车是换行符，终端要的是回车符
      this.onInput?.(value.replace(/\n/g, '\r'))
    })
  }

  /**
   * 发送一段终端序列（供界面上的快捷键按钮调用）。
   *
   * 软键盘没有方向键、Ctrl、Esc，只能靠界面按钮补；
   * 这里统一走 onInput，和真实按键是同一条路径。
   */
  sendKey(sequence) {
    this.onInput?.(sequence)
    // 只在键盘已经弹起时才把焦点还给 textarea。
    //
    // 之前这里无条件 focus()：键盘本来是收起的，点按钮→textarea 拿到焦点
    // →iOS 弹起键盘→按钮的 preventDefault 让焦点又丢了→键盘立刻缩回去。
    // 用户看到的就是"闪一下又消失"。
    // 判断依据是 document.activeElement：键盘弹着的时候它就是 sink。
    if (document.activeElement === this.sink) {
      this.focus()
    }
  }

  #bindResize() {
    const measure = () => {
      const rect = this.root.getBoundingClientRect()
      // 标签被隐藏时宽高为 0，此时不能重算行列，否则会把远端 PTY 压成 20x5。
      if (rect.width < 40 || rect.height < 40) return
      const charWidth = this.#charWidth()
      const lineHeight = parseFloat(getComputedStyle(this.root).lineHeight) || 17
      const cols = Math.max(20, Math.floor((rect.width - 20) / charWidth))
      // 行列必须严格按容器算。之前 rows 有个 Math.max(5, ...) 下限：
      // 键盘弹出把容器压得很矮时，实际只放得下 3 行，但 rows 被抬到 5，
      // 多出的 2 行把 pre 撑高，于是出现一条很长的滚动条和一大片空白。
      // 下限取 3：键盘弹出时通常还剩 3-5 行可显示。
      // 取 1 会让 #fitScreen 把几乎所有内容推进 scrollback，
      // 用户回滚时看到一片历史，反而更乱。
      const rows = Math.max(3, Math.floor((rect.height - 16) / lineHeight))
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
    // 行数变化要双向处理：
    //   变少（键盘弹出、折叠侧栏）→ 多出的行推进 scrollback，别丢
    //   变多（键盘收起、展开侧栏）→ 从 scrollback 末尾取回来填满
    // 只做前一半的话，键盘收起后 screen 下半截是空的，
    // 看起来就是"中间一大片空白、命令行被截断"。
    const overflow = old.length - this.rows

    if (overflow > 0) {
      if (this.alternate === null) {
        for (let y = 0; y < overflow; y++) {
          this.scrollback.push(old[y])
          if (this.scrollback.length > this.maxScrollback) this.scrollback.shift()
        }
      }
      const next = this.#blankScreen()
      for (let y = 0; y < this.rows; y++) {
        const srcY = overflow + y
        if (srcY >= old.length) break
        for (let x = 0; x < Math.min(old[srcY]?.length ?? 0, this.cols); x++) {
          next[y][x] = old[srcY][x]
        }
      }
      return next
    }

    if (overflow < 0) {
      // 行数变多：先从 scrollback 尾部搬回最上面几行，补足差额
      const need = -overflow
      const back = []
      if (this.alternate === null) {
        while (back.length < need && this.scrollback.length > 0) {
          back.unshift(this.scrollback.pop())
        }
      }
      const next = this.#blankScreen()
      // 搬回来的行放最上面，原 screen 内容接在下面
      let dst = 0
      for (const line of back) {
        for (let x = 0; x < Math.min(line.length, this.cols); x++) next[dst][x] = line[x]
        dst += 1
      }
      for (let y = 0; y < old.length && dst < this.rows; y++, dst++) {
        for (let x = 0; x < Math.min(old[y]?.length ?? 0, this.cols); x++) {
          next[dst][x] = old[y][x]
        }
      }
      // 光标跟着下移搬回来的行数
      this.cursorY = Math.min(this.rows - 1, this.cursorY + back.length)
      return next
    }

    // 行数没变，只处理列变化
    const next = this.#blankScreen()
    for (let y = 0; y < Math.min(old.length, this.rows); y++) {
      for (let x = 0; x < Math.min(old[y]?.length ?? 0, this.cols); x++) {
        next[y][x] = old[y][x]
      }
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
      else if (code >= 30 && code <= 37) this.style.fg = palette16()[code - 30]
      else if (code === 39) this.style.fg = null
      else if (code >= 40 && code <= 47) this.style.bg = palette16()[code - 40]
      else if (code === 49) this.style.bg = null
      else if (code >= 90 && code <= 97) this.style.fg = palette16()[code - 90 + 8]
      else if (code >= 100 && code <= 107) this.style.bg = palette16()[code - 100 + 8]
      else if (code === 38 || code === 48) {
        const target = code === 38 ? 'fg' : 'bg'
        if (args[i + 1] === 5) {
          this.style[target] = palette256()[args[i + 2]] ?? null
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

    // 行数变了（例如 scrollback 增长、窗口缩放、reset 清空缓存）才重建容器结构。
    // 只比 childElementCount 不够：reset/repaint 会清空 lineCache 但行数不变，
    // 那样下面的 entry 会是 undefined。
    if (this.#lineCache.length !== total || this.pre.childElementCount !== total) {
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

    // 跟随到底部。
    //
    // 用标志位而不是"离底部多远"来判断：键盘弹出、旋转屏幕都会改变
    // clientHeight，按距离算会把用户按在中间不动。
    // 只有用户自己往上滑了，才停止自动跟随。
    if (this.followOutput) this.scrollToBottom()
  }

  /**
   * 在终端顶部短暂显示一句提示。
   *
   * 粘贴失败这类"什么都没发生"的情况，用户会以为按钮坏了，
   * 给一句话说明该怎么做。
   */
  showHint(text, ms = 3000) {
    if (this.hintTimer) clearTimeout(this.hintTimer)
    this.hintEl?.remove()
    const el = document.createElement('div')
    el.textContent = text
    el.style.cssText = [
      'position:absolute', 'left:8px', 'right:8px', 'top:8px', 'z-index:5',
      'padding:8px 12px', 'border-radius:8px', 'font-size:13px',
      'background:rgba(0,0,0,.82)', 'color:#fff', 'text-align:center',
      'pointer-events:none',
    ].join(';')
    this.root.appendChild(el)
    this.hintEl = el
    this.hintTimer = setTimeout(() => { el.remove(); this.hintEl = null }, ms)
  }

  /** 滚到最底。给"回到底部"按钮和键盘收起后调用。 */
  scrollToBottom() {
    this.autoScrolling = true
    this.root.scrollTop = this.root.scrollHeight
    this.followOutput = true
    // 下一帧再解除标记，让这次的 scroll 事件被跳过
    requestAnimationFrame(() => { this.autoScrolling = false })
  }

  /** 聚焦到终端，用户可以直接敲键盘。 */
  focus() {
    // 只聚焦隐藏的 textarea，不要先 focus 外层 div：
    // 先 div 后 textarea 会让 textarea 短暂失焦，iOS 可能趁这一瞬间收起键盘。
    try {
      this.sink.focus({ preventScroll: true })
    } catch {
      this.sink.focus()
    }
  }

  /**
   * 换一个容器重新挂载，保留全部屏幕内容与滚动历史。
   *
   * 切换 DSH 会话时 main slot 的组件会被卸载，但连接和内容不该跟着丢，
   * 所以会话对象持有终端模型，组件重新挂载时调用它把 DOM 接回去。
   */
  /**
   * 主题切换后强制重绘。
   *
   * 单元格里存的是具体色值（如 #1f2328），不是变量，所以换主题时
   * 必须清掉行缓存重新画一遍，否则旧颜色会留在屏幕上。
   */
  repaint() {
    this.#lineCache = []
    this.#scrollPainted = -1
    this.render()
  }

  /** 清空屏幕和 scrollback，用于 Host 发来的 snapshot。 */
  reset() {
    this.#reset()
    this.parserState = 'text'
    this.csiBuffer = ''
    this.wrapPending = false
    this.savedCursor = { x: 0, y: 0 }
    this.followOutput = true
    this.#lineCache = []
    this.#scrollPainted = -1
    this.render()
  }

  reattach(container) {
    if (this.container === container && this.root.parentNode === container) {
      this.render()
      return
    }
    this.observer?.disconnect()
    this.root.remove()
    this.container = container
    this.#lineCache = []
    this.#scrollPainted = -1
    this.#buildDom()
    this.#bindInput()
    this.#bindResize()
    this.render()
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
    fg = bg ?? 'var(--ssh-term-bg, #1e1e1e)'
    bg = t ?? 'var(--ssh-term-fg, #e6e6e6)'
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
      scrollToBottom: '回到底部',
      close: '关闭',
      trustTitle: '首次连接这台服务器',
      trustBody: '无法确认这是你要连的服务器。请核对指纹：',
      trustAccept: '信任并继续',
      trustChangedTitle: '主机指纹已变化',
      trustChangedBody: '这可能意味着服务器被重装，也可能是有人在冒充它。',
      trustConfirm: '我已核实，这是预期的密钥变更',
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
      scrollToBottom: 'Scroll to bottom',
      close: 'Close',
      trustTitle: 'First connection to this server',
      trustBody: 'This host cannot be verified. Compare the fingerprint:',
      trustAccept: 'Trust and continue',
      trustChangedTitle: 'Host key changed',
      trustChangedBody: 'The server may have been reinstalled, or someone may be impersonating it.',
      trustConfirm: 'I verified this key change',
      forgetHost: 'Forget key',
      error: 'Error',
    }

    // ── 样式（只用 DSH 主题 token） ─────────────────────────────────────
    const styles = {
      page: {
        display: 'flex', width: '100%', minHeight: 0, minWidth: 0,
        overflow: 'hidden',
        // 不要 z-index：之前设了 zIndex:1 又 position:relative，
        // 会让整个面板压在 DSH 侧栏之上，横屏时展开按钮和标签页的叉
        // 就点不动了。交给正常的 DOM 顺序即可。
        background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-text-l1)',
        // 填满 DSH 给的那一格，同时不超过可视视口。
        // height:100% 负责填满，max-height:100dvh 负责在键盘弹出时收缩——
        // 两个一起用，既不会盖住 DSH 的按钮，也不会伸到键盘底下。
        height: '100%',
        maxHeight: '100dvh',
      },
      sidebar: {
        width: 240, flex: '0 0 240px', display: 'flex', flexDirection: 'column',
        // 分隔线改由 main 的 borderLeft 画：那样从顶部一直贯到底，
        // 不会在快捷键条那一行断掉（侧栏自己画只能画到侧栏底部）。
        minHeight: 0, height: '100%', overflow: 'hidden',
        background: 'var(--dsw-alias-bg-base)',
      },
      sidebarCollapsed: { width: 44, flex: '0 0 44px' },
      // 折叠时头部只放一个按钮，居中显示，和下面的主机图标对齐
      sidebarHeadCollapsed: { justifyContent: 'center', padding: '10px 0' },
      // 行内编辑/删除按钮：和头部新建按钮同一套外框与尺寸。
      iconBtn: {
        border: '1px solid var(--dsw-alias-border-l1)', background: 'transparent',
        color: 'inherit', borderRadius: 6, cursor: 'pointer',
        width: 30, height: 30, padding: 0, fontFamily: 'inherit',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        fontSize: 16, lineHeight: 1,
      },
      // 头部按钮：图标要够大，用固定方块保证点击热区
      // 和 hostAvatar 保持完全相同的尺寸与圆角，
      // 折叠态下展开按钮和主机图标才是同一条竖线。
      headBtn: {
        border: '1px solid var(--dsw-alias-border-l1)', background: 'transparent',
        color: 'inherit', borderRadius: 8, cursor: 'pointer',
        width: 32, height: 32, padding: 0, fontFamily: 'inherit',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        fontSize: 16, lineHeight: 1, flex: '0 0 auto',
      },
      // 和 tabBar 保持相同高度（36px），两边的横线才能接成一条直线。
      // 之前一个是 padding 10px、一个是 6px，横线错开几像素，看着就是"没对齐"。
      sidebarHead: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '0 12px', height: 36, boxSizing: 'border-box',
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
        fontSize: 13, fontWeight: 600, flex: '0 0 auto',
      },
      hostList: { flex: 1, minHeight: 0, overflowY: 'auto', padding: 6 },
      // 悬浮在终端右下角的"回到底部"
      jumpBottom: {
        position: 'absolute', right: 14, bottom: 14,
        width: 40, height: 40, borderRadius: 20, padding: 0,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-overlay)',
        color: 'inherit', cursor: 'pointer',
        fontSize: 18, lineHeight: 1, fontFamily: 'inherit',
        boxShadow: '0 2px 8px rgba(0,0,0,.18)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      },
      // 折叠态：只显示主机名首字，宽度固定 44px 不随内容变化
      hostListCompact: {
        flex: 1, minHeight: 0, overflowY: 'auto', padding: '6px 0',
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
      },
      hostAvatar: {
        width: 32, height: 32, flex: '0 0 auto', padding: 0,
        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8,
        background: 'transparent', color: 'inherit', cursor: 'pointer',
        fontFamily: 'inherit', fontSize: 13, fontWeight: 600, lineHeight: 1,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        textTransform: 'uppercase',
      },
      hostAvatarActive: {
        background: 'var(--dsw-alias-appearance-selected-fill)',
        borderColor: 'var(--dsw-alias-appearance-selected-border)',
      },
      sidebarBody: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' },
      hostRow: {
        display: 'flex', alignItems: 'center', gap: 8, padding: '7px 8px',
        borderRadius: 6, cursor: 'pointer', fontSize: 13, userSelect: 'none',
      },
      hostRowActive: { background: 'var(--dsw-alias-appearance-selected-fill)' },
      hostName: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      hostAddr: { fontSize: 11, opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      main: {
        flex: 1, display: 'flex', flexDirection: 'column',
        minWidth: 0, minHeight: 0,
        background: 'var(--dsw-alias-bg-base)',
        // 整条竖分隔线用外阴影画，不用 border 也不用 inset：
        // border 会被 overflow:hidden 的子元素盖掉一截，inset 阴影同理。
        // 外阴影画在元素左边界之外，任何子元素都盖不住，线一定贯通。
        boxShadow: '-1px 0 0 0 var(--dsw-alias-border-l1)',
        overflow: 'hidden',
      },
      tabBar: {
        display: 'flex', alignItems: 'center', gap: 4,
        padding: '0 8px', height: 36, boxSizing: 'border-box',
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
        overflowX: 'auto', flex: '0 0 auto',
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
        // 铺满整个主区再居中，否则只在内容自身高度里居中，看起来贴在顶部。
        position: 'absolute', inset: 0,
        display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: 8,
        opacity: 0.6, fontSize: 13, pointerEvents: 'none',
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

    /**
     * 折叠态显示的首字。
     *
     * 中文取第一个字，英文取首字母；名称以符号开头时退回到用户名，
     * 避免整列都是同一个符号看不出区别。
     */
    function hostInitial(host) {
      const source = (host.name || host.username || '?').trim()
      const first = [...source][0] ?? '?'
      return /^[\p{L}\p{N}]/u.test(first) ? first.toUpperCase() : first
    }

    /**
     * 跟随可视视口高度（键盘弹出时它会变小）。
     *
     * iOS 软键盘弹出不会改变 window.innerHeight，也不会触发 resize，
     * 只会让 visualViewport 变矮。不用它的话，底部那排快捷键就被键盘盖住，
     * 表现为"要滚到最下面才看得到"。
     */
    function useViewportHeight() {
      const [state, setState] = useState({ height: null, keyboardBottom: 0 })
      useEffect(() => {
        const vv = window.visualViewport
        if (!vv) return undefined
        const update = () => {
          const covered = window.innerHeight - vv.height - vv.offsetTop
          setState(prev => {
            const next = {
              height: Math.round(vv.height),
              keyboardBottom: covered > 80 ? Math.round(covered) : 0,
            }
            // 值没变就不 setState，避免每帧重渲染
            if (prev.height === next.height && prev.keyboardBottom === next.keyboardBottom) return prev
            return next
          })
        }
        update()
        vv.addEventListener('resize', update)
        vv.addEventListener('scroll', update)
        // iOS 第二次弹键盘时 visualViewport 的 resize 有时不触发，
        // 用 window.resize 和定时轮询兜底。轮询只在页面可见时跑。
        window.addEventListener('resize', update)
        const timer = setInterval(() => {
          if (document.visibilityState === 'visible') update()
        }, 400)
        return () => {
          vv.removeEventListener('resize', update)
          vv.removeEventListener('scroll', update)
          window.removeEventListener('resize', update)
          clearInterval(timer)
        }
      }, [])
      return state
    }

    /**
     * 订阅一个媒体查询。
     *
     * 手机横竖屏切换、iPad 分屏都会改变可用宽度，布局要跟着变，
     * 不能只在挂载时读一次。
     */
    function useMediaQuery(query) {
      const [matches, setMatches] = useState(() =>
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          ? window.matchMedia(query).matches
          : false)
      useEffect(() => {
        if (typeof window.matchMedia !== 'function') return undefined
        const mql = window.matchMedia(query)
        const onChange = () => setMatches(mql.matches)
        onChange()
        mql.addEventListener('change', onChange)
        return () => mql.removeEventListener('change', onChange)
      }, [query])
      return matches
    }

    // ── 图标 ─────────────────────────────────────────────────────────────
    // 统一 16px、1.8 描边，尺寸和宿主侧栏图标一致；用 SVG 而不是字符，
    // 因为 ✎ ✕ 这类字形在不同字体下大小不一，很难对齐。
    function icon(paths, size = 16) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        style: { display: 'block', pointerEvents: 'none' },
      }, paths.map((d, i) => h('path', { key: i, d })))
    }
    const IconPlus = size => icon(['M12 5v14', 'M5 12h14'], size)
    const IconEdit = size => icon(['M12 20h9', 'M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z'], size)
    const IconTrash = size => icon(['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v6', 'M14 11v6'], size)
    const IconCollapse = size => icon(['M15 6l-6 6 6 6'], size)
    const IconExpand = size => icon(['M9 6l6 6-6 6'], size)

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
          style: { display: 'flex', gap: 6, opacity: hover ? 1 : 0, transition: 'opacity .12s', flex: '0 0 auto' },
        },
          h('button', {
            style: styles.iconBtn,
            title: t('edit'),
            onClick: e => { e.stopPropagation(); onEdit() },
          }, IconEdit(16)),
          h('button', {
            style: { ...styles.iconBtn, color: '#e5534b' },
            title: t('remove'),
            onClick: e => { e.stopPropagation(); onRemove() },
          }, IconTrash(16))))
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

    // ── 软键盘快捷键条 ───────────────────────────────────────────────────
    /**
     * 移动端没有物理键盘，方向键、Ctrl、Esc、Tab 这些只能靠按钮补。
     *
     * 桌面端不显示（有真键盘），只在触摸设备出现，
     * 免得白占一行高度。
     */
    // 顺序按使用频率排：方向键和粘贴在最前，常用的左手边。
    // Ctrl-C 保留：数字键盘的删除键只删字符，中断正在跑的程序必须靠它。
    const TOUCH_KEYS = [
      { label: '↑', seq: '\x1b[A', title: '上一条' },
      { label: '↓', seq: '\x1b[B', title: '下一条' },
      { label: '←', seq: '\x1b[D', title: '左移' },
      { label: '→', seq: '\x1b[C', title: '右移' },
      { label: 'Tab', seq: '\t', title: '补全' },
      { label: '^C', seq: '\x03', title: '中断当前程序' },
      { label: '^L', seq: '\x0c', title: '清屏' },
      { label: 'Esc', seq: '\x1b', title: '退出 / 取消' },
    ]

    /**
     * 快捷键条上的一个按钮。
     *
     * 触摸设备只走 touchstart：click 在 iOS 上本来就有延迟，
     * 而且 touchstart + click 会各触发一次，同一个键就发了两遍。
     * 非触摸设备（鼠标）才走 click。
     */
    function KeyButton({ label, title, onPress }) {
      const isTouchDevice = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0
      // 同一个按钮在极短时间内只认一次按压。
      // 即使某些浏览器 touchstart 之后又补发 click，也不会重复发送。
      const lastFired = useRef(0)
      const fire = () => {
        const now = Date.now()
        if (now - lastFired.current < 400) return
        lastFired.current = now
        onPress()
      }
      // 用 div 而不是 button：button 是「可聚焦元素」，点它会让隐藏的
      // textarea 失焦，iOS 于是把软键盘收起来，用户得再点一次输入区。
      // div 不参与焦点管理，点完键盘不会掉。
      // 键盘弹着的时候，点按钮会让 textarea 失焦、键盘缩回去，
      // 所以要把焦点还给它。但**只在键盘已经弹起时**才这么做：
      // 键盘本来收着时去 focus，会把它弹起来，紧接着 preventDefault
      // 又让它缩回去，用户看到的就是"闪一下又消失"。
      const keepKeyboard = () => {
        const sink = document.querySelector('.dsh-ssh-term textarea')
        if (!sink) return
        // activeElement 是 sink 说明键盘此刻正开着
        if (document.activeElement !== sink) return
        try {
          sink.focus({ preventScroll: true })
        } catch {
          sink.focus()
        }
      }
      const handlers = isTouchDevice
        ? {
            onTouchStart: e => {
              e.preventDefault()
              keepKeyboard()
              fire()
            },
            // 部分 iOS 版本在 touchstart 之后还会发 mousedown，
            // 一并发就又把焦点抢走，这里也拦掉
            onMouseDown: e => e.preventDefault(),
          }
        : { onClick: e => { e.preventDefault(); fire() } }
      return h('div', {
        role: 'button',
        'aria-label': title,
        title,
        style: keyBtnStyle(),
        ...handlers,
      }, label)
    }

    /**
     * 底部快捷键条。
     *
     * 用 position:fixed 钉在可视视口底部，而不是跟着 flex 布局走。
     *
     * 原因：iOS 软键盘弹出时，页面布局高度并不会跟着变，只是被键盘盖住。
     * 靠 flex 把工具栏推到"容器底部"是不可靠的——容器底部往往在键盘下面，
     * 于是工具栏跑到屏幕中间、和键盘之间留一大段空白。
     * fixed + visualViewport 偏移才是唯一稳定的做法。
     */
    function KeyBar({ term, collapsed, onToggle }) {
      // 收起态：只留一条窄把手，点一下展开。
      // 键盘弹出时自动收起，避免被 iOS 的输入辅助栏压住。
      if (collapsed) {
        return h('div', {
          style: {
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            flex: '0 0 auto', height: 22,
            background: 'var(--dsw-alias-bg-l1)',
            borderTop: '1px solid var(--dsw-alias-border-l1)',
            WebkitUserSelect: 'none', userSelect: 'none',
          },
        }, h('div', {
          role: 'button',
          'aria-label': '展开快捷键',
          onTouchStart: e => { e.preventDefault(); onToggle() },
          onClick: e => { e.preventDefault(); onToggle() },
          style: {
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '0 14px', height: '100%', cursor: 'pointer',
            fontSize: 11, opacity: 0.65,
          },
        }, '⌃ 快捷键'))
      }

      return h('div', {
        style: {
          display: 'flex', gap: 4, padding: '6px 8px',
          overflowX: 'auto',
          flex: '0 0 auto',
          background: 'var(--dsw-alias-bg-l1)',
          borderTop: '1px solid var(--dsw-alias-border-l1)',
          WebkitUserSelect: 'none', userSelect: 'none',
          scrollbarWidth: 'none',
        },
      },
        // 收起按钮放最前，随时可以腾出空间
        h('div', {
          role: 'button',
          'aria-label': '收起快捷键',
          onTouchStart: e => { e.preventDefault(); onToggle() },
          onClick: e => { e.preventDefault(); onToggle() },
          style: { ...keyBtnStyle(), minWidth: 30, opacity: 0.6 },
        }, '⌄'),
        h(KeyButton, { key: 'paste', label: '^V', title: '粘贴', onPress: () => pasteInto(term) }),
        TOUCH_KEYS.map(k => h(KeyButton, {
          key: k.label,
          label: k.label,
          title: k.title,
          onPress: () => term?.sendKey(k.seq),
        })))
    }

    /**
     * 快捷键按钮的统一外观。
     *
     * 之前每个按钮都带边框和独立底色，一排看过去全是小方框，很吵。
     * 改成无边框 + 轻微底色：靠间距区分彼此，整体是一条干净的工具栏。
     */
    function keyBtnStyle() {
      return {
        // 窄一点，一栏能放下更多键；间距也收紧
        flex: '0 0 auto', minWidth: 38, height: 32, padding: '0 6px',
        border: 'none', borderRadius: 7,
        background: 'var(--dsw-alias-bg-l2, rgba(127,127,127,.12))',
        color: 'inherit',
        fontFamily: 'inherit', fontSize: 14, cursor: 'pointer',
        // div 不是按钮，要自己排文字
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        userSelect: 'none', WebkitUserSelect: 'none',
        // 触摸时不要有高亮闪烁
        WebkitTapHighlightColor: 'transparent',
        // 彻底关掉长按菜单、双击缩放、拖拽：
        // 之前点 ↑↓ 会弹出系统的"粘贴"菜单，就是这几项没关。
        WebkitTouchCallout: 'none',
        touchAction: 'manipulation',
      }
    }

    /**
     * 把剪贴板内容送进终端。
     *
     * 读剪贴板必须在用户手势里发起，否则 iOS 会静默拒绝。
     * 读不到时退回"手动粘贴"提示，而不是什么都不发生。
     */
    /**
     * 把剪贴板内容送进终端。
     *
     * iOS 要求读剪贴板必须发生在用户手势的同步调用栈里。用 await 包一层
     * 就脱离了手势，readText() 会返回空字符串——这正是"点 ^V 什么都没粘贴"
     * 的原因。所以这里不用 async，直接拿 Promise 再回调。
     */
    function pasteInto(term) {
      if (!term) return
      // 只在键盘已经弹起时才补焦点，理由同 KeyButton.keepKeyboard：
      // 键盘收着时去 focus 会把它弹起又缩回，闪一下。
      if (document.activeElement === term.sink) term.focus?.()

      const write = text => {
        if (!text) return
        // 多行粘贴逐行执行；换行统一成回车
        term.sendKey(text.replace(/\r?\n/g, '\r'))
      }

      // 路线一：Clipboard API。iOS 16.4+ 支持，但首次会弹权限询问。
      if (navigator.clipboard?.readText) {
        navigator.clipboard.readText().then(text => {
          if (text) { write(text); return }
          // 返回空串：要么剪贴板真的是空，要么权限被拒。
          // 退到路线二，让用户自己触发一次系统粘贴。
          requestManualPaste(term)
        }).catch(() => requestManualPaste(term))
        return
      }

      requestManualPaste(term)
    }

    /**
     * 兜底：让用户用系统菜单粘贴。
     *
     * iOS 上读剪贴板经常被静默拒绝（返回空串）。这时候与其什么都不发生，
     * 不如把终端聚焦并提示一句，用户长按输入区就能用系统的"粘贴"。
     */
    function requestManualPaste(term) {
      term.showHint?.('长按输入区选择「粘贴」，或直接在键盘上点粘贴')
    }

    // ── 会话仓库 ─────────────────────────────────────────────────────────
    /**
     * 浏览器侧的会话视图。
     *
     * SSH 连接和权威屏幕在 Host 的 SessionManager 里。这里只保存
     * sessionId、attachToken 和终端模型；WebSocket 断了就重新 attach。
     */
    const SESSION_STORAGE_KEY = 'dsh-ssh-console.sessions'

    /**
     * 会话 attach 管理器。
     *
     * SSH 会话在 Host 上，浏览器只负责把 WebSocket 接上去。切换 DSH 会话、
     * 切后台、刷新页面时，连接可以断，但 sessionId 和 attachToken 还在，
     * 回来重新 attach 即可，不需要重新输密码。
     */
    class SessionStore {
      constructor() {
        this.sessions = new Map()   // hostId -> session
        this.listeners = new Set()
        this.openTabs = []
        this.activeTab = null
        this.restored = new Map()
        this.#restore()
      }

      #restore() {
        try {
          const raw = globalThis.sessionStorage?.getItem(SESSION_STORAGE_KEY)
          if (!raw) return
          const data = JSON.parse(raw)
          if (Array.isArray(data?.sessions)) {
            for (const item of data.sessions) {
              if (item?.hostId && item?.sessionId && item?.attachToken) {
                this.restored.set(item.hostId, item)
              }
            }
          }
          if (Array.isArray(data?.tabs)) this.openTabs = data.tabs
          this.activeTab = data?.active ?? null
        } catch {
          // sessionStorage 在隐私模式下可能不可用。
        }
      }

      #persist() {
        try {
          const sessions = [...this.sessions.values()]
            .filter(session => session.sessionId && session.attachToken)
            .map(session => ({
              hostId: session.hostId,
              sessionId: session.sessionId,
              attachToken: session.attachToken,
            }))
          globalThis.sessionStorage?.setItem(SESSION_STORAGE_KEY, JSON.stringify({
            sessions,
            tabs: this.openTabs,
            active: this.activeTab,
          }))
        } catch {
          // 存不下就算了，内存里的会话仍然可用。
        }
      }

      setTabs(tabs, active) {
        this.openTabs = tabs
        this.activeTab = active
        this.#persist()
        for (const fn of this.listeners) fn(null)
      }

      subscribe(fn) {
        this.listeners.add(fn)
        return () => this.listeners.delete(fn)
      }

      #notify(hostId) {
        const session = hostId ? this.sessions.get(hostId) : null
        session?.hooks?.onStatus?.(session.status)
        for (const fn of this.listeners) fn(hostId)
      }

      get(hostId) {
        return this.sessions.get(hostId)
      }

      has(hostId) {
        return this.sessions.has(hostId)
      }

      /**
       * 取一个会话对象。已有 sessionId 就 attach；没有就创建新会话。
       * 组件挂载时调用，返回的对象立即有 term，可以 reattach DOM。
       */
      ensure(host, hooks) {
        const existing = this.sessions.get(host.id)
        if (existing) {
          existing.hooks = hooks
          if (!existing.ws && existing.sessionId && !existing.creating) this.#attach(existing)
          return existing
        }

        const restored = this.restored.get(host.id)
        const session = this.#newSession(host, hooks)
        this.sessions.set(host.id, session)

        if (restored) {
          session.sessionId = restored.sessionId
          session.attachToken = restored.attachToken
          session.status = 'detached'
          this.restored.delete(host.id)
          this.#attach(session)
        } else {
          this.#create(session)
        }
        return session
      }

      #newSession(host, hooks) {
        const session = {
          hostId: host.id,
          host,
          hooks,
          ws: null,
          term: null,
          sessionId: null,
          attachToken: null,
          lastSeq: null,
          status: 'connecting',
          message: '',
          pending: null,
          closed: false,
          creating: false,
          autoCreateTried: false,
        }
        session.term = new LightTerminal(document.createElement('div'), {
          cols: 120,
          rows: 30,
          onInput: data => this.input(host.id, data),
          onResize: (cols, rows) => this.resize(host.id, cols, rows),
        })
        return session
      }

      async #create(session) {
        if (session.creating || session.closed) return
        session.creating = true
        try {
          const result = await api('/sessions', {
            method: 'POST',
            body: JSON.stringify({
              hostId: session.host.id,
              cols: session.term.cols,
              rows: session.term.rows,
            }),
          })
          if (session.closed) {
            try { await api(`/sessions/${encodeURIComponent(result.sessionId)}`, { method: 'DELETE' }) } catch {}
            return
          }
          session.sessionId = result.sessionId
          session.attachToken = result.attachToken
          session.status = result.state === 'ready' ? 'connected' : 'connecting'
          session.closed = false
          this.#persist()
          this.#notify(session.hostId)
          this.#attach(session)
        } catch (err) {
          session.status = 'error'
          session.message = err.message
          this.#notify(session.hostId)
        } finally {
          session.creating = false
        }
      }

      #attach(session) {
        if (!session.sessionId || !session.attachToken || session.closed) return
        if (session.ws && (session.ws.readyState === WebSocket.OPEN || session.ws.readyState === WebSocket.CONNECTING)) {
          return
        }
        if (session.ws) {
          try { session.ws.close() } catch {}
          session.ws = null
        }

        const url = new URL(`${API}/ws`, window.location.origin)
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
        const ws = new WebSocket(url.toString())
        ws.binaryType = 'arraybuffer'
        session.ws = ws
        session.status = 'connecting'
        this.#notify(session.hostId)

        ws.onopen = () => {
          if (session.ws !== ws) return
          ws.send(JSON.stringify({
            type: 'attach',
            sessionId: session.sessionId,
            token: session.attachToken,
            cols: session.term.cols,
            rows: session.term.rows,
            lastSeq: session.lastSeq,
          }))
        }

        ws.onmessage = ev => {
          if (session.ws !== ws) return
          if (typeof ev.data !== 'string') {
            this.#onBinary(session, ev.data)
            return
          }
          let msg
          try { msg = JSON.parse(ev.data) } catch { return }
          this.#onMessage(session, msg)
        }

        ws.onerror = () => {
          if (session.ws !== ws) return
          if (session.status !== 'closed' && session.status !== 'error') {
            session.status = 'detached'
            this.#notify(session.hostId)
          }
        }

        ws.onclose = () => {
          if (session.ws !== ws) return
          session.ws = null
          if (session.status !== 'closed' && session.status !== 'error') {
            session.status = 'detached'
            this.#notify(session.hostId)
          }
        }
      }

      #onBinary(session, data) {
        if (!(data instanceof ArrayBuffer) || data.byteLength < 4) return
        const bytes = new Uint8Array(data)
        const seq = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0)
        if (session.lastSeq !== null && seq <= session.lastSeq) return
        session.lastSeq = seq
        session.term?.write(new TextDecoder().decode(bytes.subarray(4)))
      }

      #onMessage(session, msg) {
        switch (msg?.type) {
          case 'attached':
            session.autoCreateTried = false
            session.status = msg.state === 'ready' ? 'connected' : (msg.state || 'connecting')
            this.#notify(session.hostId)
            break

          case 'snapshot':
            session.term?.reset()
            session.term?.write(String(msg.data ?? ''))
            if (Number.isInteger(msg.seq)) session.lastSeq = msg.seq
            this.#notify(session.hostId)
            break

          case 'hostkey':
            session.pending = {
              kind: msg.changedFrom ? 'changed' : 'unknown',
              fingerprint: msg.fingerprint,
              changedFrom: msg.changedFrom,
            }
            session.status = 'hostkey'
            this.#notify(session.hostId)
            break

          case 'auth':
            session.pending = null
            session.status = 'auth'
            session.term?.focus?.()
            this.#notify(session.hostId)
            break

          case 'ready':
            session.pending = null
            session.status = 'connected'
            this.#notify(session.hostId)
            break

          case 'trusted':
            session.pending = null
            session.status = 'connecting'
            this.#notify(session.hostId)
            break

          case 'closed':
            session.status = 'closed'
            session.message = msg.reason ?? ''
            session.pending = null
            session.sessionId = null
            session.attachToken = null
            session.lastSeq = null
            this.#persist()
            this.#notify(session.hostId)
            break

          case 'error': {
            const staleSession = Boolean(session.sessionId)
            if (['SESSION_CLOSED', 'SESSION_EXPIRED', 'SESSION_NOT_FOUND', 'BAD_TOKEN'].includes(msg.code)) {
              session.status = 'closed'
              session.message = msg.message ?? '会话已结束，请重新连接'
              session.pending = null
              session.sessionId = null
              session.attachToken = null
              session.lastSeq = null
              this.#persist()
              this.#notify(session.hostId)
              // 刷新页面后 Host 上的旧会话可能已经过期。不要只显示
              // “已断开”让用户再点一次，直接建一条新会话回到密码提示。
              if (staleSession && !session.closed && !session.autoCreateTried) {
                session.autoCreateTried = true
                this.#create(session)
              }
            } else {
              session.status = 'error'
              session.message = msg.message ?? '出错了'
              this.#notify(session.hostId)
            }
            break
          }
        }
      }

      input(hostId, data) {
        const session = this.sessions.get(hostId)
        const ws = session?.ws
        if (!ws || ws.readyState !== WebSocket.OPEN) return
        ws.send(JSON.stringify({ type: 'input', data }))
      }

      resize(hostId, cols, rows) {
        const session = this.sessions.get(hostId)
        const ws = session?.ws
        if (!ws || ws.readyState !== WebSocket.OPEN) return
        ws.send(JSON.stringify({ type: 'resize', cols, rows }))
      }

      /** 信任指纹。会话继续用同一条 WebSocket，不销毁终端、不重连。 */
      async trust(session, fingerprint, confirm = false) {
        if (!session?.sessionId) return
        await api(`/sessions/${encodeURIComponent(session.sessionId)}/trust`, {
          method: 'POST',
          body: JSON.stringify({ fingerprint, confirm }),
        })
        session.pending = null
        this.#notify(session.hostId)
      }

      /** 取消指纹确认：删掉 Host 上的半开会话，保留终端内容。 */
      async cancel(session) {
        const id = session?.sessionId
        if (!session) return
        session.pending = null
        session.sessionId = null
        session.attachToken = null
        session.lastSeq = null
        session.status = 'closed'
        session.message = ''
        try { session.ws?.close() } catch {}
        session.ws = null
        this.#persist()
        this.#notify(session.hostId)
        if (id) {
          try { await api(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }) } catch {}
        }
      }

      /** 用户点重新连接。有 sessionId 就 attach，没有就新建会话。 */
      reconnect(session) {
        if (!session) return
        session.pending = null
        if (session.sessionId) {
          this.#attach(session)
          return
        }
        session.term?.reset()
        session.status = 'connecting'
        session.message = ''
        this.#create(session)
      }

      /** 只断开浏览器这一侧，Host 上的 SSH 会话保留。 */
      detach(hostId) {
        const session = this.sessions.get(hostId)
        if (!session) return
        const ws = session.ws
        if (ws && ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify({ type: 'detach' })) } catch {}
        }
        try { ws?.close() } catch {}
        session.ws = null
        if (session.status !== 'closed' && session.status !== 'error') session.status = 'detached'
        this.#notify(hostId)
      }

      detachAll() {
        for (const hostId of [...this.sessions.keys()]) this.detach(hostId)
      }

      /** 关闭并删除会话。只有用户关标签或删主机时调用。 */
      async close(hostId) {
        const session = this.sessions.get(hostId)
        if (!session) return
        const id = session.sessionId
        session.closed = true
        try { session.ws?.close() } catch {}
        session.ws = null
        session.term?.dispose()
        this.sessions.delete(hostId)
        this.#persist()
        this.#notify(hostId)
        if (id) {
          try { await api(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }) } catch {}
        }
      }

      /** 页面回到前台：把没有 WebSocket 的会话重新接上。 */
      resumeAll() {
        for (const session of this.sessions.values()) {
          if (!session.ws && session.sessionId && !session.creating) this.#attach(session)
        }
      }

      repaintAll() {
        for (const session of this.sessions.values()) session.term?.repaint()
      }

      /** 插件卸载时只 detach；Host 的 grace 计时器会负责收尾。 */
      closeAll() {
        this.detachAll()
      }
    }

    // ── 单个终端标签 ─────────────────────────────────────────────────────
    /**
     * 一个终端标签的视图。
     *
     * 它不持有连接：WebSocket 和终端模型都在 SessionStore 里。
     * 组件挂载时把终端的 DOM 接进来，卸载时只解绑，连接继续跑。
     */
    function TerminalTab({ host, t, active, store, onStatus, keyboardBottom }) {
      const holderRef = useRef(null)
      // 触摸设备，或窄屏（手机横竖屏）。
      // 只用 pointer:coarse 不够：iPad 接妙控键盘时是 fine，但用户照样会点屏幕。
      const coarse = useMediaQuery('(pointer: coarse)')
      const narrow = useMediaQuery('(max-width: 768px)')
      const isTouch = coarse || narrow || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
      // 用户手动把快捷键条钉住（键盘弹出时也保持展开）
      const [keybarPinned, setKeybarPinned] = useState(false)
      // 用户往上翻了历史 → 显示"回到底部"按钮
      const [scrolledUp, setScrolledUp] = useState(false)
      // 主机密钥变更时必须手动勾选，不能一键信任
      const [confirmChanged, setConfirmChanged] = useState(false)

      const jumpToBottom = useCallback(() => {
        store.get(host.id)?.term?.scrollToBottom()
        setScrolledUp(false)
      }, [store, host.id])

      // 轮询终端的跟随状态：终端在 store 里，没有直接的订阅通道，
      // 每秒查一次足够了，开销可以忽略。
      useEffect(() => {
        const id = setInterval(() => {
          const term = store.get(host.id)?.term
          if (term) setScrolledUp(!term.followOutput)
        }, 800)
        return () => clearInterval(id)
      }, [store, host.id])
      const [session, setSession] = useState(() => store.get(host.id))
      const [, forceRender] = useState(0)

      // 订阅这个主机的状态变化
      useEffect(() => {
        const unsub = store.subscribe(hostId => {
          // hostId 为 null 表示"全部刷新"（例如页面回到前台时的整体检查）
          if (hostId !== null && hostId !== host.id) return
          setSession(store.get(host.id))
          forceRender(n => n + 1)
        })
        return unsub
      }, [store, host.id])

      // 挂载 / 切换标签时把终端 DOM 接上
      useEffect(() => {
        const holder = holderRef.current
        if (!holder) return
        const s = store.ensure(host, { onStatus })
        setSession(s)
        if (s.term) s.term.reattach(holder)
        if (active) requestAnimationFrame(() => { s.term?.measure?.(); s.term?.focus?.() })
        // 卸载时不关闭连接：这正是"切走再回来不用重输密码"的关键
      }, [store, host.id, active])

      // 键盘弹出或收起都会改变可视高度，此时必须重新滚到底，
      // 否则用户看到的是中间某一行，还得自己滑。
      useEffect(() => {
        const term = store.get(host.id)?.term
        if (!term) return undefined
        // 等一帧，让布局先按新高度排好
        const id = requestAnimationFrame(() => term.scrollToBottom())
        return () => cancelAnimationFrame(id)
      }, [store, host.id, keyboardBottom])

      const acceptKey = async () => {
        if (!session?.pending) return
        if (session.pending.kind === 'changed' && !confirmChanged) return
        try {
          await store.trust(
            session,
            session.pending.fingerprint,
            session.pending.kind === 'changed' ? confirmChanged : false,
          )
        } catch (err) {
          session.pending = null
          session.message = `保存指纹失败：${err.message}`
          session.status = 'error'
          forceRender(n => n + 1)
        }
      }

      const status = session?.status ?? 'connecting'
      const message = session?.message ?? ''
      const pending = session?.pending ?? null

      useEffect(() => {
        setConfirmChanged(false)
      }, [pending?.fingerprint])

      return h('div', { style: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' } },
        status === 'closed' || status === 'error' || status === 'detached'
          ? h('div', { style: styles.banner },
              h('span', null, status === 'error' ? `${t('error')}: ${message}` : t('disconnected')),
              h('button', {
                style: { ...styles.btn, marginLeft: 10 },
                onClick: () => store.reconnect(session),
              }, t('reconnect')))
          : null,
        h('div', {
          ref: holderRef,
          style: {
            flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
            position: 'relative',
          },
        },
          // 用户往上翻了历史时，给一个一键回到底部的按钮
          scrolledUp
            ? h('button', {
                title: t('scrollToBottom'),
                onTouchStart: e => { e.preventDefault(); jumpToBottom() },
                onClick: e => { e.preventDefault(); jumpToBottom() },
                style: styles.jumpBottom,
              }, '↓')
            : null),
        // 快捷键条：
        // 键盘弹出时 iOS 会把可视区压得很矮，这一条要么被辅助栏压住、
        // 要么把终端挤没。所以做成可收起——键盘一弹出就自动收，
        // 只留一个小把手；用户需要 ^C 这类键时再点开。
        isTouch
          ? h(KeyBar, {
              term: session?.term,
              collapsed: keyboardBottom > 0 && !keybarPinned,
              onToggle: () => setKeybarPinned(v => !v),
            })
          : null,
        pending
          ? h('div', { style: styles.modalMask },
              h('div', { style: styles.modal },
                h('div', { style: { fontSize: 14, fontWeight: 600 } },
                  pending.kind === 'changed' ? t('trustChangedTitle') : t('trustTitle')),
                h('div', { style: { fontSize: 12, opacity: 0.85 } },
                  pending.kind === 'changed' ? t('trustChangedBody') : t('trustBody')),
                pending.kind === 'changed'
                  ? h('div', { style: { fontSize: 11, opacity: 0.7 } },
                      h('div', null, `old: ${pending.changedFrom}`),
                      h('div', null, `new: ${pending.fingerprint}`))
                  : null,
                h('code', {
                  style: {
                    fontSize: 12, wordBreak: 'break-all', padding: 8, borderRadius: 6,
                    background: 'var(--dsw-alias-bg-l1)',
                  },
                }, pending.fingerprint),
                pending.kind === 'changed'
                  ? h('label', {
                      style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 },
                    },
                      h('input', {
                        type: 'checkbox',
                        checked: confirmChanged,
                        onChange: e => setConfirmChanged(e.target.checked),
                      }),
                      t('trustConfirm'))
                  : null,
                h('div', { style: styles.modalActions },
                  h('button', {
                    style: styles.btn,
                    onClick: () => {
                      store.cancel(session)
                      forceRender(n => n + 1)
                    },
                  }, t('cancel')),
                  h('button', {
                    style: {
                      ...styles.btnPrimary,
                      ...(pending.kind === 'changed' && !confirmChanged
                        ? { opacity: 0.5, cursor: 'not-allowed' }
                        : {}),
                    },
                    disabled: pending.kind === 'changed' && !confirmChanged,
                    onClick: acceptKey,
                  }, t('trustAccept')))))
          : null)
    }

    // ── 主页面 ───────────────────────────────────────────────────────────
    function ConsolePanel({ t, store }) {
      const [hosts, setHosts] = useState([])
      // 标签列表从 store 恢复：离开插件页再回来时，之前开着的标签要还在。
      const [tabs, setTabs] = useState(() => store.openTabs.map(tab => {
        const alive = store.get(tab.hostId)
        return { ...tab, status: alive && !alive.closed ? alive.status : 'closed' }
      }))
      const [activeTab, setActiveTab] = useState(() => store.activeTab)

      // 把标签状态写回 store，供下次挂载恢复
      useEffect(() => { store.setTabs(tabs, activeTab) }, [store, tabs, activeTab])
      const [editing, setEditing] = useState(null) // null | {} | host
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      // 窄屏（手机竖屏、iPad 分屏）默认收起侧栏，把宽度全留给终端；
      // 宽屏（横屏、桌面）默认展开。用户手动切换后以用户的为准。
      const { height: viewportHeight, keyboardBottom } = useViewportHeight()
      // 记录面板在正常布局里的位置和宽度，键盘弹出改用 fixed 时按它摆，
      // 这样既跟着键盘收缩，又不会横跨到 DSH 侧栏上。

      const isNarrow = useMediaQuery('(max-width: 768px)')
      const [collapsed, setCollapsed] = useState(isNarrow)
      const [userToggled, setUserToggled] = useState(false)
      useEffect(() => {
        // 只有用户没手动改过时才跟随屏幕变化，避免横屏时把用户的选择冲掉
        if (!userToggled) setCollapsed(isNarrow)
      }, [isNarrow, userToggled])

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
          // 会话可能还活着（之前打开过但标签被关掉了除外），沿用它的状态
          const alive = store.get(host.id)
          return [...prev, {
            hostId: host.id,
            title: `${host.username}@${host.host}`,
            status: alive && !alive.closed ? alive.status : 'connecting',
          }]
        })
        setActiveTab(host.id)
      }, [store])

      const closeTab = useCallback(hostId => {
        // 关闭标签 = 用户明确表示不要这个会话了，这时才真正断开 SSH。
        store.close(hostId)
        setTabs(prev => {
          const next = prev.filter(tab => tab.hostId !== hostId)
          if (activeTab === hostId) setActiveTab(next.length ? next[next.length - 1].hostId : null)
          return next
        })
      }, [activeTab, store])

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

      return h('div', {
        // 高度必须跟着 visualViewport 走。
        //
        // iOS 软键盘弹出时：window.innerHeight 不变、父容器高度不变、
        // 100dvh 也不一定变，只有 visualViewport.height 会变小。
        // 不按它设高度，面板就会伸到键盘底下，最后几行永远看不到、
        // 也滚不出来。
        // 高度取「DSH 给的空间」和「可视视口」的较小值：
        //   - 100% 负责填满 DSH 那一格（横屏、桌面都正确）
        //   - visualViewport.height 负责在键盘弹出时收缩
        // 只用 100% 键盘会遮住底部；只用视口值会盖住 DSH 的导航栏。
        // 键盘弹出时把面板钉在可视视口里。
        //
        // 只设 height 不够：DSH 给的那一格在 iOS 上不会跟着键盘缩，
        // 面板按父容器撑满后会伸到键盘底下，于是终端只占顶部一小块、
        // 下面全是空白。改成 fixed + 可视视口坐标，位置由 visualViewport
        // 决定，键盘怎么变都跟得上。
        // 只设高度，不改 position。
        // 键盘弹出时用 visualViewport.height 收缩，并扣掉 iOS 输入辅助栏
        // 那一截（约 46px，网页读不到它，只能估）。
        // 不要改成 fixed：脱离 flex 之后 main/termArea 的高度链会断，
        // 终端会缩到顶部一小块、下面留一大片空白。
        style: viewportHeight
          ? {
              ...styles.page,
              height: keyboardBottom > 0 ? viewportHeight - 46 : viewportHeight,
            }
          : styles.page,
      },
        // 侧栏
        h('div', { style: { ...styles.sidebar, ...(collapsed ? styles.sidebarCollapsed : {}) } },
          h('div', { style: { ...styles.sidebarHead, ...(collapsed ? styles.sidebarHeadCollapsed : {}) } },
            collapsed
              ? null
              : h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t('title')),
            h('div', { style: { display: 'flex', gap: 4, flex: '0 0 auto' } },
              collapsed ? null : h('button', {
                style: styles.headBtn,
                title: t('add'),
                onClick: () => setEditing({}),
              }, IconPlus(16)),
              h('button', {
                style: styles.headBtn,
                title: collapsed ? t('expand') : t('collapse'),
                onClick: () => { setUserToggled(true); setCollapsed(v => !v) },
              }, collapsed ? IconExpand(16) : IconCollapse(16)))),
          collapsed
            ? h('div', { style: styles.hostListCompact },
                hosts.map(host => h('button', {
                  key: host.id,
                  style: {
                    ...styles.hostAvatar,
                    ...(activeTab === host.id ? styles.hostAvatarActive : {}),
                  },
                  title: `${host.name}\n${host.username}@${host.host}:${host.port}`,
                  onClick: () => openHost(host),
                }, hostInitial(host))))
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
                    store,
                    keyboardBottom,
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
        // 会话仓库挂在插件作用域，生命周期长于任何一次组件挂载，
        // 这样切换 DSH 会话时 SSH 连接不会被断开。
        // SSH 会话在 Host 上，浏览器只负责 attach。离开页面时 detach，
        // 回来时 resumeAll() 重新接上；密码不需要重输。
        const store = new SessionStore()
        ctx.effect(() => () => store.closeAll(), 'ssh-console: detach sessions on unload')

        // 页面切后台 / 回到前台。后台不主动断，iOS 挂起 WebSocket 也没关系；
        // 回到前台时把已经断掉的会话重新 attach。
        ctx.effect(() => {
          const onVisibility = () => {
            if (document.visibilityState === 'visible') store.resumeAll()
          }
          const onFocus = () => {
            if (document.visibilityState === 'visible') store.resumeAll()
          }
          const onPageShow = () => store.resumeAll()
          document.addEventListener('visibilitychange', onVisibility)
          window.addEventListener('focus', onFocus)
          window.addEventListener('pageshow', onPageShow)
          return () => {
            document.removeEventListener('visibilitychange', onVisibility)
            window.removeEventListener('focus', onFocus)
            window.removeEventListener('pageshow', onPageShow)
          }
        }, 'ssh-console: resume on foreground')

        // 页面即将被卸载：只 detach，Host 上的会话按 grace 保留。
        ctx.effect(() => {
          const onHide = () => store.detachAll()
          window.addEventListener('pagehide', onHide)
          return () => window.removeEventListener('pagehide', onHide)
        }, 'ssh-console: detach on pagehide')

        ctx.effect(() => {
          const observer = new MutationObserver(() => store.repaintAll())
          observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
          return () => observer.disconnect()
        }, 'ssh-console: repaint on theme change')

        // 注入一次 blink 动画
        ctx.effect(() => {
          const style = document.createElement('style')
          style.textContent = [
            '@keyframes dsh-ssh-blink{0%,49%{opacity:1}50%,100%{opacity:0}}',
            // 浅色主题：浅底深字。DSH 在 body 上打 data-ds-dark-theme 表示深色。
            ':root{--ssh-term-bg:#fbfbfc;--ssh-term-fg:#1f2328;--ssh-term-sel:#b6d7ff}',
            'body[data-ds-dark-theme] :root{--ssh-term-bg:#1e1e1e;--ssh-term-fg:#e6e6e6;--ssh-term-sel:#2f4a6d}',
            // 变量挂在 body 上更可靠（:root 与 body 的继承关系在 DSH 里会变）
            'body{--ssh-term-bg:#fbfbfc;--ssh-term-fg:#1f2328;--ssh-term-sel:#b6d7ff}',
            'body[data-ds-dark-theme]{--ssh-term-bg:#1e1e1e;--ssh-term-fg:#e6e6e6;--ssh-term-sel:#2f4a6d}',
            '.dsh-ssh-term ::selection{background:var(--ssh-term-sel)}',
          ].join('\n')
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
          inject: () => ({ t, store }),
        }, ConsolePanel))
      },
    }
  },
})
