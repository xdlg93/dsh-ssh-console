/**
 * 每个 DSH 会话右侧的 SSH 标签页。
 *
 * 左侧插件面板保留完整的主机管理；这里只放一台当前主机，
 * 和 DSH 自带的 terminal 标签并存。
 */
import { h, useState, useEffect, useCallback, useRef } from './runtime.js'
import { TerminalTab, KeyBar, HostDialog, AppearanceButton, usePanelHeight, useMediaQuery } from './ui.js'
import { styles } from './styles.js'
import { api } from './session-store.js'
import { IconPlus, NavButton } from './icons.js'

/** 会话标题栏里打开右侧 SSH 标签的小按钮。 */
export function SshHeaderAction({ open, t }) {
  return h('button', {
    type: 'button',
    title: t('title'),
    'aria-label': t('title'),
    onClick: open,
    style: {
      border: 'none',
      background: 'transparent',
      color: 'inherit',
      cursor: 'pointer',
      padding: 4,
      borderRadius: 6,
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      flex: '0 0 auto',
    },
  }, h(NavButton, { size: 16 }))
}

/** 右侧 SSH 标签的正文：主机选择、快捷键条、终端。 */
export function SshSidebarBody({ sessionId, store, t }) {
  const scopeId = `session:${sessionId}`
  const pageRef = useRef(null)
  const { height: panelHeight, keyboardOpen } = usePanelHeight(pageRef)
  const coarse = useMediaQuery('(pointer: coarse)')
  const narrow = useMediaQuery('(max-width: 768px)')
  const isTouch = coarse || narrow || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)

  const [hosts, setHosts] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [editing, setEditing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const loadHosts = useCallback(async preferredId => {
    try {
      const result = await api('/hosts')
      const list = result.hosts ?? []
      setHosts(list)
      setError('')
      setSelectedId(previous => {
        const next = preferredId ?? previous
        return next && list.some(host => host.id === next) ? next : (list[0]?.id ?? null)
      })
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { loadHosts() }, [loadHosts])

  const selectedHost = hosts.find(host => host.id === selectedId) ?? null

  const saveHost = async form => {
    const result = await api('/hosts', { method: 'POST', body: JSON.stringify(form) })
    setEditing(false)
    await loadHosts(result.host?.id)
  }

  return h('div', {
    ref: pageRef,
    style: {
      ...styles.page,
      flexDirection: 'column',
      ...(panelHeight ? { height: `${panelHeight}px` } : {}),
    },
  },
    h('div', {
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 10px',
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
        flex: '0 0 auto',
      },
    },
      h('select', {
        value: selectedId ?? '',
        disabled: hosts.length === 0,
        onChange: e => setSelectedId(e.target.value),
        'aria-label': t('hostSelect'),
        style: { ...styles.input, flex: 1, minWidth: 0, height: 32, padding: '4px 8px' },
      },
        hosts.length === 0
          ? h('option', { value: '' }, t('empty'))
          : hosts.map(host => h('option', { key: host.id, value: host.id },
              `${host.name} (${host.username}@${host.host})`))),
      h(AppearanceButton, { t }),
      h('button', {
        type: 'button',
        style: styles.headBtn,
        title: t('add'),
        'aria-label': t('add'),
        onClick: () => setEditing(true),
      }, IconPlus(16))),
    selectedHost && isTouch
      ? h(KeyBar, {
          t,
          onKey: seq => store.key(scopeId, selectedHost.id, seq),
          onPaste: text => store.paste(scopeId, selectedHost.id, text),
        })
      : null,
    h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
      },
    },
      selectedHost
        ? h(TerminalTab, {
            key: selectedHost.id,
            scopeId,
            host: selectedHost,
            t,
            store,
            active: true,
            keyboardOpen,
            onStatus: () => {},
          })
        : h('div', { style: { padding: 16, fontSize: 13, opacity: 0.65 } },
            loading ? '…' : (hosts.length === 0 ? t('empty') : t('pickHost')),
            hosts.length === 0
              ? h('div', { style: { marginTop: 8 } },
                  h('button', { style: styles.btnPrimary, onClick: () => setEditing(true) }, t('add')))
              : null)),
    error ? h('div', { style: styles.banner }, error) : null,
    editing
      ? h(HostDialog, {
          t,
          initial: null,
          onCancel: () => setEditing(false),
          onSubmit: saveHost,
        })
      : null)
}
