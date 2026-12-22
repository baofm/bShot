import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startMosaicBrush } from '../src/screenshot/mosaic-preview.ts'

test('changing mosaic style frees tiles and ending a stroke also frees its backing image', t => {
  const canvas = () => ({ width: 256, height: 256, getContext: () => ({ drawImage() {} }) })
  globalThis.document = { createElement: canvas }
  t.after(() => { delete globalThis.document })
  const original = { width: 3840, height: 2160 }
  const preview = startMosaicBrush(original)
  const first = canvas(), second = canvas(), third = canvas()
  preview.tiles.set(1, first)
  preview.clearTiles()
  assert.equal(first.width, 0)
  assert.equal(preview.base.width, 3840)
  preview.tiles.set(2, second).set(3, third)
  preview.dispose()
  assert.equal(preview.tiles.size, 0)
  for (const surface of [preview.base, first, second, third]) {
    assert.equal(surface.width, 0)
    assert.equal(surface.height, 0)
  }
  assert.equal(original.width, 3840)
})
