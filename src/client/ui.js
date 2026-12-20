/**
 * SSH 面板的 React 组件。
 *
 * 终端视图由 SessionStore 持有，组件只负责把 xterm 的 DOM 接上、
 * 渲染主机列表和标签、处理指纹确认。
 */
import { h, useState, useEffect, useRef, useCallback } from './runtime.js'
import { styles, keyBtnStyle } from './styles.js'
import { IconPlus, IconEdit, IconTrash, IconCollapse, IconExpand } from './icons.js'
import { api } from './session-store.js'

/** iOS 输入辅助条大约 44px，网页读不到真实高度。 */
const ASSISTANT_BAR_ESTIMATE = 44

/** 折叠态显示的首字。 */
function hostInitial(host) {
  const source = (host.name || host.username || '?').trim()
  const first = [...source][0] ?? '?'
  return /^[\p{L}\p{N}]/u.test(first) ? first.toUpperCase() : first
}

/** 订阅媒体查询，横竖屏和 iPad 分屏都会触发。 */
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

/**
 * 用 DSH slot 的实际高度和 visualViewport 的重叠量算面板高度。
 *
 * 不直接用 viewportHeight 覆盖整页：那样面板会溢出 DSH 的 slot，
 * 或者比 slot 矮一截。这里只把 slot 被键盘遮住的部分减掉。
 */
function usePanelHeight(ref) {
  const [state, setState] = useState({ height: null, keyboardOpen: false })

  useEffect(() => {
    const el = ref.current
    const slot = el?.parentElement ?? el
    if (!slot) return undefined

    let raf = 0
    const measure = () => {
      const rect = slot.getBoundingClientRect()
      const vv = window.visualViewport
      const visibleBottom = (vv?.offsetTop ?? 0) + (vv?.height ?? window.innerHeight)
      const hasBox = rect.height > 40
      const rawHeight = hasBox ? rect.height : window.innerHeight
      const rawBottom = hasBox ? rect.bottom : window.innerHeight
      const overlap = Math.max(0, rawBottom - visibleBottom)
      const height = Math.max(120, Math.round(rawHeight - overlap))
      const keyboardOpen = overlap > 80
      setState(prev => (
        prev.height === height && prev.keyboardOpen === keyboardOpen
          ? prev
          : { height, keyboardOpen }
      ))
    }

    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        measure()
      })
    }

    const observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver(schedule)
      : null
    observer?.observe(slot)
    const vv = window.visualViewport
    vv?.addEventListener('resize', schedule)
    vv?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') schedule()
    }, 500)
    schedule()

    return () => {
      if (raf) cancelAnimationFrame(raf)
      observer?.disconnect()
      vv?.removeEventListener('resize', schedule)
      vv?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      clearInterval(timer)
    }
  }, [ref])

  return state
}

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

const KEYBAR_ITEMS = [
  { label: 'Tab', seq: '\t', title: '补全' },
  { label: '↑', seq: '\x1b[A', title: '上一条' },
  { label: '↓', seq: '\x1b[B', title: '下一条' },
  { label: '←', seq: '\x1b[D', title: '左移' },
  { label: '→', seq: '\x1b[C', title: '右移' },
  { label: '^V', paste: true, title: '粘贴' },
  { label: '^C', seq: '\x03', title: '中断当前程序' },
  { label: '^L', seq: '\x0c', title: '清屏' },
  { label: 'Esc', seq: '\x1b', title: '退出 / 取消' },
]

function KeyButton({ label, title, onPress }) {
  return h('div', {
    role: 'button',
    tabIndex: 0,
    'aria-label': title,
    title,
    style: keyBtnStyle(),
    onPointerDown: e => {
      if (e.button !== 0) return
      e.preventDefault()
      onPress()
    },
    onKeyDown: e => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      onPress()
    },
    onContextMenu: e => e.preventDefault(),
  }, label)
}

/**
 * 快捷键条放在终端上方，不再和 iOS 输入辅助栏抢底部空间。
 * ^V 必须在 pointerdown 的同步栈里发起 readText。
 */
function KeyBar({ onKey, onPaste }) {
  const [hint, setHint] = useState('')
  const timer = useRef(0)
  const showHint = useCallback(text => {
    setHint(text)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setHint(''), 3000)
  }, [])

  useEffect(() => () => clearTimeout(timer.current), [])

  const paste = () => {
    const read = navigator.clipboard?.readText?.()
    if (!read) {
      showHint('长按终端选择粘贴，或用键盘粘贴')
      return
    }
    read.then(text => {
      if (text) {
        onPaste(text)
      } else {
        showHint('长按终端选择粘贴，或用键盘粘贴')
      }
    }).catch(() => showHint('长按终端选择粘贴，或用键盘粘贴'))
  }

  return h('div', { style: styles.keyBar },
    h('div', { style: styles.keyBarRow },
      KEYBAR_ITEMS.map(item => h(KeyButton, {
        key: item.label,
        label: item.label,
        title: item.title,
        onPress: item.paste ? paste : () => onKey(item.seq),
      }))),
    hint ? h('div', { style: styles.keyHint }, hint) : null)
}

