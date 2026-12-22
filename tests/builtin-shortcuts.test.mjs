import assert from 'node:assert/strict'
import test from 'node:test'
import { builtinActions, bindings, conflict, eventKey, localShortcutFromEvent, matchesBinding, normalizeBinding, planBuiltinChange, modifierOnly } from '../src/builtin-shortcuts.ts'

const event = (key, code = '', modifiers = {}) => ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers })
test('legacy defaults, disabled actions and independent window contexts', () => {
  assert.equal(conflict({}), undefined)
  assert.equal(new Set(builtinActions.map(item => item.id)).size, builtinActions.length)
  assert.ok(builtinActions.every(action => action.keys.length <= 1))
  assert.deepEqual(bindings('capture.cancel', {}), ['Escape'])
  assert.deepEqual(bindings('capture.cancel', { 'capture.cancel': [] }), [])
  assert.deepEqual(bindings('capture.cancel', { 'capture.cancel': ['F6'] }), ['F6'])
  assert.equal(conflict({ 'capture.copy': ['F6'], 'pin.copy': ['F6'], 'scroll.copy': ['F6'] }), undefined)
  assert.ok(conflict({ 'capture.copy': ['F6'], 'annotation.undo': ['F6'] }))
  assert.ok(conflict({ 'pin.opacity': ['Wheel'] }))
  assert.ok(conflict({ 'capture.copy': ['Ctrl+Alt+A'] }, [{ label: 'capture', value: 'Ctrl+Alt+A' }]))
  assert.ok(conflict({ 'capture.copy': ['F6', 'F6'] }))
  assert.ok(conflict({ 'capture.copy': ['F6', 'F7'] }))
  assert.ok(conflict({ 'capture.copy': ['F6', 'F7', 'F8'] }))
})
test('recorder accepts built-in keys and uses physical codes for shifted and keypad input', () => {
  for (const key of ['Escape', 'Tab', 'Delete', 'F24']) assert.equal(localShortcutFromEvent(event(key)), key)
  assert.equal(localShortcutFromEvent(event('a', 'KeyA')), 'A')
  assert.equal(localShortcutFromEvent(event('!', 'Digit1', { shiftKey: true })), 'Shift+1')
  assert.equal(localShortcutFromEvent(event('+', 'Equal', { ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+Equal')
  assert.equal(localShortcutFromEvent(event('+', 'NumpadAdd')), 'NumpadAdd')
  assert.equal(localShortcutFromEvent(event('Enter', 'NumpadEnter')), 'NumpadEnter')
  assert.equal(localShortcutFromEvent(event('Control', 'ControlLeft', { ctrlKey: true })), undefined)
  assert.equal(localShortcutFromEvent(event('a', 'KeyA', { isComposing: true })), undefined)
  assert.equal(localShortcutFromEvent(event('a', 'KeyA', { repeat: true })), undefined)
})
test('runtime exact matching prevents old keys, extra modifiers and keypad ambiguity', () => {
  assert.equal(matchesBinding('Ctrl+C', event('c', 'KeyC', { ctrlKey: true })), true)
  assert.equal(matchesBinding('Ctrl+C', event('c', 'KeyC', { ctrlKey: true, altKey: true })), false)
  assert.equal(matchesBinding('F6', event('c', 'KeyC', { ctrlKey: true })), false)
  assert.equal(matchesBinding('Shift+1', event('!', 'Digit1', { shiftKey: true })), true)
  assert.equal(matchesBinding('Enter', event('Enter', 'NumpadEnter'), false), false)
  assert.equal(matchesBinding('Numpad1', event('1', 'Digit1'), false), false)
  assert.equal(matchesBinding('Enter', event('Enter', 'NumpadEnter')), true)
  assert.equal(matchesBinding('Numpad1', event('1', 'Digit1')), true)
  assert.equal(matchesBinding('Equal', event('+', 'NumpadAdd')), true)
  assert.equal(normalizeBinding('Shift+Ctrl+z'), 'Ctrl+Shift+Z')
  assert.equal(matchesBinding('Shift+Ctrl+z', event('z', 'KeyZ', { ctrlKey: true, shiftKey: true })), true)
  assert.equal(eventKey(event('OS', 'OSLeft')), 'Super')
  assert.equal(localShortcutFromEvent(event('OS', 'OSLeft', { metaKey: true })), undefined)
})
test('shared actions follow overrides, individual overrides can disable inheritance', () => {
  const overrides = { 'capture.copy':['F6'] }
  assert.deepEqual(bindings('pin.copy', overrides), ['F6'])
  assert.deepEqual(bindings('scroll.copy', overrides), ['F6'])
  assert.deepEqual(bindings('pin.copy', { ...overrides, 'pin.copy':[] }), [])
  assert.ok(conflict({ 'capture.copy':['A'] })) // inherited scroll copy overlaps auto
})
test('transfer removes only conflicting bindings; equivalent keypad keys conflict only when mixing', () => {
  const original = { 'capture.copy':['F6'], 'annotation.undo':['F6'], 'annotation.redo':['Ctrl+Y'] }
  const { next } = planBuiltinChange('capture.copy', ['F6'], original)
  assert.deepEqual(next['annotation.undo'], [])
  assert.deepEqual(next['annotation.redo'], ['Ctrl+Y'])
  assert.deepEqual(original['annotation.undo'], ['F6'])
  assert.equal(conflict(next), undefined)
  const distinct = { 'pin.rotateRight':['1'], 'pin.rotateLeft':['Numpad1'] }
  assert.ok(conflict(distinct))
  assert.equal(conflict(distinct, [], undefined, false), undefined)
  assert.ok(modifierOnly('Ctrl+Alt'))
  assert.equal(modifierOnly('Ctrl+A'), false)
})
test('reset and re-recording defaults report the inherited key which actually conflicts', () => {
  const original = { 'capture.copy': ['F6'], 'scroll.auto': ['Enter'] }
  for (const keys of [undefined, ['Ctrl+C']]) {
    const { next, conflicts } = planBuiltinChange('capture.copy', keys, original)
    assert.deepEqual(conflicts, [{ key: 'Enter', name: '切换自动滚动' }])
    assert.deepEqual(next, { 'scroll.auto': [] })
    assert.equal(conflict(next), undefined)
  }
  const reset = planBuiltinChange('capture.cancel', undefined, { 'capture.cancel': ['F2'], 'capture.detect': ['Escape'] })
  assert.equal(reset.conflicts[0].key, 'Escape')
  assert.deepEqual(reset.next, { 'capture.detect': [] })
  const inherit = planBuiltinChange('scroll.copy', undefined, { ...original, 'scroll.copy': [] })
  assert.deepEqual(bindings('scroll.copy', inherit.next), ['F6'])
  assert.deepEqual(planBuiltinChange('scroll.copy', [], original).next['scroll.copy'], [])
})
