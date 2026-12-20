import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildClient } from '../scripts/build-client.mjs'

test('builds a DSH client bundle', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ssh-client-'))
  const outfile = join(dir, 'client.js')
  try {
    const result = await buildClient({ outfile })
    assert.ok(result.bytes > 100_000, `bundle is unexpectedly small: ${result.bytes}`)

    const code = await readFile(outfile, 'utf8')
    assert.match(code, /__ModuleLoader__\.load/)
    assert.match(code, /dsh-ssh-console/)
    assert.match(code, /factory\(require\)/)
    assert.match(code, /return module\.exports/)
    assert.match(code, /xterm/)
    assert.doesNotMatch(code, /LightTerminal/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