function TerminalTab({ host, t, active, store, onStatus, keyboardOpen }) {
  const holderRef = useRef(null)
  const [scrolledUp, setScrolledUp] = useState(false)
  const [confirmChanged, setConfirmChanged] = useState(false)
  const [session, setSession] = useState(() => store.get(host.id))
  const [, forceRender] = useState(0)

  const jumpToBottom = useCallback(() => {
    store.get(host.id)?.term?.scrollToBottom()
    setScrolledUp(false)
  }, [store, host.id])

  // xterm 没有 React 订阅；每 500ms 读一次滚动位置就够了。
  useEffect(() => {
    const id = setInterval(() => {
      const term = store.get(host.id)?.term
      if (term) setScrolledUp(term.scrolledUp)
    }, 500)
    return () => clearInterval(id)
  }, [store, host.id])

  useEffect(() => {
    const unsub = store.subscribe(hostId => {
      if (hostId !== null && hostId !== host.id) return
      setSession(store.get(host.id))
      forceRender(n => n + 1)
    })
    return unsub
  }, [store, host.id])

  useEffect(() => {
    const holder = holderRef.current
    if (!holder) return
    const s = store.ensure(host, { onStatus })
    setSession(s)
    if (s.term) s.term.attach(holder)
    if (active) {
      requestAnimationFrame(() => {
        s.term?.fit()
        s.term?.focus()
      })
    }
    // 卸载时不关闭连接：会话在 Host 上，切走再回来只是重新 attach。
  }, [store, host.id, active])

  // 键盘弹出或收起会改变面板高度，重新 fit 并回到底部。
  useEffect(() => {
    const term = store.get(host.id)?.term
    if (!term) return undefined
    const id = requestAnimationFrame(() => {
      term.scheduleFit()
      term.scrollToBottom()
    })
    return () => cancelAnimationFrame(id)
  }, [store, host.id, keyboardOpen])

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
      className: 'dsh-ssh-xterm',
      style: {
        flex: 1,
        minHeight: 0,
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        paddingBottom: keyboardOpen ? ASSISTANT_BAR_ESTIMATE : 0,
      },
    },
      scrolledUp
        ? h('button', {
            title: t('scrollToBottom'),
            onPointerDown: e => { e.preventDefault(); jumpToBottom() },
            style: styles.jumpBottom,
          }, '↓')
        : null),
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

export function ConsolePanel({ t, store }) {
  const pageRef = useRef(null)
  const { height: panelHeight, keyboardOpen } = usePanelHeight(pageRef)
  const coarse = useMediaQuery('(pointer: coarse)')
  const narrow = useMediaQuery('(max-width: 768px)')
  const isTouch = coarse || narrow || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)

  const [hosts, setHosts] = useState([])
  const [tabs, setTabs] = useState(() => store.openTabs.map(tab => {
    const alive = store.get(tab.hostId)
    return { ...tab, status: alive && !alive.closed ? alive.status : 'closed' }
  }))
  const [activeTab, setActiveTab] = useState(() => store.activeTab)
  useEffect(() => { store.setTabs(tabs, activeTab) }, [store, tabs, activeTab])

  const [editing, setEditing] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [collapsed, setCollapsed] = useState(narrow)
  const [userToggled, setUserToggled] = useState(false)
  useEffect(() => {
    if (!userToggled) setCollapsed(narrow)
  }, [narrow, userToggled])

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

  const statusColor = s =>
    s === 'connected' ? '#0dbc79' : s === 'error' ? '#e5534b' : s === 'closed' ? '#888' : '#e5e510'

  return h('div', {
    ref: pageRef,
    style: {
      ...styles.page,
      ...(panelHeight ? { height: `${panelHeight}px` } : {}),
    },
  },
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
      tabs.length > 0 && isTouch
        ? h(KeyBar, {
            onKey: seq => { if (activeTab) store.key(activeTab, seq) },
            onPaste: text => { if (activeTab) store.paste(activeTab, text) },
          })
        : null,
      h('div', { style: styles.termArea },
        tabs.length === 0
          ? h('div', { style: styles.empty },
              hosts.length === 0
                ? h('div', { style: { fontSize: 14 } }, t('empty'))
                : h('div', { style: { fontSize: 14 } }, t('pickHost')),
              h('div', null, hosts.length === 0 ? t('emptyHint') : t('pickHostHint')))
          : tabs.map(tab => {
              const tabHost = hosts.find(item => item.id === tab.hostId)
              if (!tabHost) return null
              return h('div', {
                key: tab.hostId,
                style: { position: 'absolute', inset: 0, display: activeTab === tab.hostId ? 'flex' : 'none' },
              }, h(TerminalTab, {
                host: tabHost,
                t,
                store,
                keyboardOpen,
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
