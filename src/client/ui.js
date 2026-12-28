/**
 * SSH 面板的 React 组件。
 *
 * 终端视图由 SessionStore 持有，组件只负责把 xterm 的 DOM 接上、
 * 渲染主机列表和标签、处理指纹确认。
 */
import { h, useState, useEffect, useRef, useCallback } from './runtime.js'
import { styles, keyBtnStyle } from './styles.js'
import { IconPlus, IconEdit, IconTrash, IconCollapse, IconExpand, IconPalette } from './icons.js'
import { THEMES, getAppearance, setAppearance, subscribeAppearance } from './appearance.js'
import { api } from './session-store.js'
import { resolveKeyName } from './key-name.js'

/** iOS 输入辅助条大约 44px，网页读不到真实高度。 */
const ASSISTANT_BAR_ESTIMATE = 44

/** 折叠态显示的首字。 */
function hostInitial(host) {
  const source = (host.name || host.username || '?').trim()
  const first = [...source][0] ?? '?'
  return /^[\p{L}\p{N}]/u.test(first) ? first.toUpperCase() : first
}

/** 订阅媒体查询，横竖屏和 iPad 分屏都会触发。 */
export function useMediaQuery(query) {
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
export function usePanelHeight(ref) {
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

export function HostDialog({ t, initial, onCancel, onSubmit }) {
  const [form, setForm] = useState(() => ({
    name: initial?.name ?? '',
    host: initial?.host ?? '',
    port: initial?.port ?? 22,
    username: initial?.username ?? '',
    authType: initial?.authType === 'key' ? 'key' : 'password',
    keyName: resolveKeyName(initial),
    privateKey: '',
    keyMeta: initial?.keyMeta ?? null,
  }))
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const firstRef = useRef(null)

  useEffect(() => { firstRef.current?.focus() }, [])

  const copy = async (kind, text) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(kind)
      setTimeout(() => setCopied(''), 1500)
    } catch {
      setError(t('copyFailed'))
    }
  }

  const submit = async () => {
    setError('')
    try {
      const payload = {
        name: form.name,
        host: form.host,
        port: Number(form.port) || 22,
        username: form.username,
        authType: form.authType,
      }
      if (form.authType === 'key') {
        const keyName = form.keyName.trim()
        if (!/^[A-Za-z0-9._-]+$/.test(keyName)) throw new Error(t('keyNameInvalid'))
        payload.keyName = keyName
        const privateKey = form.privateKey.trim()
        if (privateKey) payload.privateKey = privateKey
        else if (!form.keyMeta) throw new Error(t('privateKeyRequired'))
      }
      await onSubmit(payload)
    } catch (err) {
      setError(err.message)
    }
  }

  const keyName = /^[A-Za-z0-9._-]+$/.test(form.keyName) ? form.keyName : 'id_ed25519'
  const keyPath = `~/.ssh/${keyName}`
  const keyComment = keyName.replace(/^id_(?:ed25519|rsa|ecdsa)_?/, '') || 'dsh-ssh-console'
  const localTarget = ['127.0.0.1', 'localhost', '::1'].includes(form.host)
  const target = form.host
    ? `${form.username || 'user'}@${form.host}`
    : 'user@host'
  const targetArg = form.host ? `'${target.replace(/'/g, "'\\''")}'` : 'user@host'
  const port = Number(form.port) || 22
  const authorizeCommand = localTarget
    ? `mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat ${keyPath}.pub >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`
    : `ssh-copy-id${port === 22 ? '' : ` -p ${port}`} -i ${keyPath}.pub ${targetArg}`

  const commandStep = (id, title, command, hint) => h('div', {
    key: id,
    style: { display: 'flex', flexDirection: 'column', gap: 5 },
  },
    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
        h('span', { style: { fontSize: 12, fontWeight: 600 } }, title),
        h('span', {
          style: {
            fontSize: 10,
            opacity: 0.6,
            border: '1px solid var(--dsw-alias-border-l1)',
            borderRadius: 4,
            padding: '0 4px',
            lineHeight: '16px',
          },
        }, 'bash')),
      h('button', {
        style: styles.btn,
        type: 'button',
        onClick: () => copy(id, command),
      }, copied === id ? t('copied') : t('copy'))),
    h('code', {
      style: {
        display: 'block',
        boxSizing: 'border-box',
        fontSize: 11,
        lineHeight: 1.55,
        padding: '8px 10px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-l1)',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-all',
      },
    }, command),
    hint ? h('div', { style: { fontSize: 11, opacity: 0.65, lineHeight: 1.5 } }, hint) : null)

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
    h('div', { style: { ...styles.modal, maxHeight: 'calc(100vh - 32px)', overflowY: 'auto' } },
      h('div', { style: { fontSize: 14, fontWeight: 600 } }, initial ? t('edit') : t('add')),
      field(t('name'), 'name', { ref: firstRef, placeholder: t('namePlaceholder') }),
      field(t('host'), 'host', { placeholder: t('hostPlaceholder') }),
      field(t('port'), 'port'),
      field(t('username'), 'username'),
      h('label', { style: styles.field },
        h('span', null, t('authType')),
        h('select', {
          style: styles.input,
          value: form.authType,
          onChange: e => setForm(f => ({ ...f, authType: e.target.value })),
        },
          h('option', { value: 'password' }, t('authPassword')),
          h('option', { value: 'key' }, t('authKey')))),
      form.authType === 'key'
        ? h('label', { style: styles.field },
            h('span', null, t('keyName')),
            h('input', {
              style: styles.input,
              value: form.keyName,
              autoCapitalize: 'off',
              autoCorrect: 'off',
              spellCheck: false,
              placeholder: 'id_ed25519',
              onChange: e => setForm(f => ({ ...f, keyName: e.target.value })),
            }),
            h('div', { style: { fontSize: 11, opacity: 0.65, lineHeight: 1.5 } }, t('keyNameHint')))
        : null,
      form.authType === 'key'
        ? h('div', { style: { ...styles.field, gap: 8 } },
            h('div', { style: { fontSize: 12, fontWeight: 600 } }, t('keySetupTitle')),
            h('div', { style: { fontSize: 11, opacity: 0.65, lineHeight: 1.5 } }, t('keySetupHint')),
            commandStep('keygen', t('keyStepGenerate'), `mkdir -p ~/.ssh && chmod 700 ~/.ssh && { [ -f ${keyPath} ] || ssh-keygen -t ed25519 -f ${keyPath} -C "${keyComment}"; }`, t('keyStepGenerateHint')),
            commandStep('keynew', t('keyStepNew'), `ssh-keygen -t ed25519 -f ${keyPath} -C "${keyComment}"`, t('keyStepNewHint')),
            commandStep('keycat', t('keyStepShow'), `cat ${keyPath}`, t('keyStepShowHint')),
            commandStep('keyauth', t('keyStepAuthorize'), authorizeCommand, localTarget ? t('keyLocalAuthorizeHint') : t('keyRemoteAuthorizeHint')))
        : null,
      form.authType === 'key'
        ? h('label', { style: styles.field },
            h('span', null, t('privateKey')),
            h('textarea', {
              value: form.privateKey,
              'aria-label': t('privateKey'),
              autoCapitalize: 'off',
              autoCorrect: 'off',
              spellCheck: false,
              placeholder: t('privateKeyPlaceholder'),
              onChange: e => setForm(f => ({ ...f, privateKey: e.target.value })),
              style: {
                ...styles.input,
                height: 90,
                resize: 'vertical',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                fontSize: 11,
              },
            }),
            h('div', { style: { fontSize: 11, opacity: 0.65, lineHeight: 1.5 } }, t('privateKeyHint')),
            form.keyMeta
              ? h('div', {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11,
                    color: 'var(--dsw-alias-state-success-primary, #1a7f37)',
                  },
                }, '✓', t('privateKeySaved'))
              : null)
        : null,
      form.authType === 'key' && form.keyMeta
        ? h('div', { style: { ...styles.field, gap: 6 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('span', { style: { fontSize: 12 } }, t('publicKey')),
              h('button', {
                style: styles.btn,
                type: 'button',
                onClick: () => copy('public', form.keyMeta.publicKey),
              }, copied === 'public' ? t('copied') : t('copy'))),
            h('code', {
              style: {
                fontSize: 11,
                wordBreak: 'break-all',
                padding: 8,
                borderRadius: 6,
                background: 'var(--dsw-alias-bg-l1)',
                lineHeight: 1.5,
              },
            }, form.keyMeta.publicKey),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 } },
              h('span', { style: { fontSize: 12 } }, t('fingerprint')),
              h('button', {
                style: styles.btn,
                type: 'button',
                onClick: () => copy('fingerprint', form.keyMeta.fingerprint),
              }, copied === 'fingerprint' ? t('copied') : t('copy'))),
            h('code', { style: { fontSize: 11, wordBreak: 'break-all' } }, form.keyMeta.fingerprint))
        : null,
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
      // 只阻止焦点转移，动作在 pointerup 里发；这样横向拖动可以滚动。
      e.preventDefault()
    },
    onPointerUp: e => {
      if (e.button !== 0) return
      e.preventDefault()
      onPress()
    },
    onMouseDown: e => e.preventDefault(),
    onKeyDown: e => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      onPress()
    },
    onContextMenu: e => e.preventDefault(),
  }, label)
}

