export const isMac = typeof window !== 'undefined' && /Mac/.test(navigator.platform)

// Keep storage tokens stable; only platform defaults and presentation change.
export function platformBinding(id: string, value: string, mac = isMac): string {
  if (!mac) return value
  if (id === 'annotation.redo') return 'Shift+Super+Z'
  if (id === 'annotation.clear') return 'Alt+Shift+Super+Backspace'
  const parts = value.split('+').map(key => key === 'Ctrl' ? 'Super' : key)
  const modifiers = ['Ctrl', 'Alt', 'Shift', 'Super'].filter(key => parts.includes(key))
  return [...modifiers, ...parts.filter(key => !['Ctrl', 'Alt', 'Shift', 'Super'].includes(key))].join('+')
}
