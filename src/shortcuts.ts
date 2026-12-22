import type { Settings } from './types'
import { isMac, platformBinding } from './platform.ts'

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
  { key: 'showMainShortcut', label: '打开主界面', description: '从托盘唤起 bShot 主窗口', default: '' },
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
export function shortcutParts(value: string): string[] {
  const labels: Record<string, string> = { Super: 'Win', Meta: 'Win', Control: 'Ctrl', Escape: 'Esc', Space: 'Space', Wheel: '滚轮', Backquote: '`', Equal: '=', Minus: '-', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PrintScreen: 'Print Screen' }
  if (isMac) Object.assign(labels, { Super: '⌘', Meta: '⌘', Alt: '⌥', Ctrl: '⌃', Control: '⌃', Shift: '⇧' })
  return value.split('+').map(key => labels[key] ?? key.replace(/^Numpad/, 'Num '))
}
export const shortcutDefaults = Object.fromEntries(globalShortcuts.map(item => [item.key, platformBinding(item.key, item.default)])) as Pick<Settings, ShortcutKey>
