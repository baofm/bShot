import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readCanvasPixels } from '../src/screenshot/canvas-readback.ts'

const surface = (read, width = 2, height = 1) => ({ width, height, getContext: () => ({ getImageData: () => ({ data: read() }) }) })
const opaque = new Uint8ClampedArray([0, 0, 0, 255, 255, 69, 69, 255])
const blank = new Uint8ClampedArray(8)
const frame = async () => {}

test('opaque screenshot recovers a lost canvas and a silent transparent retry', async () => {
  const lost = surface(() => { throw new DOMException('lost', 'InvalidStateError') })
  const replacements = [surface(() => blank), surface(() => opaque)]
  assert.deepEqual(await readCanvasPixels(lost, async () => replacements.shift(), true, frame), opaque)
  assert.equal(replacements.length, 0)
})

test('persistent blank screenshot fails after bounded recovery; opaque black is valid', async () => {
  let retries = 0
  await assert.rejects(readCanvasPixels(surface(() => blank), async () => { retries++; return surface(() => blank) }, true, frame), /内容已丢失/)
  assert.equal(retries, 2)
  const black = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255])
  assert.deepEqual(await readCanvasPixels(surface(() => black), undefined, true, frame), black)
})

test('transparent image exports remain valid and unrelated failures are not retried', async () => {
  assert.deepEqual(await readCanvasPixels(surface(() => blank), undefined, false, frame), blank)
  let retries = 0
  const denied = surface(() => { throw new DOMException('tainted', 'SecurityError') })
  await assert.rejects(readCanvasPixels(denied, async () => { retries++; return denied }, true, frame), /tainted/)
  assert.equal(retries, 0)
})

test('recovery cannot silently change exported dimensions', async () => {
  await assert.rejects(readCanvasPixels(surface(() => blank), async () => surface(() => opaque, 1, 2), true, frame), /画布已变化/)
})
