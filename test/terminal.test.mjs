// 终端渲染器的行为测试。
//
// DSH 插件的 client.js 运行在浏览器里，但渲染器本身是纯逻辑 + 一个很薄的
// DOM 层，用一个最小 DOM 替身就能在 Node 里跑起来，不必起浏览器。
import test from 'node:test'
import assert from 'node:assert/strict'

// ── 最小 DOM 替身 ────────────────────────────────────────────────────────
class El {
  constructor(tag) {
    this.tagName = tag
    this.children = []
    this.parentNode = null
    this.style = { cssText: '' }
    this.className = ''
    this._text = ''
  }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child }
  remove() { this.parentNode = null }
  addEventListener() {}
  setAttribute() {}
  getBoundingClientRect() { return this._rect ?? { width: 1000, height: 600 } }
  get scrollHeight() { return 600 }
  get scrollTop() { return 0 }
  set scrollTop(_v) {}
  get clientHeight() { return 600 }
  replaceChildren(...nodes) { this.children = []; for (const n of nodes) this.appendChild(n) }
  replaceWith() {}
  cloneNode() { const e = new El(this.tagName); e._text = this._text; return e }
  querySelectorAll() { return [] }
  focus() {}
  get childElementCount() { return this.children.length }
  get textContent() { return this._text }
  set textContent(v) { this._text = v }
}

globalThis.document = {
  createElement: tag => new El(tag),
  createDocumentFragment: () => new El('frag'),
  head: new El('head'),
}
globalThis.window = { getSelection: () => ({ toString: () => '' }) }
globalThis.ResizeObserver = class { observe() {} disconnect() {} }
globalThis.getComputedStyle = () => ({ lineHeight: '17px' })
// 测试里直接同步执行，避免依赖真实帧循环
globalThis.requestAnimationFrame = fn => { fn(); return 1 }
globalThis.cancelAnimationFrame = () => {}

// 从 client.js 里抽出内联的终端实现，避免复制一份实现导致两边漂移。
const { readFile } = await import('node:fs/promises')
const { fileURLToPath } = await import('node:url')
const { dirname, join } = await import('node:path')
const { writeFile, unlink } = await import('node:fs/promises')

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = await readFile(join(root, 'client.js'), 'utf8')
const startMarker = '    // ═══ 终端实现（内联，模块表拿不到 xterm） ═══'
const endMarker = '    // ═══ 终端实现结束 ═══'
const start = source.indexOf(startMarker)
const end = source.indexOf(endMarker)
assert.ok(start >= 0 && end > start, 'client.js 里应能找到内联终端实现')

const body = source.slice(start, end).replace(startMarker, '')
const tmp = join(root, '.terminal-extract.test.mjs')
await writeFile(tmp, `${body}\nexport { LightTerminal, encodeKey }\n`)
const { LightTerminal, encodeKey } = await import(tmp)
await unlink(tmp)

/** 从终端模型里取某一行的可见文本。 */
function lineText(term, row) {
  return term.screen[row].map(c => c.ch).join('').trimEnd()
}

test('writes plain text to the first line', () => {
  const term = new LightTerminal(new El('div'), { cols: 80, rows: 24, onInput() {} })
  term.write('hello world')
  assert.equal(lineText(term, 0), 'hello world')
})

test('reset clears the screen and scrollback', () => {
  const term = new LightTerminal(new El('div'), { cols: 20, rows: 5, onInput() {} })
  term.write('hello')
  term.write('\r\nworld')
  term.reset()
  assert.equal(lineText(term, 0), '')
  assert.equal(term.scrollback.length, 0)
})

test('applies SGR colours and resets them', () => {
  const term = new LightTerminal(new El('div'), { cols: 80, rows: 24, onInput() {} })
  term.write('\x1b[32mgreen\x1b[0m plain')
  // 测试环境没有 data-ds-dark-theme，走浅色板
  assert.equal(term.screen[0][0].style.fg, '#1b7f4b')
  assert.equal(lineText(term, 0), 'green plain')
  // 重置后的字符不应继承绿色
  assert.equal(term.screen[0][6].style.fg, null)
})

test('switches palette with the dark theme flag', () => {
  // DSH 用 body[data-ds-dark-theme] 标记深色主题
  const attrs = new Set()
  globalThis.document.body = {
    hasAttribute: name => attrs.has(name),
    setAttribute: name => attrs.add(name),
    removeAttribute: name => attrs.delete(name),
  }
  const dark = new LightTerminal(new El('div'), { cols: 80, rows: 24, onInput() {} })
  dark.write('\x1b[32mgreen')
  assert.equal(dark.screen[0][0].style.fg, '#1b7f4b', 'light palette by default')

  attrs.add('data-ds-dark-theme')
  const darkTerm = new LightTerminal(new El('div'), { cols: 80, rows: 24, onInput() {} })
  darkTerm.write('\x1b[32mgreen')
  assert.equal(darkTerm.screen[0][0].style.fg, '#3fbf7f', 'dark palette when flagged')

  attrs.delete('data-ds-dark-theme')
})

