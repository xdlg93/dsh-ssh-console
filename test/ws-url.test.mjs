import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveWsUrl } from '../src/client/ws-url.js'

test('browser origin resolves to ws or wss on the same host', () => {
  delete globalThis.__DSH_TRANSPORT__
  assert.equal(resolveWsUrl({ origin: 'https://example.test' }), 'wss://example.test/api/dsh-ssh/ws')
  assert.equal(resolveWsUrl({ origin: 'http://localhost:3080' }), 'ws://localhost:3080/api/dsh-ssh/ws')
})

test('desktop transport base overrides the dsh-app page origin', () => {
  const previous = globalThis.__DSH_TRANSPORT__
  globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'http://127.0.0.1:43210' }
  try {
    assert.equal(resolveWsUrl({ origin: 'dsh-app://app' }), 'ws://127.0.0.1:43210/api/dsh-ssh/ws')
    assert.equal(
      resolveWsUrl({ origin: 'dsh-app://app', transportBase: 'https://host.example.test' }),
      'wss://host.example.test/api/dsh-ssh/ws',
    )
  } finally {
    if (previous === undefined) delete globalThis.__DSH_TRANSPORT__
    else globalThis.__DSH_TRANSPORT__ = previous
  }
})

test('unsupported page origins produce a clear error', () => {
  delete globalThis.__DSH_TRANSPORT__
  assert.throws(() => resolveWsUrl({ origin: 'dsh-app://app' }), /不支持的终端服务器地址/)
})
