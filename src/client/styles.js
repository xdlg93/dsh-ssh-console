/**
 * 只使用 DSH 主题 token，不写死颜色。
 * 布局用 flex 填满 slot；高度由 usePanelHeight 在运行时设置。
 */
export const styles = {
  page: {
    display: 'flex',
    width: '100%',
    minHeight: 0,
    minWidth: 0,
    overflow: 'hidden',
    background: 'var(--dsw-alias-bg-base)',
    color: 'var(--dsw-alias-text-l1)',
    height: '100%',
    maxHeight: 'none',
  },
  sidebar: {
    width: 240,
    flex: '0 0 240px',
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    height: '100%',
    overflow: 'hidden',
    background: 'var(--dsw-alias-bg-base)',
  },
  sidebarCollapsed: { width: 44, flex: '0 0 44px' },
  sidebarHeadCollapsed: { justifyContent: 'center', padding: '10px 0' },
  iconBtn: {
    border: '1px solid var(--dsw-alias-border-l1)',
    background: 'transparent',
    color: 'inherit',
    borderRadius: 6,
    cursor: 'pointer',
    width: 30,
    height: 30,
    padding: 0,
    fontFamily: 'inherit',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 16,
    lineHeight: 1,
  },
  headBtn: {
    border: '1px solid var(--dsw-alias-border-l1)',
    background: 'transparent',
    color: 'inherit',
    borderRadius: 8,
    cursor: 'pointer',
    width: 32,
    height: 32,
    padding: 0,
    fontFamily: 'inherit',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 16,
    lineHeight: 1,
    flex: '0 0 auto',
  },
  sidebarHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '0 12px',
    height: 36,
    boxSizing: 'border-box',
    borderBottom: '1px solid var(--dsw-alias-border-l1)',
    fontSize: 13,
    fontWeight: 600,
    flex: '0 0 auto',
  },
  hostList: { flex: 1, minHeight: 0, overflowY: 'auto', padding: 6 },
  jumpBottom: {
    position: 'absolute',
    right: 14,
    bottom: 14,
    width: 40,
    height: 40,
    borderRadius: 20,
    padding: 0,
    border: '1px solid var(--dsw-alias-border-l1)',
    background: 'var(--dsw-alias-bg-overlay)',
    color: 'inherit',
    cursor: 'pointer',
    fontSize: 18,
    lineHeight: 1,
    fontFamily: 'inherit',
    boxShadow: '0 2px 8px rgba(0,0,0,.18)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 5,
  },
  hostListCompact: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: '6px 0',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 6,
  },
  hostAvatar: {
    width: 32,
    height: 32,
    flex: '0 0 auto',
    padding: 0,
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: 8,
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 13,
    fontWeight: 600,
    lineHeight: 1,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    textTransform: 'uppercase',
  },
  hostAvatarActive: {
    background: 'var(--dsw-alias-appearance-selected-fill)',
    borderColor: 'var(--dsw-alias-appearance-selected-border)',
  },
  hostRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '7px 8px',
    borderRadius: 6,
    cursor: 'pointer',
    fontSize: 13,
    userSelect: 'none',
  },
  hostRowActive: { background: 'var(--dsw-alias-appearance-selected-fill)' },
  hostName: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  hostAddr: { fontSize: 11, opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  main: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    background: 'var(--dsw-alias-bg-base)',
    boxShadow: '-1px 0 0 0 var(--dsw-alias-border-l1)',
    overflow: 'hidden',
  },
  tabBar: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    padding: '0 8px',
    height: 36,
    boxSizing: 'border-box',
    borderBottom: '1px solid var(--dsw-alias-border-l1)',
    overflowX: 'auto',
    flex: '0 0 auto',
  },
  tab: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '5px 10px',
    borderRadius: 6,
    fontSize: 12,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    background: 'var(--dsw-alias-bg-l2)',
    border: '1px solid transparent',
  },
  tabActive: {
    background: 'var(--dsw-alias-appearance-selected-fill)',
    borderColor: 'var(--dsw-alias-appearance-selected-border)',
  },
  tabDot: { width: 6, height: 6, borderRadius: 3, flex: '0 0 auto' },
  termArea: { flex: 1, minHeight: 0, minWidth: 0, position: 'relative', overflow: 'hidden' },
  keyBar: {
    display: 'flex',
    flexDirection: 'column',
    flex: '0 0 auto',
    background: 'var(--dsw-alias-bg-l1)',
    borderBottom: '1px solid var(--dsw-alias-border-l1)',
    padding: '4px 8px 2px',
    gap: 2,
    WebkitUserSelect: 'none',
    userSelect: 'none',
  },
  keyBarRow: {
    display: 'flex',
    gap: 4,
    overflowX: 'auto',
    scrollbarWidth: 'none',
    // 横向拖动由 KeyBar 自己处理，避免 iOS 的原生滚动和焦点转移。
    touchAction: 'none',
    overscrollBehaviorX: 'contain',
    WebkitOverflowScrolling: 'auto',
  },
  keyHint: {
    fontSize: 11,
    lineHeight: '16px',
    opacity: 0.65,
    padding: '0 4px',
  },
  btn: {
    border: '1px solid var(--dsw-alias-border-l1)',
    background: 'transparent',
    color: 'inherit',
    borderRadius: 6,
    padding: '4px 10px',
    fontSize: 12,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  btnPrimary: {
    border: '1px solid var(--dsw-alias-appearance-selected-border)',
    background: 'var(--dsw-alias-appearance-selected-fill)',
    color: 'inherit',
    borderRadius: 6,
    padding: '4px 10px',
    fontSize: 12,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  empty: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    opacity: 0.6,
    fontSize: 13,
    pointerEvents: 'none',
  },
  banner: {
    padding: '6px 12px',
    fontSize: 12,
    borderBottom: '1px solid var(--dsw-alias-border-l1)',
    background: 'var(--dsw-alias-bg-l2)',
  },
  modalMask: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'var(--dsw-alias-bg-mask-1, rgba(0,0,0,.4))',
    zIndex: 20,
  },
  modal: {
    width: 380,
    maxWidth: 'calc(100% - 32px)',
    background: 'var(--dsw-alias-bg-overlay)',
    border: '1px solid var(--dsw-alias-border-l1)',
    borderRadius: 10,
    padding: 16,
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    boxShadow: '0 12px 40px rgba(0,0,0,.35)',
  },
  field: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 },
  input: {
    padding: '6px 8px',
    borderRadius: 6,
    fontSize: 13,
    fontFamily: 'inherit',
    border: '1px solid var(--dsw-alias-border-l1)',
    background: 'var(--dsw-alias-bg-l1)',
    color: 'inherit',
    outline: 'none',
  },
  modalActions: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 },
  error: { color: '#e5534b', fontSize: 12 },
}

