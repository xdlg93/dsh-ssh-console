import test from 'node:test'
import assert from 'node:assert/strict'
import { OutputRing } from '../src/output-ring.js'

test('returns frames after the requested seq', () => {
  const ring = new OutputRing({ maxBytes: 1024 })
  ring.push(1, 'one')
  ring.push(2, 'two')
  ring.push(3, 'three')

  const all = ring.since(0)
  assert.deepEqual(all.frames.map(frame => frame.seq), [1, 2, 3])
  assert.equal(all.truncated, false)
  assert.equal(all.oldestSeq, 1)
  assert.equal(all.newestSeq, 3)

  const tail = ring.since(2)
  assert.deepEqual(tail.frames.map(frame => frame.seq), [3])
  assert.equal(tail.truncated, false)
})

test('drops the oldest frames when the byte limit is exceeded', () => {
  const ring = new OutputRing({ maxBytes: 10 })
  ring.push(1, '123456')
  ring.push(2, 'abcdef')

  assert.equal(ring.oldestSeq, 2)
  assert.equal(ring.newestSeq, 2)
  assert.equal(ring.bytes, 6)

  const gap = ring.since(0)
  assert.equal(gap.truncated, true)
  assert.deepEqual(gap.frames.map(frame => frame.seq), [2])

  const noGap = ring.since(1)
  assert.equal(noGap.truncated, false)
  assert.deepEqual(noGap.frames.map(frame => frame.seq), [2])
})

test('keeps a single oversized frame', () => {
  const ring = new OutputRing({ maxBytes: 2 })
  ring.push(1, 'abcdef')

  const result = ring.since(0)
  assert.equal(result.truncated, false)
  assert.deepEqual(result.frames.map(frame => frame.seq), [1])
  assert.equal(result.frames[0].data, 'abcdef')
})

test('empty ring reports no truncation', () => {
  const ring = new OutputRing({ maxBytes: 10 })
  const result = ring.since(0)
  assert.deepEqual(result.frames, [])
  assert.equal(result.truncated, false)
  assert.equal(result.oldestSeq, 0)
  assert.equal(result.newestSeq, 0)
})

test('counts UTF-8 bytes, not characters', () => {
  const ring = new OutputRing({ maxBytes: 4 })
  ring.push(1, '中')
  ring.push(2, '文')
  // 每个汉字 3 字节，第二帧进来后第一帧被挤掉。
  assert.equal(ring.oldestSeq, 2)
  assert.equal(ring.since(0).truncated, true)
})
