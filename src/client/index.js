/**
 * Client 入口。
 *
 * 负责把 xterm CSS、DSH slot、locale 和会话管理器接起来。
 * 终端生命周期在 SessionStore；组件卸载只 detach，不结束 Host 会话。
 */
import { SessionStore } from './session-store.js'
import { ConsolePanel } from './ui.js'
import { NavButton } from './icons.js'
import { zh, en } from './locale.js'
import { xtermCss } from './terminal.js'
import { appCss } from './styles.js'

export const inject = ['slots', 'locale']

export function apply(ctx) {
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

  // xterm 只需要换 theme，不需要重建 DOM。
  ctx.effect(() => {
    const observer = new MutationObserver(() => store.repaintAll())
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
    return () => observer.disconnect()
  }, 'ssh-console: theme change')

  // xterm 自带 CSS 作为文本打包，挂载时注入一次。
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = `${xtermCss}\n${appCss}`
    document.head.appendChild(style)
    return () => style.remove()
  }, 'ssh-console: xterm styles')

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
}
