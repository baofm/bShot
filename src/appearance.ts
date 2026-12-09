import { invoke } from './api/invoke'
import { listen } from '@tauri-apps/api/event'
import type { Theme } from './types'

const systemTheme = matchMedia('(prefers-color-scheme: dark)')
let selected: Theme = 'light'

export function applyTheme(theme: Theme) {
  selected = theme
  document.documentElement.dataset.theme = theme === 'system'
    ? (systemTheme.matches ? 'dark' : 'light')
    : theme
}

export async function initializeAppearance() {
  systemTheme.addEventListener('change', () => { if (selected === 'system') applyTheme(selected) })
  // Register before reading so existing windows and newly created windows agree.
  let updated = false
  await listen<Theme>('theme-changed', event => { updated = true; applyTheme(event.payload) })
  const theme = await invoke<Theme>('get_theme')
  if (!updated) applyTheme(theme)
}