function PasteSheet({ t, onCancel, onSend }) {
  const [text, setText] = useState('')
  const ref = useRef(null)
  useEffect(() => { ref.current?.focus() }, [])

  const send = () => {
    if (!text) return
    onSend(text)
    onCancel()
  }

  return h('div', {
    style: {
      position: 'fixed',
      inset: 0,
      zIndex: 1000,
      background: 'rgba(0,0,0,.45)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 16,
    },
  },
    h('div', {
      style: {
        width: 'min(440px, 100%)',
        background: 'var(--dsw-alias-bg-overlay)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 10,
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        boxShadow: '0 12px 40px rgba(0,0,0,.35)',
      },
    },
      h('div', { style: { fontSize: 14, fontWeight: 600 } }, t('pasteTitle')),
      h('textarea', {
        ref,
        value: text,
        autoFocus: true,
        autoCapitalize: 'off',
        autoCorrect: 'off',
        spellCheck: false,
        placeholder: t('pastePlaceholder'),
        onChange: e => setText(e.target.value),
        onPaste: e => {
          const value = e.clipboardData?.getData('text') ?? ''
          if (value) {
            e.preventDefault()
            setText(prev => prev + value)
          }
        },
        style: {
          height: 96,
          resize: 'vertical',
          padding: 8,
          borderRadius: 6,
          border: '1px solid var(--dsw-alias-border-l1)',
          background: 'var(--dsw-alias-bg-l1)',
          color: 'inherit',
          fontFamily: 'inherit',
          fontSize: 13,
        },
      }),
      h('div', { style: { fontSize: 11, opacity: 0.65 } }, t('pasteHint')),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
        h('button', { style: styles.btn, onClick: onCancel }, t('cancel')),
        h('button', {
          style: {
            ...styles.btnPrimary,
            ...(!text ? { opacity: 0.5, cursor: 'not-allowed' } : {}),
          },
          disabled: !text,
          onClick: send,
        }, t('pasteSend')))))
}

