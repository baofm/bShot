<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { convertFileSrc } from '@tauri-apps/api/core'
import { invoke } from '../api/invoke'
import { getCurrentWindow } from '@tauri-apps/api/window'

interface Page { name: string; version: string; urlPath: string; values: Record<string, unknown>; secrets?: Record<string, boolean> }
const translation = getCurrentWindow().label.startsWith('translate-plugin-settings-')
const kind = translation ? 'translation' : 'ocr'
const page = shallowRef<Page>(), frame = ref<HTMLIFrameElement>(), url = ref(''), error = ref(''), loading = ref(true)
let saving = false, disposed = false, observer: MutationObserver | undefined
let revealed = false, revealing = false, frameLoaded = false, renderReady = false, awaitsRender = false
let generation = 0
let fallbackTimer: ReturnType<typeof setTimeout> | undefined, loadTimer: ReturnType<typeof setTimeout> | undefined
async function reveal() {
  if (disposed || revealed || revealing) return
  revealing = true
  await nextTick()
  // Hidden WebViews may throttle animation frames; keep the paint wait bounded.
  await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 60)
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve() }))
  })
  if (disposed) return
  try { await invoke('plugin_settings_ready'); revealed = true }
  catch (reason) { error.value = String(reason) }
  finally { revealing = false }
}
function readyToShow() {
  if (!frameLoaded || !renderReady || error.value) return
  clearTimeout(loadTimer); clearTimeout(fallbackTimer)
  void reveal()
}
function loaded() {
  frameLoaded = true
  initialize()
  // Older external plugins do not acknowledge init; keep their message protocol working.
  fallbackTimer = setTimeout(() => {
    if (!awaitsRender) { renderReady = true; readyToShow() }
  }, 120)
  readyToShow()
}
function send(message: Record<string, unknown>) {
  // The sandbox gives the frame an opaque origin, so targetOrigin must be '*'.
  // Replies only go to the exact embedded frame's WindowProxy.
  frame.value?.contentWindow?.postMessage({ channel: 'bshot-plugin-settings', ...message }, '*')
}
function initialize() {
  if (page.value) send({ type: 'init', values: page.value.values, secrets: page.value.secrets ?? {}, theme: document.documentElement.dataset.theme ?? 'light' })
}
async function receive(event: MessageEvent) {
  if (disposed || event.source !== frame.value?.contentWindow || event.data?.channel !== 'bshot-plugin-settings') return
  const message = event.data
  if (message.type === 'ready') { awaitsRender = message.renderReady === true; initialize(); return }
  if (message.type === 'initialized') { renderReady = true; readyToShow(); return }
  if (typeof message.requestId !== 'string' || message.requestId.length > 80) return
  if (message.type === 'models') {
    if (translation || page.value?.urlPath !== 'paddle-ocr') {
      send({ type: 'models-result', requestId: message.requestId, error: '此插件不支持语言模型管理' }); return
    }
    try {
      const result = await invoke('paddle_model_action', { action: message.action, modelId: message.modelId ?? null })
      if (!disposed) send({ type: 'models-result', requestId: message.requestId, result })
    } catch (reason) {
      if (!disposed) send({ type: 'models-result', requestId: message.requestId, error: String(reason) })
    }
    return
  }
  if (message.type !== 'save') return
  if (saving) { send({ type: 'saved', requestId: message.requestId, error: '正在保存，请稍后重试' }); return }
  saving = true
  try {
    await invoke(`save_${kind}_plugin_settings`, { values: message.values, ...(translation ? { secrets: message.secrets ?? {} } : {}) })
    page.value = await invoke<Page>(`get_${kind}_plugin_settings`)
    send({ type: 'saved', requestId: message.requestId })
  } catch (reason) { send({ type: 'saved', requestId: message.requestId, error: String(reason) }) }
  finally { saving = false }
}
async function load() {
  const current = ++generation
  clearTimeout(loadTimer); clearTimeout(fallbackTimer)
  loading.value = true; error.value = ''; url.value = ''
  frameLoaded = false; renderReady = false; awaitsRender = false
  loadTimer = setTimeout(() => {
    error.value = '插件设置加载超时，请重试。'; loading.value = false
    void reveal()
  }, 8000)
  try {
    const value = await invoke<Page>(`get_${kind}_plugin_settings`)
    if (disposed || current !== generation || error.value) return
    page.value = value
    url.value = convertFileSrc(page.value.urlPath, translation ? 'translate-settings' : 'ocr-settings')
  } catch (reason) { if (!disposed && current === generation) error.value = String(reason) }
  finally {
    if (!disposed && current === generation) {
      loading.value = false
      if (error.value) { clearTimeout(loadTimer); void reveal() }
    }
  }
}
onMounted(() => {
  window.addEventListener('message', receive)
  observer = new MutationObserver(() => send({ type: 'theme', theme: document.documentElement.dataset.theme ?? 'light' }))
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  void load()
})
onBeforeUnmount(() => { disposed = true; clearTimeout(loadTimer); clearTimeout(fallbackTimer); window.removeEventListener('message', receive); observer?.disconnect() })
</script>

<template>
  <main class="plugin-settings">
    <header><div><h1>{{ page?.name ?? '插件设置' }}</h1><p v-if="page">版本 {{ page.version }}</p></div><button class="button secondary" @click="getCurrentWindow().close()">关闭</button></header>
    <p v-if="loading" class="status" role="status">正在读取插件设置…</p>
    <div v-else-if="error" class="status" role="alert"><p>{{ error }}</p><button class="button" @click="load">重试</button></div>
    <iframe v-else ref="frame" :src="url" title="插件设置" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" @load="loaded" />
  </main>
</template>

<style scoped>
.plugin-settings{height:100%;display:flex;flex-direction:column;background:var(--surface);color:var(--text)}header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 22px;border-bottom:1px solid var(--line)}h1{font-size:17px;font-weight:600}header p{color:var(--subtle);font-size:11px;margin-top:6px}iframe{flex:1;min-height:0;width:100%;border:0}.status{padding:24px;line-height:1.8}.status button{margin-top:16px}
</style>
