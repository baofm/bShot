import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frameDraw } from '../src/screenshot/frame-draw.ts'

test('pointer bursts retain samples but draw once; export flushes without waiting for a frame', () => {
  const callbacks = new Map(), samples = [], painted = []
  let sequence = 0
  const drawing = frameDraw(() => painted.push([...samples]), cb => { callbacks.set(++sequence, cb); return sequence }, id => callbacks.delete(id))
  for (let i = 0; i < 100; i++) { samples.push(i); drawing.schedule() }
  assert.equal(callbacks.size, 1)
  const callback = [...callbacks.values()][0]; callbacks.clear(); callback()
  assert.equal(painted.length, 1)
  assert.deepEqual(painted[0], samples)
  samples.push(100); drawing.schedule(); drawing.flush()
  assert.equal(callbacks.size, 0)
  assert.equal(painted.length, 2)
  assert.equal(painted[1].at(-1), 100)
  drawing.schedule(); drawing.cancel()
  assert.equal(callbacks.size, 0)
  assert.equal(painted.length, 2)
})
