/**
 * 终端外观：主题预设、DSH 跟随、持久化和变更通知。
 *
 * 主题只影响 xterm 的 ITheme；字号和字体始终从 DSH 的终端设置读取。
 */

const STORAGE_KEY = 'dsh-ssh-console.appearance.v1'
const FONT_STACK = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

const PALETTE_DARK = [
  '#1e1e1e', '#f14c4c', '#3fbf7f', '#e0c341', '#4b8fe0', '#c678dd', '#3fbcd6', '#d8d8d8',
  '#7a7a7a', '#ff6b6b', '#5fe08f', '#ffd93d', '#6ba8ff', '#e08ff0', '#5fd0e8', '#ffffff',
]
const PALETTE_LIGHT = [
  '#1f2328', '#c62828', '#1b7f4b', '#8a6100', '#1a5fb4', '#7b3fa0', '#0b6e8c', '#3d444d',
  '#6e7781', '#d1242f', '#1a7f37', '#9a6700', '#0969da', '#8250df', '#1b7c83', '#57606a',
]

const SOFT = {
  light: {
    background: '#fdf6e3', foreground: '#657b83', cursor: '#657b83', cursorAccent: '#fdf6e3',
    selectionBackground: '#eee8d5',
    black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900',
    blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
    brightBlack: '#002b36', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83',
    brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3',
  },
  dark: {
    background: '#002b36', foreground: '#839496', cursor: '#839496', cursorAccent: '#002b36',
    selectionBackground: '#073642',
    black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900',
    blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
    brightBlack: '#002b36', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83',
    brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3',
  },
}

const VIVID = {
  light: {
    background: '#fafafa', foreground: '#383a42', cursor: '#526fff', cursorAccent: '#fafafa',
    selectionBackground: '#e5e5e6',
    black: '#383a42', red: '#e45649', green: '#50a14f', yellow: '#c18401',
    blue: '#4078f2', magenta: '#a626a4', cyan: '#0184bc', white: '#a0a1a7',
    brightBlack: '#4f525e', brightRed: '#e06c75', brightGreen: '#98c379', brightYellow: '#e5c07b',
    brightBlue: '#61afef', brightMagenta: '#c678dd', brightCyan: '#56b6c2', brightWhite: '#ffffff',
  },
  dark: {
    background: '#282c34', foreground: '#abb2bf', cursor: '#528bff', cursorAccent: '#282c34',
    selectionBackground: '#3e4451',
    black: '#282c34', red: '#e06c75', green: '#98c379', yellow: '#e5c07b',
    blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#abb2bf',
    brightBlack: '#5c6370', brightRed: '#e06c75', brightGreen: '#98c379', brightYellow: '#e5c07b',
    brightBlue: '#61afef', brightMagenta: '#c678dd', brightCyan: '#56b6c2', brightWhite: '#ffffff',
  },
}

const CONTRAST = {
  light: {
    background: '#ffffff', foreground: '#000000', cursor: '#000000', cursorAccent: '#ffffff',
    selectionBackground: '#cce5ff',
    black: '#000000', red: '#b00020', green: '#006400', yellow: '#7a4f00',
    blue: '#0033cc', magenta: '#6a1b9a', cyan: '#006666', white: '#333333',
    brightBlack: '#555555', brightRed: '#d32f2f', brightGreen: '#008000', brightYellow: '#9a6700',
    brightBlue: '#0055ff', brightMagenta: '#8e24aa', brightCyan: '#008080', brightWhite: '#000000',
  },
  dark: {
    background: '#000000', foreground: '#ffffff', cursor: '#ffffff', cursorAccent: '#000000',
    selectionBackground: '#264f78',
    black: '#000000', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c',
    blue: '#6ea8ff', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
    brightBlack: '#888888', brightRed: '#ff6e6e', brightGreen: '#69ff94', brightYellow: '#ffffa5',
    brightBlue: '#8fc3ff', brightMagenta: '#ff92d0', brightCyan: '#a4f3ff', brightWhite: '#ffffff',
  },
}