test('handles 256-colour sequences', () => {
  const term = new LightTerminal(new El('div'), { cols: 80, rows: 24, onInput() {} })
  term.write('\x1b[38;5;196mR')
  assert.equal(term.screen[0][0].style.fg, 'rgb(255,0,0)')
})

test('clears the screen with CSI 2J', () => {
  const term = new LightTerminal(new El('div'), { cols: 80, rows: 24, onInput() {} })
  term.write('something\x1b[2J\x1b[H')
  assert.equal(lineText(term, 0), '')
})

test('keeps wide characters intact', () => {
  const term = new LightTerminal(new El('div'), { cols: 80, rows: 24, onInput() {} })
  term.write('中文测试')
  // 每个汉字占两列：字符存在首列，次列是占位
  const cells = term.screen[0].slice(0, 8).map(c => c.ch).join('')
  assert.equal(cells, '中文测试')
})

test('positions the cursor with CSI H', () => {
  const term = new LightTerminal(new El('div'), { cols: 80, rows: 24, onInput() {} })
  term.write('\x1b[5;10HX')
  assert.equal(term.screen[4][9].ch, 'X')
})

test('scrolls into scrollback when the screen fills', () => {
  const term = new LightTerminal(new El('div'), { cols: 80, rows: 24, onInput() {} })
  term.write('\r\n'.repeat(30))
  assert.ok(term.scrollback.length > 0, 'should have pushed lines into scrollback')
})

test('encodes the keys a shell needs', () => {
  const key = (k, mods = {}) => encodeKey({
    key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods,
  })
  assert.equal(key('Enter'), '\r')
  assert.equal(key('Backspace'), '\x7f')
  assert.equal(key('c', { ctrlKey: true }), '\x03')
  assert.equal(key('ArrowUp'), '\x1b[A')
  assert.equal(key('Tab'), '\t')
  assert.equal(key('Tab', { shiftKey: true }), '\x1b[Z')
  assert.equal(key('Escape'), '\x1b')
})

test('resizing keeps the last line and restores history', () => {
  // 键盘弹出时终端容器变矮、收起时变高。两向都要保住内容：
  // 变矮时多出的行进 scrollback，变高时再取回来。
  // 只做单向的话，键盘收起后下半截是空白、命令行看着被截断。
  const holder = new El('div')
  const term = new LightTerminal(holder, { cols: 40, rows: 10, onInput() {} })
  for (let i = 0; i < 8; i += 1) term.write(`LINE${i}\r\n`)
  term.write('LAST')

  const visible = () => term.screen
    .map(row => row.map(c => c.ch).join('').trimEnd())
    .filter(Boolean)

  assert.equal(visible().at(-1), 'LAST')

  // 键盘弹出：容器变矮
  term.root._rect = { width: 400, height: 120 }
  term.measure()
  assert.equal(visible().at(-1), 'LAST', 'shrinking must keep the last line')
  assert.ok(term.scrollback.length > 0, 'overflow rows go to scrollback')

  // 键盘收起：容器恢复
  term.root._rect = { width: 400, height: 300 }
  term.measure()
  assert.equal(visible().at(-1), 'LAST', 'growing must keep the last line')
  assert.equal(term.scrollback.length, 0, 'history comes back from scrollback')
})

test('rows match the container so no phantom scrollbar appears', () => {
  // 键盘弹出会把容器压得很矮。行列必须严格按容器算：
  // 之前 rows 有 Math.max(5, ...) 的下限，容器只放得下 3 行时仍按 5 行算，
  // 多出的 2 行把内容撑高，于是出现一条很长的滚动条和一大片空白。
  const holder = new El('div')
  const term = new LightTerminal(holder, { cols: 40, rows: 10, onInput() {} })

  // 只放得下 3 行的高度（行高 17px，上下 padding 16px）
  const heightFor3Rows = 3 * 17 + 16
  term.root._rect = { width: 400, height: heightFor3Rows }
  term.measure()

  assert.equal(term.rows, 3, 'rows must follow the container, not a 5-row floor')
  assert.equal(term.screen.length, 3, 'screen must have exactly rows lines')
})

test('a burst of writes stays fast', () => {
  const term = new LightTerminal(new El('div'), { cols: 80, rows: 24, onInput() {} })
  const started = performance.now()
  for (let i = 0; i < 500; i += 1) term.write('x')
  const elapsed = performance.now() - started
  // 阈值放得很宽：这里只想抓住「每次写入都整页重建」那类回归。
  assert.ok(elapsed < 1000, `500 writes took ${elapsed.toFixed(0)}ms`)
})
