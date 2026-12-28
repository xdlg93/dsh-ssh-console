import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveKeyName } from '../src/client/key-name.js'

test('new hosts use the default key name', () => {
  assert.equal(resolveKeyName(null), 'id_ed25519')
  assert.equal(resolveKeyName({}), 'id_ed25519')
})

test('saved hosts keep their stored key name', () => {
  assert.equal(resolveKeyName({ keyName: 'id_ed25519_prod' }), 'id_ed25519_prod')
  assert.equal(resolveKeyName({ keyName: 'id_ed25519' }), 'id_ed25519')
})

test('legacy default key names recover the suffix from the key comment', () => {
  assert.equal(resolveKeyName({ keyName: 'id_ed25519', keyMeta: { comment: 'vultr' } }), 'id_ed25519_vultr')
  assert.equal(resolveKeyName({ keyMeta: { comment: 'prod' } }), 'id_ed25519_prod')
  assert.equal(resolveKeyName({ keyName: 'id_ed25519', keyMeta: { comment: 'user@host' } }), 'id_ed25519')
  assert.equal(resolveKeyName({ keyMeta: { comment: 'dsh-ssh-console' } }), 'id_ed25519')
})
