/**
 * xterm.js 终端视图。
 *
 * 只做三件事：把 xterm 挂到容器、把用户输入交给 SessionStore、
 * 把 Host 发来的输出写进屏幕。会话和屏幕状态都不在这里。
 */
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import xtermCss from '@xterm/xterm/css/xterm.css'

export { xtermCss }

const PALETTE_DARK = [
  '#1e1e1e', '#f14c4c', '#3fbf7f', '#e0c341', '#4b8fe0', '#c678dd', '#3fbcd6', '#d8d8d8',
  '#7a7a7a', '#ff6b6b', '#5fe08f', '#ffd93d', '#6ba8ff', '#e08ff0', '#5fd0e8', '#ffffff',
]
const PALETTE_LIGHT = [
  '#1f2328', '#c62828', '#1b7f4b', '#8a6100', '#1a5fb4', '#7b3fa0', '#0b6e8c', '#3d444d',
  '#6e7781', '#d1242f', '#1a7f37', '#9a6700', '#0969da', '#8250df', '#1b7c83', '#57606a',
]

/** 当前主题是深色还是浅色。DSH 用 body[data-ds-dark-theme] 标记。 */
export function isDarkTheme() {
  return document.body?.hasAttribute('data-ds-dark-theme') ?? false
}

function themeFor(dark) {
  const palette = dark ? PALETTE_DARK : PALETTE_LIGHT
  return {
    background: dark ? '#1e1e1e' : '#fbfbfc',
    foreground: dark ? '#e6e6e6' : '#1f2328',
    cursor: dark ? '#e6e6e6' : '#1f2328',
    cursorAccent: dark ? '#1e1e1e' : '#fbfbfc',
    selectionBackground: dark ? '#2f4a6d' : '#b6d7ff',
    black: palette[0],
    red: palette[1],
    green: palette[2],
    yellow: palette[3],
    blue: palette[4],
    magenta: palette[5],
    cyan: palette[6],
    white: palette[7],
    brightBlack: palette[8],
    brightRed: palette[9],
    brightGreen: palette[10],
    brightYellow: palette[11],
    brightBlue: palette[12],
    brightMagenta: palette[13],
    brightCyan: palette[14],
    brightWhite: palette[15],
  }
}

export class TerminalView {
  constructor({ onInput, onResize, dark = isDarkTheme() } = {}) {
    this.onInput = onInput
    this.onResize = onResize
    this.dark = dark
    this.container = null
    this.observer = null
    this.raf = 0
    this.fitTimer = 0
    this.disposed = false
    this.touch = null
    this.touchBound = false

    this.term = new Terminal({
      cols: 120,
      rows: 30,
      scrollback: 2000,
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.2,
      // 触摸滚动按行调用 scrollLines；用短动画抹平行间跳变。
      smoothScrollDuration: 100,
      theme: themeFor(dark),
    })
    this.fitAddon = new FitAddon()
    this.term.loadAddon(this.fitAddon)
    this.term.onData(data => this.onInput?.(data))
    this.term.onResize(({ cols, rows }) => this.onResize?.(cols, rows))

    this.scheduleFit = this.scheduleFit.bind(this)
    this.onWindowResize = () => this.scheduleFit()
    window.addEventListener('resize', this.onWindowResize)
    window.visualViewport?.addEventListener('resize', this.onWindowResize)
  }

  /** 第一次 open 创建 DOM；之后把同一个 term.element 移到新容器。 */
  attach(container) {
    if (!container || this.disposed) return
    this.container = container
    if (!this.term.element) {
      this.term.open(container)
    } else if (this.term.element.parentNode !== container) {
      container.appendChild(this.term.element)
    }
    this.observe()
    this.bindTouch()
    this.scheduleFit()
    const fontsReady = document.fonts?.ready
    if (fontsReady?.then) fontsReady.then(() => this.scheduleFit()).catch(() => {})
  }

  observe() {
    this.observer?.disconnect()
    if (typeof ResizeObserver === 'function' && this.container) {
      this.observer = new ResizeObserver(() => this.scheduleFit())
      this.observer.observe(this.container)
    }
  }

  scheduleFit() {
    if (this.disposed) return
    // 侧栏/横竖屏切换时容器会经过一段很窄的中间宽度。立刻 fit 会把
    // Host 屏幕压到十几列，长行被截断且无法恢复。等尺寸稳定再 fit。
    clearTimeout(this.fitTimer)
    this.fitTimer = setTimeout(() => {
      this.fitTimer = 0
      if (this.disposed || this.raf) return
      this.raf = requestAnimationFrame(() => {
        this.raf = 0
        this.fit()
      })
    }, 60)
  }

