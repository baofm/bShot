<script setup lang="ts">
// Generic container only. All translation controls and behavior belong to the
// installed HTML page; this bridge binds privileged actions to its session.
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { convertFileSrc } from '@tauri-apps/api/core'
import { invoke } from '../api/invoke'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useTauriListeners } from '../composables/useTauriListeners'

interface Page { name: string; urlPath: string; values: Record<string, unknown>; secrets: Record<string, boolean> }
const page = shallowRef<Page>(), frame = ref<HTMLIFrameElement>(), url = ref(''), error = ref('')
const listeners = useTauriListeners()
let disposed = false, observer: MutationObserver | undefined
let source: string | undefined, sourceError = '', loading = true, sourceGeneration = 0
let frameEpoch = 0, settingsGeneration = 0, translationGeneration = 0
let translating = false, cancelling: Promise<void> | undefined
function cancelTranslation() {
  translationGeneration++
  if (!translating) return cancelling
  translating = false
  const request = invoke<void>('cancel_translation').finally(() => {
    if (cancelling === request) cancelling = undefined
  })
  cancelling = request
  return request
}
function send(message: Record<string, unknown>) {
  frame.value?.contentWindow?.postMessage({ channel: 'bshot-translation', ...message }, '*')
}
function target() { try { return localStorage.getItem('translation.target') ?? 'zh-CN' } catch { return 'zh-CN' } }
function initialize() {
  if (page.value) send({ type: 'init', values: page.value.values, secrets: page.value.secrets, theme: document.documentElement.dataset.theme ?? 'light', text: source ?? '', loading, sourceError, target: target() })
}
async function loadSource() {
  const generation = ++sourceGeneration
  loading = true; sourceError = ''; initialize()
  try { const text = await invoke<string>('translation_source'); if (generation === sourceGeneration) source = text }
  catch (reason) { if (generation === sourceGeneration) sourceError = String(reason) }
  finally { if (!disposed && generation === sourceGeneration) { loading = false; initialize() } }
}
async function receive(event: MessageEvent) {
  if (disposed || event.source !== frame.value?.contentWindow || event.data?.channel !== 'bshot-translation') return
  const message = event.data
  if (message.type === 'ready') {
    // The WindowProxy survives navigation, but the new page reuses request IDs.
    frameEpoch++
    void cancelTranslation()?.catch(() => {})
    initialize()
    return
  }
  if (typeof message.requestId !== 'string' || message.requestId.length > 80) return
  const epoch = frameEpoch
  try {
    let result: unknown
    switch (message.type) {
      case 'translate': {
        if (typeof message.text !== 'string' || typeof message.source !== 'string' || typeof message.target !== 'string' || (message.engine != null && (typeof message.engine !== 'string' || message.engine.length > 80))) throw Error('翻译请求无效')
        const generation = ++translationGeneration
        if (cancelling) await cancelling
        if (disposed || generation !== translationGeneration) throw Error('翻译请求已取消')
        translating = true
        try { result = await invoke('translate_text', { text: message.text, source: message.source, target: message.target, engine: message.engine ?? null }) }
        finally { if (generation === translationGeneration) translating = false }
        if (generation === translationGeneration) { try { localStorage.setItem('translation.target', message.target) } catch { /* Optional preference. */ } }
        break
      }
      case 'cancel': await cancelTranslation(); break
      case 'reload-source': await loadSource(); break
      case 'settings': await invoke('open_translation_plugin_settings', { id: page.value?.urlPath }); break
      case 'copy': await invoke('copy_translation', { text: message.text }); break
      case 'close': await getCurrentWindow().close(); return
      default: return
    }
    if (!disposed && epoch === frameEpoch) send({ type: 'response', requestId: message.requestId, result })
  } catch (reason) { if (!disposed && epoch === frameEpoch) send({ type: 'response', requestId: message.requestId, error: String(reason) }) }
}
function key(event: KeyboardEvent) { if (event.key === 'Escape') void getCurrentWindow().close() }
onMounted(async () => {
  window.addEventListener('message', receive); window.addEventListener('keydown', key)
  observer = new MutationObserver(() => send({ type: 'theme', theme: document.documentElement.dataset.theme ?? 'light' }))
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  try {
    const ok = await listeners.add(listen('translation-settings-changed', async () => {
      const revision = ++settingsGeneration
      try {
        const value = await invoke<Page>('get_translation_page')
        if (disposed || revision !== settingsGeneration) return
        void cancelTranslation()?.catch(() => {})
        page.value = value
        send({ type: 'settings', values: value.values, secrets: value.secrets })
      } catch (reason) { if (!disposed && revision === settingsGeneration) error.value = String(reason) }
    }))
    if (disposed || !ok) return
    page.value = await invoke<Page>('get_translation_page')
    if (disposed) return
    url.value = convertFileSrc(page.value.urlPath, 'translate-window')
    void loadSource()
  } catch (reason) { error.value = String(reason) }
})
onBeforeUnmount(() => { disposed = true; sourceGeneration++; void cancelTranslation()?.catch(() => {}); observer?.disconnect(); window.removeEventListener('message', receive); window.removeEventListener('keydown', key) })
</script>

<template>
  <main class="translation-plugin-window">
    <p v-if="error" role="alert">{{ error }}</p>
    <iframe v-else-if="url" ref="frame" :src="url" title="翻译插件" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" @load="initialize" />
    <p v-else role="status">正在打开翻译插件…</p>
  </main>
</template>

<style scoped>
.translation-plugin-window{height:100%;background:var(--surface);color:var(--text)}iframe{display:block;width:100%;height:100%;border:0}p{padding:20px;line-height:1.8;overflow-wrap:anywhere}
</style>