/**
 * 快捷键条放在终端上方，不再和 iOS 输入辅助栏抢底部空间。
 * 触摸事件在根节点统一 preventDefault，避免 iOS 把焦点从 xterm 的
 * textarea 移走；按钮只负责发序列，不再补 focus。
 */
export function KeyBar({ t, onKey, onPaste }) {
  const [hint, setHint] = useState('')
  const [sheetOpen, setSheetOpen] = useState(false)
  const timer = useRef(0)
  const rootRef = useRef(null)
  const rowRef = useRef(null)
  const dragRef = useRef(null)
  const showHint = useCallback(text => {
    setHint(text)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setHint(''), 3000)
  }, [])

  useEffect(() => () => clearTimeout(timer.current), [])

  useEffect(() => {
    const el = rootRef.current
    if (!el) return undefined
    const stop = e => e.preventDefault()
    el.addEventListener('touchstart', stop, { passive: false })
    el.addEventListener('touchend', stop, { passive: false })
    return () => {
      el.removeEventListener('touchstart', stop)
      el.removeEventListener('touchend', stop)
    }
  }, [])

  // 快捷键条可能比屏幕宽。原生滚动会被根节点的 touchstart preventDefault
  // 拦住，所以这里用 pointer 拖动手动改 scrollLeft；拖动超过 6px 就不触发按键。
  const onRowPointerDown = e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const row = rowRef.current
    if (!row) return
    dragRef.current = { id: e.pointerId, x: e.clientX, left: row.scrollLeft, moved: false }
  }
  const onRowPointerMove = e => {
    const drag = dragRef.current
    const row = rowRef.current
    if (!drag || !row || drag.id !== e.pointerId) return
    const dx = e.clientX - drag.x
    if (!drag.moved && Math.abs(dx) > 6) drag.moved = true
    if (!drag.moved) return
    row.scrollLeft = drag.left - dx
    e.preventDefault()
  }
  const onRowPointerEnd = () => { dragRef.current = null }

  const fire = fn => {
    if (dragRef.current?.moved) return
    fn()
  }

  const paste = () => {
    const read = navigator.clipboard?.readText?.()
    if (!read) {
      setSheetOpen(true)
      return
    }
    read.then(text => {
      if (text) {
        onPaste(text)
      } else {
        setSheetOpen(true)
      }
    }).catch(() => setSheetOpen(true))
  }

  const bar = h('div', { key: 'bar', ref: rootRef, style: styles.keyBar },
    h('div', {
      ref: rowRef,
      style: styles.keyBarRow,
      onPointerDown: onRowPointerDown,
      onPointerMove: onRowPointerMove,
      onPointerUp: onRowPointerEnd,
      onPointerCancel: onRowPointerEnd,
    },
      KEYBAR_ITEMS.map(item => h(KeyButton, {
        key: item.label,
        label: item.label,
        title: item.title,
        onPress: item.paste ? () => fire(paste) : () => fire(() => onKey(item.seq)),
      }))),
    hint ? h('div', { style: styles.keyHint }, hint) : null)

  // 面板放在快捷键条外面，避免根节点的 touchstart preventDefault
  // 拦住 textarea 的长按和系统粘贴菜单。
  return sheetOpen
    ? [bar, h(PasteSheet, {
        key: 'sheet',
        t,
        onCancel: () => setSheetOpen(false),
        onSend: text => { onPaste(text); setSheetOpen(false) },
      })]
    : bar
}

