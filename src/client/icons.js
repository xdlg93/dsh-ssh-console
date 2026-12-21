import { h } from './runtime.js'

/** 统一 16px、1.8 描边的 SVG 图标。 */
function icon(paths, size = 16) {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    style: { display: 'block', pointerEvents: 'none' },
  }, paths.map((d, index) => h('path', { key: index, d })))
}

export const IconPlus = size => icon(['M12 5v14', 'M5 12h14'], size)
export const IconEdit = size => icon(['M12 20h9', 'M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z'], size)
export const IconTrash = size => icon(['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v6', 'M14 11v6'], size)
export const IconCollapse = size => icon(['M15 6l-6 6 6 6'], size)
export const IconExpand = size => icon(['M9 6l6 6-6 6'], size)
export const IconPalette = size => icon(['M12 3a9 9 0 100 18h1.5a2.5 2.5 0 000-5H12a2 2 0 010-4h4a5 5 0 000-9z', 'M7 10h.01', 'M9 6h.01', 'M14 6h.01'], size)

/**
 * 侧栏入口。
 *
 * sidebar.panellist 会把内容渲染进导航行。这里必须直接返回 svg，
 * 再包 button/span 会让图标比原生面板高出几像素。
 */
export function NavButton({ size }) {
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
