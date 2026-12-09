import { test } from 'node:test'
import assert from 'node:assert/strict'
import { platformBinding } from '../src/platform.ts'
import { matchesBinding } from '../src/builtin-shortcuts.ts'

test('macOS defaults distinguish redo from destructive clearing and use Command', () => {
  const redo = platformBinding('annotation.redo', 'Ctrl+Y', true)
  const clear = platformBinding('annotation.clear', 'Ctrl+Shift+Z', true)
  assert.notEqual(redo, clear)
  const event = { code: 'KeyZ', key: 'Z', metaKey: true, shiftKey: true, ctrlKey: false, altKey: false }
  assert.equal(matchesBinding(redo, event), true)
  assert.equal(matchesBinding(clear, event), false)
  assert.equal(matchesBinding(platformBinding('capture.copy', 'Ctrl+C', true), { ...event, code: 'KeyC', key: 'c', shiftKey: false }), true)
  assert.equal(platformBinding('capture.copy', 'Ctrl+C', false), 'Ctrl+C')
  assert.equal(platformBinding('captureShortcut', 'Ctrl+Alt+A', true), 'Alt+Super+A')
})