export function TerminalTab({ scopeId, host, t, active, store, onStatus, keyboardOpen }) {
  const holderRef = useRef(null)
  const [scrolledUp, setScrolledUp] = useState(false)
  const [confirmChanged, setConfirmChanged] = useState(false)
  const [session, setSession] = useState(() => store.get(scopeId, host.id))
  const [, forceRender] = useState(0)

  const jumpToBottom = useCallback(() => {
    store.get(scopeId, host.id)?.term?.scrollToBottom()
    setScrolledUp(false)
  }, [store, scopeId, host.id])

  // xterm 没有 React 订阅；每 500ms 读一次滚动位置就够了。
  useEffect(() => {
    const id = setInterval(() => {
      const term = store.get(scopeId, host.id)?.term
      if (term) setScrolledUp(term.scrolledUp)
    }, 500)
    return () => clearInterval(id)
  }, [store, scopeId, host.id])

  useEffect(() => {
    const unsub = store.subscribe((changedScope, changedHost) => {
      if (changedScope !== null && (changedScope !== scopeId || changedHost !== host.id)) return
      setSession(store.get(scopeId, host.id))
      forceRender(n => n + 1)
    })
    return unsub
  }, [store, scopeId, host.id])

  useEffect(() => {
    const holder = holderRef.current
    if (!holder) return
    const s = store.ensure(scopeId, host, { onStatus })
    setSession(s)
    if (s.term) s.term.attach(holder)
    if (active) {
      requestAnimationFrame(() => s.term?.fit())
    }
    // 卸载时不关闭连接：会话在 Host 上，切走再回来只是重新 attach。
  }, [store, scopeId, host.id, active])

  // 点击切换键盘，滑动不改变键盘状态。
  // touchstart 记录按下时 textarea 是否聚焦；touchend 只有位移小于 8px 才切换。
  // 滑动交给 TerminalView 处理，这里不碰焦点。
  useEffect(() => {
    const holder = holderRef.current
    const term = store.get(scopeId, host.id)?.term
    if (!holder || !term) return undefined
    let start = null
    // 用 document capture：必须比 DSH dockkit pane 的焦点处理更早。
    // 否则 touchstart 时 pane 已经抢走焦点，textarea 的聚焦状态就丢了。
    const onStart = e => {
      if (!holder.contains(e.target) || e.touches.length !== 1) { start = null; return }
      const touch = e.touches[0]
      const button = Boolean(e.target.closest?.('button'))
      start = {
        x: touch.clientX,
        y: touch.clientY,
        focused: document.activeElement === term.textarea,
        button,
        target: e.target,
      }
      // 不让 pane 在 touchstart 默认动作里拿到焦点；xterm 的监听仍会收到事件。
      if (!button) e.preventDefault()
    }
    const onEnd = e => {
      const s = start
      start = null
      if (!s || s.button || !e.changedTouches.length) return
      if (!holder.contains(s.target)) return
      const touch = e.changedTouches[0]
      const dx = touch.clientX - s.x
      const dy = touch.clientY - s.y
      const moved = Math.hypot(dx, dy)
      e.preventDefault()
      e.stopPropagation()
      if (moved > 8) return
      if (s.focused) term.textarea?.blur()
      else term.focus()
    }
    document.addEventListener('touchstart', onStart, { capture: true, passive: false })
    document.addEventListener('touchend', onEnd, { capture: true, passive: false })
    return () => {
      document.removeEventListener('touchstart', onStart, { capture: true })
      document.removeEventListener('touchend', onEnd, { capture: true })
    }
  }, [store, scopeId, host.id, session?.term])

  // 键盘弹出或收起会改变面板高度，重新 fit 并回到底部。
  useEffect(() => {
    const term = store.get(scopeId, host.id)?.term
    if (!term) return undefined
    const id = requestAnimationFrame(() => {
      term.scheduleFit()
      term.scrollToBottom()
    })
    return () => cancelAnimationFrame(id)
  }, [store, scopeId, host.id, keyboardOpen])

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
      tabIndex: -1,
      // 阻止点击终端时冒泡到 DSH 的右侧 pane，避免 pane 抢焦点导致键盘闪。
      onClick: e => e.stopPropagation(),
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

export function AppearanceButton({ t }) {
  const [open, setOpen] = useState(false)
  return [
    h('button', {
      key: 'appearance',
      type: 'button',
      style: styles.headBtn,
      title: t('appearance'),
      'aria-label': t('appearance'),
      onClick: () => setOpen(true),
    }, IconPalette(16)),
    open ? h(AppearanceSheet, { key: 'appearance-sheet', t, onClose: () => setOpen(false) }) : null,
  ]
}

function AppearanceSheet({ t, onClose }) {
  const [theme, setTheme] = useState(() => getAppearance().theme)
  useEffect(() => subscribeAppearance(next => setTheme(next.theme)), [])
  const choose = id => {
    setAppearance({ theme: id })
    setTheme(id)
  }
  return h('div', {
    style: { ...styles.modalMask, position: 'fixed', zIndex: 1000 },
    onClick: onClose,
  },
    h('div', {
      style: { ...styles.modal, width: 360, maxWidth: 'calc(100vw - 32px)' },
      onClick: e => e.stopPropagation(),
    },
      h('div', { style: { fontSize: 14, fontWeight: 600 } }, t('appearanceTitle')),
      h('div', { style: { fontSize: 11, opacity: 0.7, lineHeight: 1.5 } }, t('appearanceHint')),
      h('div', { style: { display: 'grid', gap: 6 } },
        THEMES.map(item => {
          const selected = item.id === theme
          return h('button', {
            key: item.id,
            type: 'button',
            onClick: () => choose(item.id),
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 10px',
              borderRadius: 8,
              cursor: 'pointer',
              border: `1px solid ${selected ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'}`,
              background: selected ? 'var(--dsw-alias-appearance-selected-fill)' : 'transparent',
              color: 'inherit',
              fontFamily: 'inherit',
              fontSize: 12,
              textAlign: 'left',
            },
          },
            h('span', { style: { display: 'inline-flex', gap: 3 } },
              h('span', {
                style: {
                  width: 12, height: 12, borderRadius: 3,
                  background: item.preview.light,
                  border: '1px solid var(--dsw-alias-border-l1)',
                },
              }),
              h('span', {
                style: {
                  width: 12, height: 12, borderRadius: 3,
                  background: item.preview.dark,
                  border: '1px solid var(--dsw-alias-border-l1)',
                },
              })),
            h('span', { style: { flex: 1 } }, t(item.labelKey)),
            selected ? h('span', { style: { fontSize: 11, opacity: 0.7 } }, '✓') : null)
        })),
      h('div', { style: styles.modalActions },
        h('button', { style: styles.btn, onClick: onClose }, t('close')))))
}

