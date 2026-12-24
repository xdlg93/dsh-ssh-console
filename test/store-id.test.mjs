import test from 'node:test'
import assert from 'node:assert/strict'
import { newId, normalizeHost } from '../src/store.js'

test('new host ids use the DSH 0.4-safe hyphen form', () => {
  const id = newId('h')
  assert.match(id, /^h-[a-z0-9]+$/)
})

test('normalizeHost accepts only the hyphen id form from callers', () => {
  const base = { name: 'x', host: 'example.test', port: 22, username: 'xdl' }
  const accepted = normalizeHost({ ...base, id: 'h-abc123' })
  assert.equal(accepted.id, 'h-abc123')
  const replaced = normalizeHost({ ...base, id: 'h_abc123' })
  assert.match(replaced.id, /^h-[a-z0-9]+$/)
})