  lineHeight() {
    const screen = this.term.element?.querySelector('.xterm-screen')
    if (screen && this.term.rows > 0) {
      const height = screen.getBoundingClientRect().height / this.term.rows
      if (height > 0) return height
    }
    const size = Number(this.term.options.fontSize) || 13
    const ratio = Number(this.term.options.lineHeight) || 1.2
    return size * ratio
  }

  /**
   * 终端自身在移动端没有可靠的原生触摸滚动：xterm 的 gesture 监听会
   * 拦掉一部分 touchmove。这里按手指位移直接改 viewport.scrollTop，
   * 只拦截明确的上下拖动，点击、长按选择仍走原生行为。
   */
  bindTouch() {
    const el = this.term.element
    if (!el || this.touchBound) return
    this.touchBound = true
    el.addEventListener('touchstart', this.onTouchStart, { passive: false })
    el.addEventListener('touchmove', this.onTouchMove, { passive: false })
    el.addEventListener('touchend', this.onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', this.onTouchEnd, { passive: true })
  }

  onTouchStart = e => {
    if (e.touches.length !== 1) {
      this.touch = null
      return
    }
    // 键盘已经打开时，阻止触摸把焦点从 textarea 移走，否则滚动会收起键盘。
    // 键盘关闭时不拦截，保留长按选择和系统菜单。
    if (document.activeElement === this.term.textarea) e.preventDefault()
    this.touch = { y: e.touches[0].clientY, lines: 0, moved: false }
  }

  onTouchMove = e => {
    const touch = this.touch
    if (!touch || e.touches.length !== 1) return
    const dy = e.touches[0].clientY - touch.y
    if (!touch.moved && Math.abs(dy) > 6) touch.moved = true
    if (!touch.moved) return
    const lineHeight = this.lineHeight()
    if (!lineHeight) return
    e.preventDefault()
    e.stopPropagation()
    // scrollLines 正数向底部滚；手指上移（dy < 0）应看后面的内容，
    // 所以用 -dy 换算，方向与手指一致。scrollLines 只接受整数行。
    const lines = Math.trunc(-dy / lineHeight)
    const delta = lines - touch.lines
    if (delta !== 0) {
      touch.lines = lines
      this.term.scrollLines(delta)
    }
  }

  onTouchEnd = () => {
    this.touch = null
  }

  fit() {
    if (this.disposed || !this.container) return
    const rect = this.container.getBoundingClientRect()
    // 隐藏的 tab 尺寸为 0，过窄的中间态会把 PTY 压成十几列。
    if (rect.width < 160 || rect.height < 80) return
    try {
      const dims = this.fitAddon.proposeDimensions()
      if (!dims || dims.cols < 20 || dims.rows < 5) return
      this.fitAddon.fit()
    } catch {
      // xterm 在 DOM 尚未稳定时可能拒绝 fit，下一帧会重试。
    }
  }

  write(data) {
    if (!this.disposed) this.term.write(data)
  }

  reset() {
    if (!this.disposed) this.term.reset()
  }

  focus() {
    if (!this.disposed) this.term.focus()
  }

  paste(text) {
    if (!this.disposed) this.term.paste(text)
  }

  input(sequence) {
    if (!this.disposed) this.term.input(sequence, true)
  }

  scrollToBottom() {
    if (!this.disposed) this.term.scrollToBottom()
  }

  get scrolledUp() {
    if (this.disposed) return false
    const buffer = this.term.buffer.active
    return buffer.viewportY < buffer.baseY
  }

  get textarea() {
    return this.term.textarea
  }

  get cols() {
    return this.term.cols
  }

  get rows() {
    return this.term.rows
  }

  setTheme(dark) {
    this.dark = dark
    if (!this.disposed) this.term.options.theme = themeFor(dark)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
    clearTimeout(this.fitTimer)
    this.fitTimer = 0
    this.observer?.disconnect()
    this.observer = null
    if (this.touchBound && this.term.element) {
      this.term.element.removeEventListener('touchstart', this.onTouchStart)
      this.term.element.removeEventListener('touchmove', this.onTouchMove)
      this.term.element.removeEventListener('touchend', this.onTouchEnd)
      this.term.element.removeEventListener('touchcancel', this.onTouchEnd)
    }
    this.touchBound = false
    this.touch = null
    window.removeEventListener('resize', this.onWindowResize)
    window.visualViewport?.removeEventListener('resize', this.onWindowResize)
    this.term.dispose()
    this.container = null
  }
}
