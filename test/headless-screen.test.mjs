import test from 'node:test'
import assert from 'node:assert/strict'
import { HeadlessScreen } from '../src/headless-screen.js'

test('writes text and snapshots it', async () => {
  const screen = new HeadlessScreen({ cols: 20, rows: 5, scrollback: 10 })
  await screen.write('hello')
  const snapshot = await screen.snapshot()
  assert.match(snapshot, /hello/)
  screen.dispose()
})

test('snapshot waits for queued writes', async () => {
  const screen = new HeadlessScreen({ cols: 20, rows: 5, scrollback: 10 })
  screen.write('a')
  screen.write('b')
  const snapshot = await screen.snapshot()
  assert.match(snapshot, /ab/)
  screen.dispose()
})

test('resize keeps content and updates dimensions', async () => {
  const screen = new HeadlessScreen({ cols: 20, rows: 5, scrollback: 10 })
  await screen.write('hello')
  screen.resize(10, 3)
  await screen.write('!')
  const snapshot = await screen.snapshot()
  assert.equal(screen.cols, 10)
  assert.equal(screen.rows, 3)
  assert.match(snapshot, /hello/)
  assert.match(snapshot, /!/)
  screen.dispose()
})

test('tracks pending bytes for backpressure', async () => {
  const screen = new HeadlessScreen({ cols: 20, rows: 5, scrollback: 10 })
  const pending = screen.write('hello')
  assert.equal(screen.pendingBytes, 5)
  await pending
  assert.equal(screen.pendingBytes, 0)
  screen.dispose()
})

test('dispose is idempotent', () => {
  const screen = new HeadlessScreen({ cols: 10, rows: 3 })
  screen.dispose()
  screen.dispose()
})
