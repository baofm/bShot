import catalog from './builtin-shortcuts.json' with { type: 'json' }
import { platformBinding } from './platform.ts'

export type BuiltinOverrides = Record<string, string[]>
export interface BuiltinAction { id: string; group: string; action: string; keys: string[]; contexts: string[]; kind?: 'drag' | 'wheel' | 'hold'; family?: string; note?: string; inherit?: string }
export const builtinActions = catalog.actions.map(action => ({ ...action, keys: action.keys.map(key => platformBinding(action.id, key)) })) as BuiltinAction[]
export const builtinGroups = catalog.groups
export const builtinById = new Map(builtinActions.map(action => [action.id, action]))
export function bindings(id: string, overrides: BuiltinOverrides): string[] {
  const action = builtinById.get(id)
  return overrides[id] ?? (action?.inherit && overrides[action.inherit] !== undefined ? overrides[action.inherit]! : action?.keys ?? [])
}

export function normalizeBinding(value: string, mixed = true): string {
  return value.split('+').map(key => {
    if (key === 'Control') return 'Ctrl'
    if (key === 'Meta') return 'Super'
    if (!mixed) return key
    if (/^Numpad\d$/.test(key)) return key.slice(-1)
    return ({ NumpadEnter:'Enter', NumpadAdd:'Equal', NumpadSubtract:'Minus', NumpadDecimal:'Period', NumpadDivide:'Slash' } as Record<string,string>)[key] ?? key
  }).join('+')
}
export const modifierOnly = (value: string) => /^(Ctrl|Alt|Shift|Super)(\+(Ctrl|Alt|Shift|Super))*$/.test(value)
type Modifiers = Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>
export const modifierKeys = (event: Modifiers) => [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Super'].filter(Boolean) as string[]
const aliases: Record<string, string> = { ' ': 'Space', Esc: 'Escape', Control: 'Ctrl', Meta: 'Super', OS: 'Super', '+': 'Equal' }
export function eventKey(event: Pick<KeyboardEvent, 'key' | 'code'>): string {
  if (/^(Key[A-Z]|Digit\d)$/.test(event.code)) return event.code.replace(/^(Key|Digit)/, '')
  return event.code && !/^(Control|Alt|Shift|Meta)/.test(event.code) ? event.code : aliases[event.key] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key)
}
export function localShortcutFromEvent(event: KeyboardEvent): string | undefined {
  if (event.isComposing || event.repeat || ['Unidentified','Process','Dead'].includes(event.key)) return
  const key = eventKey(event)
  if (['Ctrl','Alt','Shift','Super'].includes(key)) return
  return [...modifierKeys(event), key].join('+')
}
export function matchesBinding(binding: string, event: Modifiers & Pick<KeyboardEvent, 'key' | 'code'>, mixed = true): boolean {
  return normalizeBinding(binding, mixed) === normalizeBinding([...modifierKeys(event), eventKey(event)].join('+'), mixed)
}
export function overlapping(a: BuiltinAction, b: BuiltinAction): boolean {
  return (a.kind === 'wheel') === (b.kind === 'wheel') && !(a.family && a.family === b.family) && a.contexts.some(context => b.contexts.includes(context))
}
export function bindingConflicts(id: string, value: string, overrides: BuiltinOverrides, mixed = true): BuiltinAction[] {
  const action = builtinById.get(id)!
  return builtinActions.filter(other => other.id !== id && overlapping(action, other) && bindings(other.id, overrides).some(key => normalizeBinding(key, mixed) === normalizeBinding(value, mixed)))
}
export function transferBinding(id: string, value: string, overrides: BuiltinOverrides, mixed = true): BuiltinOverrides {
  const next = { ...overrides }
  for (const other of bindingConflicts(id, value, next, mixed)) next[other.id] = bindings(other.id, next).filter(key => normalizeBinding(key, mixed) !== normalizeBinding(value, mixed))
  return next
}
export function conflict(overrides: BuiltinOverrides, globals: { label: string; value: string }[] = [], previous?: BuiltinOverrides, mixed = true): string | undefined {
  for (let i = 0; i < builtinActions.length; i++) {
    const action = builtinActions[i]!, keys = bindings(action.id, overrides)
    if (keys.length > 1) return `${action.action}只能设置一组按键。`
    for (const key of keys) {
      const global = globals.find(item => normalizeBinding(item.value, mixed).toLowerCase() === normalizeBinding(key, mixed).toLowerCase())
      if (global && action.kind !== 'wheel' && !(previous && bindings(action.id, previous).includes(key))) return `“${key}”已用于全局动作“${global.label}”。`
      for (const other of builtinActions.slice(i + 1)) {
        if (overlapping(action, other) && bindings(other.id, overrides).some(value => normalizeBinding(value, mixed) === normalizeBinding(key, mixed))) return `“${key}”在同一场景中同时用于“${action.action}”和“${other.action}”。`
      }
    }
  }
}
