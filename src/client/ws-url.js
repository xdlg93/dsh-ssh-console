export const API = '/api/dsh-ssh'

/**
 * Build the terminal WebSocket URL for the current carrier.
 *
 * A browser page uses its own origin. DSH Desktop serves the page from
 * `dsh-app://app/` and exposes the owned Host origin in
 * `__DSH_TRANSPORT__.streamBaseUrl`; the Host's WebSocket handler lives there.
 */
export function resolveWsUrl({ origin, transportBase } = {}) {
  const locationOrigin = origin ?? globalThis.location?.origin
  const base = (typeof transportBase === 'string' && transportBase)
    || globalThis.__DSH_TRANSPORT__?.streamBaseUrl
    || locationOrigin
  if (!base) throw new Error('无法确定终端服务器地址')
  const url = new URL(`${API}/ws`, base)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`不支持的终端服务器地址：${base}`)
  }
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}
