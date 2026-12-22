import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isCopyShortcut, platformBinding } from '../src/platform.ts'
import { matchesBinding } from '../src/builtin-shortcuts.ts'
import { shortcutFromEvent } from '../src/shortcuts.ts'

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

test('selected text uses Ctrl+C on Windows and Command+C on macOS', () => {
  const copy = { key:'c', code:'KeyC', ctrlKey:false, metaKey:false, altKey:false, shiftKey:false, isComposing:false }
  for (const mac of [false, true]) {
    const primary = { ...copy, ctrlKey:!mac, metaKey:mac }
    assert.equal(isCopyShortcut(primary, mac), true)
    assert.equal(isCopyShortcut({ ...primary, key:'C' }, mac), true)
    assert.equal(isCopyShortcut({ ...primary, code:'' }, mac), true)
    assert.equal(isCopyShortcut({ ...primary, ctrlKey:mac, metaKey:!mac }, mac), false)
    for (const modifier of ['altKey', 'shiftKey', 'isComposing']) assert.equal(isCopyShortcut({ ...primary, [modifier]:true }, mac), false)
    assert.equal(isCopyShortcut({ ...primary, ctrlKey:true, metaKey:true }, mac), false)
    assert.equal(isCopyShortcut({ ...primary, key:'x', code:'KeyX' }, mac), false)
  }
})

test('global shortcut recording uses physical codes for Ctrl+Pause and ignores OS modifier keys', () => {
  assert.equal(shortcutFromEvent({ key: 'Cancel', code: 'Pause', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, isComposing: false, repeat: false }), 'Ctrl+Pause')
  assert.equal(shortcutFromEvent({ key: 'OS', code: 'OSLeft', ctrlKey: false, altKey: false, shiftKey: false, metaKey: true, isComposing: false, repeat: false }), undefined)
})
