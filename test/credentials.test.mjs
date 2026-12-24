import test from 'node:test'
import assert from 'node:assert/strict'
import ssh2 from 'ssh2'
import {
  deletePrivateKey,
  keyRefFor,
  parsePrivateKey,
  readPrivateKey,
  savePrivateKey,
} from '../src/credentials.js'

const { utils } = ssh2

test('normalizes credential record names for DSH 0.4', () => {
  assert.equal(keyRefFor('h_ABC123'), 'dsh-ssh-console/h-abc123')
  assert.equal(keyRefFor('h-abc123'), 'dsh-ssh-console/h-abc123')
  assert.equal(keyRefFor('H-ABC_123'), 'dsh-ssh-console/h-abc-123')
})

function fakeCredentials() {
  const records = new Map()
  return {
    records,
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next === undefined) return records.get(key)
      records.set(key, next)
      return next
    },
    async readRecord(key) {
      return records.get(key)
    },
    async deleteRecord(key) {
      records.delete(key)
    },
  }
}

test('parses an OpenSSH ed25519 key and derives public metadata', () => {
  const keys = utils.generateKeyPairSync('ed25519', { comment: 'test@host' })
  const parsed = parsePrivateKey(keys.private)
  assert.equal(parsed.keyMeta.type, 'ssh-ed25519')
  assert.match(parsed.keyMeta.publicKey, /^ssh-ed25519 [A-Za-z0-9+/=]+ test@host$/)
  assert.match(parsed.keyMeta.fingerprint, /^SHA256:[A-Za-z0-9+/]+$/)
  assert.equal(parsed.keyMeta.comment, 'test@host')
  assert.equal(parsed.privateKey, keys.private.trim())
})

test('parses RSA and ECDSA OpenSSH keys', () => {
  for (const [type, expected] of [['rsa', 'ssh-rsa'], ['ecdsa', 'ecdsa-sha2-nistp256']]) {
    const keys = utils.generateKeyPairSync(type, { bits: type === 'rsa' ? 2048 : 256 })
    const parsed = parsePrivateKey(keys.private)
    assert.equal(parsed.keyMeta.type, expected)
    assert.match(parsed.keyMeta.publicKey, new RegExp(`^${expected} `))
  }
})

test('rejects public keys and unsupported text', () => {
  const keys = utils.generateKeyPairSync('ed25519')
  assert.throws(() => parsePrivateKey(keys.public), /这不是私钥/)
  assert.throws(() => parsePrivateKey('not a key'), /私钥格式不支持|这不是私钥/)
  assert.throws(() => parsePrivateKey(''), /私钥不能为空/)
})

test('stores and reads a private key through a credential record', async () => {
  const credentials = fakeCredentials()
  const keys = utils.generateKeyPairSync('ed25519')
  const ref = await savePrivateKey(credentials, 'h_test', keys.private.trim())
  assert.equal(ref, keyRefFor('h_test'))
  assert.equal(await readPrivateKey(credentials, 'h_test'), keys.private.trim())
  assert.equal(credentials.records.get(ref).kind, 'grant')

  await deletePrivateKey(credentials, 'h_test')
  await assert.rejects(readPrivateKey(credentials, 'h_test'), /还没有配置私钥/)
})

test('reports a missing credentials service', async () => {
  await assert.rejects(readPrivateKey(undefined, 'h_test'), /凭据服务不可用/)
  await assert.rejects(savePrivateKey(undefined, 'h_test', 'key'), /凭据服务不可用/)
})
