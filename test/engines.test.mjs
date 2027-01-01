import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import semver from 'semver'

const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const range = manifest.engines.dsh

test('engines.dsh covers DSH up to, but excluding, 0.5.0', () => {
  for (const version of [
    '0.2.1-rc.1',
    '0.2.1',
    '0.2.3-alpha.2',
    '0.2.3',
    '0.3.0-rc.1',
    '0.3.0',
    '0.4.0-alpha.1',
    '0.4.1-alpha.1',
    '0.4.10-alpha.1',
    '0.4.9',
  ]) {
    assert.equal(semver.satisfies(version, range, { includePrerelease: true }), true, version)
  }
  for (const version of ['0.1.0', '0.2.1-alpha.5', '0.5.0-alpha.1', '0.5.0-beta.1', '0.5.0']) {
    assert.equal(semver.satisfies(version, range, { includePrerelease: true }), false, version)
  }
})
