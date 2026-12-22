import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import ssh2 from 'ssh2'
import { HostStore } from '../src/store.js'
import { createRoutes } from '../src/routes.js'

const { utils } = ssh2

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
    async readRecord(key) { return records.get(key) },
    async deleteRecord(key) { records.delete(key) },
  }
}

function response() {
  return {
    status: 0,
    body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = body },
  }
}

async function call(handle, method, url, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  req.method = method
  req.url = url
  const res = response()
  await handle(req, res)
  return { status: res.status, json: res.body ? JSON.parse(res.body) : null }
}

test('creates, rotates and deletes a key host without exposing the private key', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-key-routes-'))
  const store = new HostStore(dir)
  const credentials = fakeCredentials()
  const handle = createRoutes({ store, manager: {}, credentials: () => credentials })
  const keys = utils.generateKeyPairSync('ed25519', { comment: 'route@test' })

  const created = await call(handle, 'POST', '/api/dsh-ssh/hosts', {
    name: 'key host',
    host: 'example.test',
    port: 22,
    username: 'alice',
    authType: 'key',
    privateKey: keys.private,
  })
  assert.equal(created.status, 201)
  assert.equal(created.json.host.authType, 'key')
  assert.match(created.json.host.keyMeta.publicKey, /^ssh-ed25519 /)
  assert.match(created.json.host.keyMeta.fingerprint, /^SHA256:/)
  assert.equal('credentialKey' in created.json.host, false)
  assert.equal('privateKey' in created.json.host, false)
  assert.equal(credentials.records.size, 1)

  const listed = await call(handle, 'GET', '/api/dsh-ssh/hosts')
  assert.equal(listed.json.hosts.length, 1)
  assert.equal('credentialKey' in listed.json.hosts[0], false)
  assert.equal(JSON.stringify(listed.json).includes(keys.private), false)

  const rotated = utils.generateKeyPairSync('ed25519', { comment: 'rotated@test' })
  const updated = await call(handle, 'PUT', `/api/dsh-ssh/hosts/${created.json.host.id}`, {
    ...created.json.host,
    privateKey: rotated.private,
  })
  assert.equal(updated.status, 200)
  assert.equal(updated.json.host.keyMeta.comment, 'rotated@test')
  assert.equal(credentials.records.size, 1)

  const removed = await call(handle, 'DELETE', `/api/dsh-ssh/hosts/${created.json.host.id}`)
  assert.equal(removed.status, 200)
  assert.equal(credentials.records.size, 0)
  assert.equal(store.list().length, 0)

  fs.rmSync(dir, { recursive: true, force: true })
})

test('requires a private key for a new key host and leaves password hosts unchanged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-key-routes-'))
  const store = new HostStore(dir)
  const credentials = fakeCredentials()
  const handle = createRoutes({ store, manager: {}, credentials: () => credentials })

  const missing = await call(handle, 'POST', '/api/dsh-ssh/hosts', {
    host: 'example.test', username: 'alice', authType: 'key',
  })
  assert.equal(missing.status, 400)
  assert.match(missing.json.error, /粘贴私钥/)

  const password = await call(handle, 'POST', '/api/dsh-ssh/hosts', {
    host: 'example.test', username: 'alice',
  })
  assert.equal(password.status, 201)
  assert.equal(password.json.host.authType, 'password')
  assert.equal(credentials.records.size, 0)

  fs.rmSync(dir, { recursive: true, force: true })
})
