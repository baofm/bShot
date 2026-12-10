import assert from 'node:assert/strict'
import test from 'node:test'
import { captureOutputAction, resolveQuickSelection } from '../src/screenshot/quick-output.ts'

const matchOnly = (...ids) => id => ids.includes(id)

test('captureOutputAction maps capture output shortcuts before editor mounts', () => {
  assert.equal(captureOutputAction(matchOnly('capture.pin'), 'copy'), 'pin')
  assert.equal(captureOutputAction(matchOnly('capture.copy'), 'copy'), 'copy')
  assert.equal(captureOutputAction(matchOnly('capture.save'), 'copy'), 'png')
  assert.equal(captureOutputAction(matchOnly('capture.ocr'), 'copy'), 'ocr-copy')
  assert.equal(captureOutputAction(matchOnly('capture.finish'), 'copy'), 'copy')
  assert.equal(captureOutputAction(matchOnly('capture.finish'), 'pin'), 'pin')
  assert.equal(captureOutputAction(matchOnly('capture.detect'), 'copy'), undefined)
})

test('captureOutputAction respects pinOnRelease and recordOnRelease modes', () => {
  assert.equal(captureOutputAction(matchOnly('capture.finish'), 'pin', { pinOnRelease: true }), 'pin')
  assert.equal(captureOutputAction(matchOnly('capture.pin'), 'pin', { pinOnRelease: true }), 'pin')
  assert.equal(captureOutputAction(matchOnly('capture.copy'), 'pin', { pinOnRelease: true }), undefined)
  assert.equal(captureOutputAction(matchOnly('capture.finish'), 'copy', { pinOnRelease: true, recordOnRelease: true }), 'pin')
  assert.equal(captureOutputAction(matchOnly('capture.pin'), 'copy', { pinOnRelease: true, recordOnRelease: true }), undefined)
})

test('resolveQuickSelection handles post-release, in-flight drag, click jitter, and hover targets', () => {
  const rect = { x: 10, y: 20, width: 200, height: 120 }
  const hover = { x: 0, y: 0, width: 800, height: 600 }

  // Released drag before AnnotationEditor mounts
  assert.deepEqual(resolveQuickSelection({ rect }), rect)
  // Shortcut pressed slightly before pointerup after a real drag (>= 3px)
  assert.deepEqual(
    resolveQuickSelection({ rect, hover, gesture: { kind: 'new', start: { x: 10, y: 20 }, last: { x: 210, y: 140 } } }),
    rect,
  )
  // Click jitter (< 3px) falls back to hovered window, or nothing if no hover exists
  assert.deepEqual(
    resolveQuickSelection({ rect: { x: 10, y: 20, width: 1, height: 1 }, hover, gesture: { kind: 'new', start: { x: 10, y: 20 }, last: { x: 11, y: 21 } } }),
    hover,
  )
  assert.equal(
    resolveQuickSelection({ rect: { x: 10, y: 20, width: 1, height: 1 }, gesture: { kind: 'new', start: { x: 10, y: 20 }, last: { x: 11, y: 21 } } }),
    undefined,
  )
  // Hover target without drag
  assert.deepEqual(resolveQuickSelection({ hover }), hover)
  // Resizing existing selection still uses rect even if movement < 3px
  assert.deepEqual(
    resolveQuickSelection({ rect, gesture: { kind: 'se', start: { x: 210, y: 140 }, last: { x: 211, y: 140 } } }),
    rect,
  )
  // Empty selection is rejected
  assert.equal(resolveQuickSelection({ rect: { x: 0, y: 0, width: 0, height: 100 } }), undefined)
})
