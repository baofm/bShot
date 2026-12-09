<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { invoke } from '../api/invoke'

const skip = ref(false), busy = ref(false), ready = ref(false), error = ref('')
const cancelButton = ref<HTMLButtonElement>()
async function respond(action: 'cancel' | 'confirm') {
  if (busy.value || !ready.value) return
  busy.value = true; error.value = ''
  try { await invoke('pin_close_confirmation', { action, skip: action === 'confirm' && skip.value }) }
  catch (reason) { error.value = String(reason); busy.value = false }
}
function key(event: KeyboardEvent) {
  if (event.isComposing || event.repeat) return
  if (event.key === 'Escape') { event.preventDefault(); void respond('cancel') }
}
onMounted(async () => {
  addEventListener('keydown', key)
  try {
    await invoke('pin_close_confirmation', { action: 'ready' })
    ready.value = true
    await nextTick(); cancelButton.value?.focus()
  } catch (reason) { error.value = String(reason) }
})
onBeforeUnmount(() => removeEventListener('keydown', key))
</script>

<template>
  <main class="pin-close" role="alertdialog" aria-modal="true" aria-labelledby="close-title" aria-describedby="close-description">
    <h1 id="close-title">关闭这张贴图？</h1>
    <p id="close-description">关闭后，这张贴图将从桌面移除。</p>
    <label><input v-model="skip" type="checkbox" :disabled="busy || !ready" />不再提示</label>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <footer><button ref="cancelButton" :disabled="busy || !ready" @click="respond('cancel')">取消</button><button class="confirm" :disabled="busy || !ready" @click="respond('confirm')">关闭贴图</button></footer>
  </main>
</template>

<style scoped>
.pin-close{box-sizing:border-box;min-height:100%;padding:22px 24px;background:var(--surface);color:var(--text);font-size:13px;display:flex;flex-direction:column;gap:12px}
h1{margin:0;font-size:17px;font-weight:600}p{margin:0;color:var(--muted);line-height:1.5}label{display:flex;align-items:center;gap:8px;cursor:pointer}input{accent-color:var(--accent);width:15px;height:15px;margin:0}footer{display:flex;justify-content:flex-end;gap:10px;margin-top:auto;padding-top:4px}button{padding:7px 16px;border:1px solid var(--line);border-radius:6px;background:var(--surface-raised);color:var(--text);font:inherit;cursor:pointer}button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.confirm{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}.error{color:var(--danger);overflow-wrap:anywhere}button:disabled{opacity:.55;cursor:default}
</style>