export function ConsolePanel({ t, store }) {
  const pageRef = useRef(null)
  const { height: panelHeight, keyboardOpen } = usePanelHeight(pageRef)
  const coarse = useMediaQuery('(pointer: coarse)')
  const narrow = useMediaQuery('(max-width: 768px)')
  const isTouch = coarse || narrow || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)

  const [hosts, setHosts] = useState([])
  const rootScope = 'root'
  const [tabs, setTabs] = useState(() => {
    const scope = store.scopeState(rootScope)
    return scope.openTabs.map(tab => {
      const alive = store.get(rootScope, tab.hostId)
      return { ...tab, status: alive && !alive.closed ? alive.status : 'closed' }
    })
  })
  const [activeTab, setActiveTab] = useState(() => store.scopeState(rootScope).activeTab)
  useEffect(() => { store.setTabs(rootScope, tabs, activeTab) }, [store, tabs, activeTab])

  const [editing, setEditing] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [collapsed, setCollapsed] = useState(narrow)
  const [userToggled, setUserToggled] = useState(false)
  const overlaySidebar = narrow && !collapsed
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
      const alive = store.get(rootScope, host.id)
      return [...prev, {
        hostId: host.id,
        title: `${host.username}@${host.host}`,
        status: alive && !alive.closed ? alive.status : 'connecting',
      }]
    })
    setActiveTab(host.id)
    // 移动端主机列表是覆盖层，选完主机就收起，避免终端宽度反复变化。
    if (narrow) {
      setUserToggled(true)
      setCollapsed(true)
    }
  }, [store, narrow])

  const closeTab = useCallback(hostId => {
    store.close(rootScope, hostId)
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
      position: 'relative',
      ...(panelHeight ? { height: `${panelHeight}px` } : {}),
    },
  },
    h('div', {
      style: {
        ...styles.sidebar,
        ...(collapsed ? styles.sidebarCollapsed : {}),
        ...(overlaySidebar
          ? {
              position: 'absolute',
              left: 0,
              top: 0,
              bottom: 0,
              zIndex: 10,
              boxShadow: '2px 0 12px rgba(0, 0, 0, 0.18)',
            }
          : {}),
      },
    },
      h('div', { style: { ...styles.sidebarHead, ...(collapsed ? styles.sidebarHeadCollapsed : {}) } },
        collapsed
          ? null
          : h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t('title')),
        h('div', { style: { display: 'flex', gap: 4, flex: '0 0 auto' } },
          collapsed ? null : h(AppearanceButton, { t }),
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
    overlaySidebar ? h('div', { key: 'overlay-spacer', style: { flex: '0 0 44px', width: 44 } }) : null,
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
            t,
            onKey: seq => { if (activeTab) store.key(rootScope, activeTab, seq) },
            onPaste: text => { if (activeTab) store.paste(rootScope, activeTab, text) },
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
                scopeId: rootScope,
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
