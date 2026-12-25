export const isMac = typeof window !== 'undefined' && /Mac/.test(navigator.platform)

export const defaultFontFamily = isMac ? 'PingFang SC' : 'Microsoft YaHei'
export const trayLabel = isMac ? '菜单栏' : '托盘'

export function isApplyShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'isComposing'>, mac = isMac) {
  return !event.isComposing && event.key === 'Enter' && (event.ctrlKey || (mac && event.metaKey))
}

// Text selection keeps the platform's standard copy gesture even when image
// output shortcuts have been customized.
export function isCopyShortcut(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'>, mac = isMac): boolean {
  const copy = event.code ? event.code === 'KeyC' : event.key.toLowerCase() === 'c'
  return copy && !event.isComposing && !event.altKey && !event.shiftKey
    && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
}

// Keep storage tokens stable; only platform defaults and presentation change.
export function platformBinding(id: string, value: string, mac = isMac): string {
  if (!mac) return value
  if (id === 'annotation.redo') return 'Shift+Super+Z'
  if (id === 'annotation.clear') return 'Alt+Shift+Super+Backspace'
  const parts = value.split('+').map(key => key === 'Ctrl' ? 'Super' : key)
  const modifiers = ['Ctrl', 'Alt', 'Shift', 'Super'].filter(key => parts.includes(key))
  return [...modifiers, ...parts.filter(key => !['Ctrl', 'Alt', 'Shift', 'Super'].includes(key))].join('+')
}
