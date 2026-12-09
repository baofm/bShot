import { createApp, type Component } from 'vue'
import { invoke } from './api/invoke'
import './styles.css'
import { initializeAppearance } from './appearance'
import { initializeBuiltinShortcuts } from './builtin-shortcut-runtime'
const kind = new URLSearchParams(location.search).get('window')
// A spare can be activated before the editor mounts. Never paint the main
// window's themed background in a full-desktop capture WebView.
if (kind === 'capture-standby' || kind === 'frozen-screen') document.documentElement.classList.add('frozen-screen')
const pages: Record<string, () => Promise<{default: Component}>> = {
  recording: () => import('./recording/Recorder.vue'),
  'recording-border': () => import('./recording/RecordingBorder.vue'),
  screen: () => import('./ScreenSelection.vue'),
  'frozen-screen': () => import('./FrozenSelection.vue'),
  'screenshot-editor': () => import('./ScreenshotEditor.vue'),
  'screenshot-ocr': () => import('./screenshot/OcrResult.vue'),
  'translate-plugin-settings': () => import('./plugins/PluginSettings.vue'),
  'ocr-plugin-settings': () => import('./plugins/PluginSettings.vue'),
  translation: () => import('./plugins/TranslationWindow.vue'),
  'screenshot-history': () => import('./ScreenshotHistory.vue'),
  image: () => import('./ImagePreview.vue'),
  'pin-toolbar': () => import('./screenshot/PinToolbar.vue'),
  'pin-menu': () => import('./screenshot/PinContextMenu.vue'),
  'pin-close': () => import('./screenshot/PinCloseConfirmation.vue'),
}
async function mount() {
  await Promise.all([
    initializeAppearance().catch(error => console.error('读取外观设置失败', error)),
    initializeBuiltinShortcuts().catch(error => console.error('读取内置快捷键失败', error)),
  ])
  if (kind === 'capture-standby') {
    const page = await import('./FrozenSelection.vue')
    const query = await invoke<string>('wait_for_frozen_capture')
    history.replaceState(null, '', query)
    createApp(page.default).mount('#app')
    return
  }
  const page = await (pages[kind ?? ''] ?? (() => import('./App.vue')))()
  if (kind === 'recording' || kind === 'recording-border') await invoke('recording_wait')
  createApp(page.default).mount('#app')
}
void mount()
