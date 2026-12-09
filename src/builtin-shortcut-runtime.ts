import { shallowRef } from 'vue'
import { invoke } from './api/invoke'
import { listen } from '@tauri-apps/api/event'
import { bindings, eventKey, matchesBinding, modifierKeys, modifierOnly, normalizeBinding, type BuiltinOverrides } from './builtin-shortcuts'
import { shortcutParts } from './shortcuts'

const overrides = shallowRef<BuiltinOverrides>({})
const numpadMixed = shallowRef(true)
const held = new Set<string>()
const taps = new WeakMap<KeyboardEvent, string>()
export const modifierTap = (event: KeyboardEvent) => taps.get(event)
export function forwardedKey(value: KeyboardEventInit & { modifierTap?: string }): KeyboardEvent {
  const event = new KeyboardEvent('keydown', value)
  if (value.modifierTap) taps.set(event, value.modifierTap)
  return event
}
export const matchedBinding = (id: string, event: KeyboardEvent) => bindings(id, overrides.value).find(value => modifierOnly(value) ? heldShortcut(id, event) : matchesBinding(value, event, numpadMixed.value))
export const shortcutMatches = (id: string, event: KeyboardEvent) => !event.isComposing && bindings(id, overrides.value).some(binding => modifierOnly(binding) ? taps.get(event) === binding : matchesBinding(binding, event, numpadMixed.value))
export function shortcutDirection(prefix: string, event: KeyboardEvent): string | undefined {
  return ['Left','Right','Up','Down'].find(direction => shortcutMatches(prefix + direction, event))?.replace(/^/, 'Arrow')
}
export const shortcutLabel = (id: string) => bindings(id, overrides.value).map(binding => shortcutParts(binding).join('+')).join(' / ')
export const shortcutTitle = (label: string, id: string) => { const keys = shortcutLabel(id); return keys ? `${label} (${keys})` : label }
export const shortcutHint = (label: string, id: string) => { const keys = shortcutLabel(id); return keys ? `${keys} ${label}` : '' }
export function gestureMatches(id: string, event: MouseEvent): boolean {
  const modifiers = modifierKeys(event).join('+')
  return bindings(id, overrides.value).some(binding => {
    const parts = binding.split('+'), key = parts.at(-1)!
    if (key === 'Wheel') return parts.slice(0, -1).join('+') === modifiers
    if (['Ctrl','Alt','Shift','Super'].includes(key)) return binding === modifiers
    return parts.slice(0, -1).join('+') === modifiers && [...held].some(value => normalizeBinding(value, numpadMixed.value) === normalizeBinding(key, numpadMixed.value))
  })
}
export function heldShortcut(id: string, event: KeyboardEvent): boolean {
  const modifiers = modifierKeys(event).join('+')
  return bindings(id, overrides.value).some(binding => {
    const parts = binding.split('+'), key = parts.at(-1)!
    return ['Ctrl','Alt','Shift','Super'].includes(key) ? binding === modifiers : parts.slice(0,-1).join('+') === modifiers && [...held].some(value => normalizeBinding(value, numpadMixed.value) === normalizeBinding(key, numpadMixed.value))
  })
}
export function releaseHeldShortcuts() { held.clear() }
export async function initializeBuiltinShortcuts() {
  let pendingModifiers = '', used = false
  window.addEventListener('keydown', event => {
    if (taps.has(event) || event.isComposing) return
    const key = eventKey(event)
    if (!held.size) used = false
    held.add(key)
    if (!modifierOnly(key)) used = true
    pendingModifiers = !used && modifierOnly(key) && [...held].every(modifierOnly) ? modifierKeys(event).join('+') : ''
  }, true)
  window.addEventListener('pointerdown', () => { pendingModifiers = ''; used = true }, true)
  window.addEventListener('wheel', () => { pendingModifiers = ''; used = true }, true)
  window.addEventListener('keyup', event => {
    const chord = pendingModifiers
    pendingModifiers = ''; held.delete(eventKey(event)); used = true
    if (!chord || !modifierOnly(eventKey(event)) || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return
    const tap = new KeyboardEvent('keydown', { key:event.key, code:event.code, bubbles:true, cancelable:true })
    taps.set(tap, chord)
    ;(event.target ?? window).dispatchEvent(tap)
  }, true)
  window.addEventListener('blur', () => { pendingModifiers = ''; releaseHeldShortcuts() })
  type Config = { bindings: BuiltinOverrides; numpadMixed: boolean }
  const apply = (value: Config) => { overrides.value = value.bindings; numpadMixed.value = value.numpadMixed; held.clear(); pendingModifiers = '' }
  let updated = false
  await listen<Config>('builtin-shortcuts-changed', event => { updated = true; apply(event.payload) })
  const value = await invoke<Config>('get_builtin_shortcuts')
  if (!updated) apply(value)
}