/** 快捷键按钮的统一外观。 */
export function keyBtnStyle() {
  return {
    flex: '0 0 auto',
    minWidth: 38,
    height: 30,
    padding: '0 6px',
    border: 'none',
    borderRadius: 7,
    background: 'var(--dsw-alias-bg-l2, rgba(127,127,127,.12))',
    color: 'inherit',
    fontFamily: 'inherit',
    fontSize: 14,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    WebkitTapHighlightColor: 'transparent',
    WebkitTouchCallout: 'none',
    touchAction: 'none',
  }
}

/** xterm 挂载容器的尺寸约束。 */
export const appCss = `
.dsh-ssh-xterm { height: 100%; width: 100%; min-height: 0; min-width: 0; }
.dsh-ssh-xterm .xterm { height: 100%; }
.dsh-ssh-xterm .xterm-viewport {
  background: transparent !important;
  touch-action: pan-y;
  -webkit-overflow-scrolling: touch;
}
/* xterm 用自绘滚动条，默认 14px。这里对齐 DSH 的 5px 圆角滑块。 */
.dsh-ssh-xterm .xterm-scrollable-element > .scrollbar.vertical {
  width: 5px !important;
  right: 1px !important;
}
.dsh-ssh-xterm .xterm-scrollable-element > .scrollbar.vertical > .slider {
  width: 5px !important;
  border-radius: 999px !important;
  background: var(--dsw-alias-scrollbar-bg-l1, var(--dsw-alias-border-l1)) !important;
  background-clip: content-box !important;
}
.dsh-ssh-xterm .xterm-scrollable-element > .scrollbar.horizontal {
  height: 5px !important;
  bottom: 1px !important;
}
.dsh-ssh-xterm .xterm-scrollable-element > .scrollbar.horizontal > .slider {
  height: 5px !important;
  border-radius: 999px !important;
  background: var(--dsw-alias-scrollbar-bg-l1, var(--dsw-alias-border-l1)) !important;
  background-clip: content-box !important;
}
.dsh-ssh-xterm .xterm-scrollable-element > .scrollbar > .slider:hover,
.dsh-ssh-xterm .xterm-scrollable-element > .scrollbar > .slider.active {
  background: var(--dsw-alias-scrollbar-hover-l1, var(--dsw-alias-border-l2)) !important;
  background-clip: content-box !important;
}
`
