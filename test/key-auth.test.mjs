import test from 'node:test'
import assert from 'node:assert/strict'
import ssh2 from 'ssh2'
import { SshSession, fingerprintOf } from '../src/session.js'

const { Server, utils } = ssh2

function publicBlob(key) {
  const value = key.getPublicSSH()
  return Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'base64')
}

test('authenticates with an ssh2 private key', async () => {
  const hostKeys = utils.generateKeyPairSync('ed25519')
  const hostBlob = publicBlob(utils.parseKey(hostKeys.public))
  const hostFingerprint = fingerprintOf(hostBlob)
  const clientKeys = utils.generateKeyPairSync('ed25519')
  const server = new Server({ hostKeys: [hostKeys.private] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => {
      if (ctx.method === 'publickey') ctx.accept()
      else ctx.reject(['publickey'])
    })
    client.on('ready', () => {
      client.on('session', accept => {
        const session = accept()
        session.on('pty', acceptPty => acceptPty())
        session.on('shell', acceptShell => {
          const stream = acceptShell()
          stream.write('key-ok\r\n')
        })
      })
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  let session
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), 5000)
    session = new SshSession({
      host: '127.0.0.1',
      port,
      username: 'test',
      authType: 'key',
      privateKey: clientKeys.private,
      knownHosts: { [`127.0.0.1:${port}`]: hostFingerprint },
      readyTimeoutMs: 3000,
      maxPasswordAttempts: 3,
      emit: event => {
        if (event.type === 'shell-opened') {
          clearTimeout(timer)
          resolve(true)
        } else if (event.type === 'error') {
          clearTimeout(timer)
          reject(new Error(event.message))
        }
      },
    })
    session.connect()
  })

  assert.equal(ready, true)
  session.close()
  await new Promise(resolve => server.close(resolve))
})
