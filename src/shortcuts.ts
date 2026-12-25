import type { Settings } from './types'
import { isMac, platformBinding, trayLabel } from './platform.ts'
import { bindings, builtinActions, builtinGroups, normalizeBinding } from './builtin-shortcuts.ts'

const globalShortcutCatalog = [
  { key: 'screenRecordShortcut', label: '录制屏幕', description: '框选区域，录制后剪辑并导出视频或动图', default: '' },
  { key: 'captureShortcut', label: '开始截图', description: '框选屏幕，标注后复制或保存', default: 'Ctrl+Alt+A' },
  { key: 'pinShortcut', label: '截图并贴图', description: '框选区域，松开鼠标直接贴到桌面', default: 'Ctrl+Alt+T' },
  { key: 'clipboardShortcut', label: '剪贴板贴图', description: '将剪贴板中的图片贴到桌面', default: 'Ctrl+Alt+V' },
  { key: 'restorePinShortcut', label: '恢复最近贴图', description: '恢复本次运行中最近使用的贴图', default: '' },
  { key: 'closeAllPinsShortcut', label: '关闭全部贴图', description: '关闭桌面上的全部贴图及其工具栏，保留截图历史', default: 'Ctrl+Alt+Shift+W' },
  { key: 'togglePinsShortcut', label: '隐藏／恢复全部贴图', description: '暂时收起贴图，再次按下恢复位置、缩放和标注', default: '' },
  { key: 'restorePinInputShortcut', label: '恢复贴图鼠标操作', description: '解除全部贴图的鼠标穿透，保留位置锁定和显示状态', default: '' },
  { key: 'colorShortcut', label: '屏幕取色', description: '选取屏幕颜色并复制 HEX 色值', default: '' },
  { key: 'historyShortcut', label: '截图历史', description: '浏览、编辑和管理历史截图', default: '' },
  { key: 'openFileShortcut', label: '打开图片', description: '选择本地图片进行标注', default: '' },
  { key: 'editClipboardShortcut', label: '编辑剪贴板图片', description: '打开剪贴板中的图片进行标注', default: '' },
  { key: 'showMainShortcut', label: '打开主界面', description: `从${trayLabel}唤起 bShot 主窗口`, default: '' },
] as const satisfies readonly { key: keyof Settings; label: string; description: string; default: string }[]
export const globalShortcuts = globalShortcutCatalog.map(item => ({ ...item, default: platformBinding(item.key, item.default) }))
export type ShortcutKey = typeof globalShortcuts[number]['key']

const physicalCodes = new Set([
  'Space', 'Equal', 'Minus', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote',
  'Backquote', 'Comma', 'Period', 'Slash', 'Pause', 'PrintScreen', 'Insert', 'Delete', 'Home',
  'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'Enter',
  'Backspace', 'Escape',
])
export function shortcutFromEvent(event: KeyboardEvent): string | undefined {
  if (event.isComposing || event.repeat || ['Control', 'Alt', 'Shift', 'Meta', 'OS', 'Unidentified', 'Process', 'Dead'].includes(event.key) || /^(Control|Alt|Shift|Meta|OS)/.test(event.code)) return
  if (!event.ctrlKey && !event.altKey && !event.metaKey && !/^F([1-9]|1\d|2[0-4])$/.test(event.code || event.key) && event.code !== 'PrintScreen') {
    throw Error(isMac ? '请搭配 Control、Option 或 Command 键，或使用功能键。' : '请搭配 Ctrl、Alt 或 Win 键，或使用 F1–F24、Print Screen。')
  }
  const code = /^(Key[A-Z]|Digit\d)$/.test(event.code) ? event.code.replace(/^(Key|Digit)/, '')
    : (physicalCodes.has(event.code) || /^F([1-9]|1\d|2[0-4])$/.test(event.code) || /^Numpad/.test(event.code)) ? event.code
    : (event.key.length === 1 ? event.key.toUpperCase() : event.key)
  return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Super', code].filter(Boolean).join('+')
}
export function shortcutParts(value: string, mac = isMac): string[] {
  const labels: Record<string, string> = { Super: 'Win', Meta: 'Win', Control: 'Ctrl', Escape: 'Esc', Space: 'Space', Wheel: '滚轮', Backquote: '`', Equal: '=', Minus: '-', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PrintScreen: 'Print Screen' }
  if (mac) Object.assign(labels, { Super: '⌘', Meta: '⌘', OS: '⌘', Alt: '⌥', Ctrl: '⌃', Control: '⌃', Shift: '⇧', Enter: '↩', Backspace: '⌫', Delete: '⌦' })
  return value.split('+').map(key => labels[key] ?? key.replace(/^Numpad/, 'Num '))
}
export function shortcutText(value?: string, mac = isMac): string {
  if (!value) return ''
  return mac ? shortcutParts(value, true).join('') : value
}
export const shortcutDefaults = Object.fromEntries(globalShortcuts.map(item => [item.key, item.default])) as Pick<Settings, ShortcutKey>
export function commonShortcuts(mac = isMac) {
  return {
    captureShortcut: platformBinding('captureShortcut', 'Ctrl+1', mac),
    clipboardShortcut: platformBinding('clipboardShortcut', 'Ctrl+2', mac),
    restorePinShortcut: platformBinding('restorePinShortcut', 'Ctrl+3', mac),
  }
}

export function planGlobalChange(settings: Settings, changes: Partial<Pick<Settings, ShortcutKey>>) {
  const next: Partial<Settings> = { ...changes }
  const conflicts: { key: string; name: string }[] = []
  const assigned = Object.values(changes).filter(Boolean)
  for (const item of globalShortcuts) {
    if (item.key in changes) continue
    const key = settings[item.key]
    if (assigned.some(value => normalizeBinding(value, false).toLowerCase() === normalizeBinding(key, false).toLowerCase())) {
      conflicts.push({ key, name: item.label })
      next[item.key] = ''
    }
  }
  // Keep existing global/builtin overlaps readable, as the backend does.
  const normalize = (key: string) => normalizeBinding(key, settings.builtinNumpadMixed).toLowerCase()
  const existing = new Set(globalShortcuts.map(item => normalize(settings[item.key])))
  const added = new Set(assigned.map(normalize).filter(key => !existing.has(key)))
  const overrides = settings.builtinShortcuts ?? {}
  for (const item of builtinActions) {
    const key = bindings(item.id, overrides)[0]
    if (item.kind === 'wheel' || !key || !added.has(normalize(key))) continue
    const group = builtinGroups.find(group => group.id === item.group)
    conflicts.push({ key, name: `${group?.label} · ${item.action}` })
    next.builtinShortcuts ??= { ...overrides }
    next.builtinShortcuts[item.id] = []
  }
  // A child can have its own default (e.g. Enter for scroll.copy). Keep
  // unrelated keys when clearing its parent would otherwise disable it.
  if (next.builtinShortcuts) for (const item of builtinActions) {
    if (!item.inherit || overrides[item.id] !== undefined || next.builtinShortcuts[item.inherit]?.length !== 0) continue
    const previous = bindings(item.id, overrides)
    if (previous[0] && !added.has(normalize(previous[0]))) next.builtinShortcuts[item.id] = previous
    else delete next.builtinShortcuts[item.id]
  }
  return { next, conflicts }
}