export const THEMES = [
  { id: 'follow', labelKey: 'themeFollow', preview: { light: '#ffffff', dark: '#1e1e1e' } },
  { id: 'classic', labelKey: 'themeClassic', preview: { light: '#fbfbfc', dark: '#1e1e1e' } },
  { id: 'soft', labelKey: 'themeSoft', preview: { light: '#fdf6e3', dark: '#002b36' } },
  { id: 'vivid', labelKey: 'themeVivid', preview: { light: '#fafafa', dark: '#282c34' } },
  { id: 'contrast', labelKey: 'themeContrast', preview: { light: '#ffffff', dark: '#000000' } },
]

const VALID = new Set(THEMES.map(theme => theme.id))
let current = load()
const listeners = new Set()
let observer = null

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { theme: 'follow' }
    const parsed = JSON.parse(raw)
    return { theme: VALID.has(parsed?.theme) ? parsed.theme : 'follow' }
  } catch {
    return { theme: 'follow' }
  }
}

function persist() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(current)) } catch { /* private mode */ }
}

function emit() {
  for (const listener of listeners) {
    try { listener(current) } catch { /* one terminal must not break the rest */ }
  }
}

function ensureObserver() {
  if (observer || typeof MutationObserver === 'undefined' || !document.body) return
  observer = new MutationObserver(() => emit())
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ['data-ds-dark-theme', 'style'],
  })
}

export function getAppearance() {
  return current
}

export function setAppearance(patch) {
  const next = { ...current, ...patch }
  if (!VALID.has(next.theme)) next.theme = 'follow'
  if (next.theme === current.theme) return
  current = next
  persist()
  emit()
}

export function subscribeAppearance(listener) {
  ensureObserver()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function css(name, fallback) {
  const value = getComputedStyle(document.body).getPropertyValue(name).trim()
  return value || fallback
}

function followTheme(dark) {
  const background = css('--dsw-alias-bg-base', dark ? '#1e1e1e' : '#fbfbfc')
  const foreground = css('--dsw-alias-label-primary', dark ? '#e6e6e6' : '#1f2328')
  const palette = dark ? PALETTE_DARK : PALETTE_LIGHT
  return {
    background, foreground, cursor: foreground, cursorAccent: background,
    selectionBackground: dark ? '#2f4a6d' : '#b6d7ff',
    black: palette[0], red: palette[1], green: palette[2], yellow: palette[3],
    blue: palette[4], magenta: palette[5], cyan: palette[6], white: palette[7],
    brightBlack: palette[8], brightRed: palette[9], brightGreen: palette[10], brightYellow: palette[11],
    brightBlue: palette[12], brightMagenta: palette[13], brightCyan: palette[14], brightWhite: palette[15],
  }
}

function classicTheme(dark) {
  const palette = dark ? PALETTE_DARK : PALETTE_LIGHT
  return {
    background: dark ? '#1e1e1e' : '#fbfbfc',
    foreground: dark ? '#e6e6e6' : '#1f2328',
    cursor: dark ? '#e6e6e6' : '#1f2328',
    cursorAccent: dark ? '#1e1e1e' : '#fbfbfc',
    selectionBackground: dark ? '#2f4a6d' : '#b6d7ff',
    black: palette[0], red: palette[1], green: palette[2], yellow: palette[3],
    blue: palette[4], magenta: palette[5], cyan: palette[6], white: palette[7],
    brightBlack: palette[8], brightRed: palette[9], brightGreen: palette[10], brightYellow: palette[11],
    brightBlue: palette[12], brightMagenta: palette[13], brightCyan: palette[14], brightWhite: palette[15],
  }
}

export function resolveTheme(themeId, dark) {
  if (themeId === 'soft') return { ...SOFT[dark ? 'dark' : 'light'] }
  if (themeId === 'vivid') return { ...VIVID[dark ? 'dark' : 'light'] }
  if (themeId === 'contrast') return { ...CONTRAST[dark ? 'dark' : 'light'] }
  if (themeId === 'classic') return classicTheme(dark)
  return followTheme(dark)
}

export function resolveFont() {
  const style = getComputedStyle(document.body)
  const parsed = Number.parseFloat(style.getPropertyValue('--dsh-terminal-font-size'))
  const fontSize = Number.isFinite(parsed) ? Math.min(24, Math.max(10, parsed)) : 13
  const custom = style.getPropertyValue('--dsh-font-family-terminal').trim()
  const fontFamily = custom ? `${custom}, ${FONT_STACK}` : FONT_STACK
  return { fontSize, fontFamily }
}

export function isDarkTheme() {
  return document.body?.hasAttribute('data-ds-dark-theme') ?? false
}
