import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isApplyShortcut, isCopyShortcut, platformBinding } from '../src/platform.ts'
import { bindings, conflict, matchesBinding } from '../src/builtin-shortcuts.ts'
import { commonShortcuts, planGlobalChange, shortcutDefaults, shortcutFromEvent, shortcutText } from '../src/shortcuts.ts'

test('dashboard labels use Mac key symbols without changing stored tokens or Windows labels', () => {
  assert.equal(shortcutText('Alt+Super+A', true), '⌥⌘A')
  assert.equal(shortcutText('Ctrl+Shift+Meta+ArrowUp', true), '⌃⇧⌘↑')
  assert.equal(shortcutText('Ctrl+Alt+A', false), 'Ctrl+Alt+A')
  assert.equal(shortcutText(undefined, true), '')
})

test('watermark accepts Command+Return on Mac and leaves composing Enter alone', () => {
  const event = { key: 'Enter', ctrlKey: false, metaKey: true, isComposing: false }
  assert.equal(isApplyShortcut(event, true), true)
  assert.equal(isApplyShortcut(event, false), false)
  for (const mac of [true, false]) {
    assert.equal(isApplyShortcut({ ...event, ctrlKey: true, metaKey: false }, mac), true)
    assert.equal(isApplyShortcut({ ...event, ctrlKey: true, isComposing: true }, mac), false)
    assert.equal(isApplyShortcut({ ...event, metaKey: false }, mac), false)
  }
})

test('global transfer preserves independent inherited defaults and leaves settings untouched before confirmation', () => {
  const settings = { ...shortcutDefaults, builtinShortcuts: {}, builtinNumpadMixed: true }
  const { next, conflicts } = planGlobalChange(settings, { captureShortcut: 'Ctrl+C' })
  assert.equal(conflicts.length, 2)
  assert.deepEqual(bindings('scroll.copy', next.builtinShortcuts), ['Enter'])
  assert.deepEqual(bindings('pin.copy', next.builtinShortcuts), [])
  assert.equal(next.builtinShortcuts['pin.copy'], undefined)
  assert.equal(conflict(next.builtinShortcuts, [{ label: 'capture', value: 'Ctrl+C' }]), undefined)
  assert.deepEqual(settings.builtinShortcuts, {})
  const moved = planGlobalChange({ ...settings, captureShortcut: 'Ctrl+C' }, { pinShortcut: 'Ctrl+C' })
  assert.deepEqual(moved.next, { pinShortcut: 'Ctrl+C', captureShortcut: '' })
})

test('preset checks global and builtin conflicts together and respects keypad settings and platform', () => {
  const settings = { ...shortcutDefaults, historyShortcut: 'Ctrl+2', builtinShortcuts: { 'capture.detect': ['Ctrl+Numpad1'] }, builtinNumpadMixed: true }
  const plan = planGlobalChange(settings, commonShortcuts(false))
  assert.equal(plan.next.historyShortcut, '')
  assert.deepEqual(plan.next.builtinShortcuts['capture.detect'], [])
  assert.equal(plan.conflicts.length, 2)
  assert.equal(planGlobalChange({ ...settings, builtinNumpadMixed: false }, commonShortcuts(false)).next.builtinShortcuts, undefined)
  assert.deepEqual(Object.values(commonShortcuts(true)), ['Super+1', 'Super+2', 'Super+3'])
})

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
