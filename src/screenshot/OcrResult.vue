<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { invoke } from '../api/invoke'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { isMac } from '../platform'
import { Copy } from '@lucide/vue'

const loading = ref(true), text = ref(''), error = ref(''), copied = ref(false), hasResult = ref(false)
const status = computed(() => error.value || (loading.value ? '正在识别…' : copied.value ? '已复制文字' : hasResult.value ? '' : '未识别到文字'))
async function recognize() {
  loading.value = true
  error.value = ''
  try {
    text.value = await invoke<string>('recognize_screenshot')
    hasResult.value = !!text.value
  }
  catch (reason) { error.value = String(reason) }
  finally { loading.value = false }
}
async function copy() {
  try { await navigator.clipboard.writeText(text.value); copied.value = true }
  catch { error.value = `复制失败，可选中文字后按 ${isMac ? '⌘C' : 'Ctrl+C'}` }
}
async function settings() {
  try { await invoke('open_ocr_settings') }
  catch (reason) { error.value = String(reason) }
}
function key(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.isComposing) void getCurrentWindow().close()
}
onMounted(() => { window.addEventListener('keydown', key); void recognize() })
onBeforeUnmount(() => window.removeEventListener('keydown', key))
</script>
<template>
  <main class="ocr">
    <textarea v-if="hasResult" v-model="text" aria-label="识别结果" spellcheck="false" @input="copied=false;error=''" />
    <div v-else class="empty" role="status">{{ status }}</div>
    <footer>
      <button class="button" :disabled="loading" @click="settings">OCR 设置</button>
      <span role="status">{{ hasResult ? status : '' }}</span>
      <button v-if="error && !hasResult" class="button" @click="recognize">重试</button>
      <button class="button" :disabled="loading || !text" @click="copy"><Copy :size="15" />复制文字</button>
    </footer>
  </main>
</template>
<style scoped>
.ocr { height:100%; display:grid; grid-template-rows:1fr auto; gap:12px; padding:16px; background:var(--surface); }
.ocr textarea { width:100%; min-height:0; resize:none; padding:12px; border:1px solid var(--line); border-radius:6px; background:var(--surface-raised); color:var(--text); line-height:1.6; }
.empty { display:grid; place-content:center; color:var(--muted); }
footer { display:flex; gap:8px; align-items:center; justify-content:flex-end; }
footer span { flex:1; color:var(--muted); }
</style>
