<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { invoke } from '../api/invoke'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { Search, X, RotateCcw, CheckCircle2, Circle, Keyboard, Info, AlertCircle } from '@lucide/vue'
import type { AppInfo, Settings } from '../types'
import BuiltinShortcutSettings from './BuiltinShortcutSettings.vue'
import { globalShortcuts, shortcutDefaults, shortcutFromEvent, shortcutParts, type ShortcutKey } from '../shortcuts'

const props = defineProps<{ info: AppInfo; busy: boolean; builtin: boolean; error?: string }>()
const emit = defineEmits<{ change: [value: Partial<Settings>] }>()
const query = ref(''), recording = ref<ShortcutKey>(), ready = ref(false), localError = ref(''), resetConfirm = ref(false)
const pendingRow = ref<ShortcutKey>(), modifiers = ref('')
const presetConfirm = ref(false)
const transfer = ref<{ key: ShortcutKey; other: ShortcutKey; label: string; value: string }>()
const commonPreset = { captureShortcut:'Ctrl+1', clipboardShortcut:'Ctrl+2', restorePinShortcut:'Ctrl+3' } as const
function usePreset() {
  stop(); presetConfirm.value = false
  const next: Partial<Settings> = { ...commonPreset }
  for (const item of globalShortcuts) if (!(item.key in commonPreset) && Object.values(commonPreset).some(value => value.toLowerCase() === props.info.settings[item.key].toLowerCase())) next[item.key] = ''
  emit('change', next)
}
let unlisten: UnlistenFn | undefined, disposed = false, generation = 0
const matches = (...values: (string | undefined)[]) => values.join(' ').toLowerCase().includes(query.value.trim().toLowerCase())
const filtered = computed(() => globalShortcuts.filter(item => matches(item.label, item.description, props.info.settings[item.key], shortcutParts(props.info.settings[item.key]).join('+'))))
const enabledCount = computed(() => globalShortcuts.filter(item => props.info.settings[item.key]).length)
const changed = computed(() => globalShortcuts.some(item => props.info.settings[item.key] !== item.default))
const message = computed(() => localError.value || props.error)
function registeredError(key: ShortcutKey) { const value = props.info.settings[key]; return value && props.info.shortcutErrors.find(error => error.includes(value)) }
function stop() {
  generation++; recording.value = undefined; ready.value = false; modifiers.value = ''
  void invoke('set_shortcut_recording', { active: false }).catch(() => {})
}
async function start(key: ShortcutKey) {
  if (props.busy) return
  transfer.value = undefined; presetConfirm.value = false
  const token = ++generation
  recording.value = key; ready.value = false; localError.value = ''; pendingRow.value = undefined
  try { await invoke('set_shortcut_recording', { active: true }); if (!disposed && token === generation) ready.value = true }
  catch (error) { if (token === generation) { stop(); localError.value = String(error) } }
}
function change(key: ShortcutKey, value: string) {
  const duplicate = value && globalShortcuts.find(item => item.key !== key && props.info.settings[item.key].toLowerCase() === value.toLowerCase())
  pendingRow.value = key
  if (duplicate) { localError.value = ''; transfer.value = {key, other:duplicate.key, label:duplicate.label, value}; return }
  transfer.value = undefined
  localError.value = ''
  if (props.info.settings[key] !== value) emit('change', { [key]: value })
}
function record(value: string) {
  const key = recording.value
  if (!key || !ready.value || props.busy) return
  stop()
  ;(document.getElementById(key) as HTMLInputElement | null)?.blur()
  change(key, value)
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Tab') return
  event.preventDefault(); event.stopPropagation()
  if (event.key === 'Escape') { stop(); (event.target as HTMLInputElement).blur(); return }
  if (!ready.value) return
  if (!event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && ['Backspace', 'Delete'].includes(event.key)) { record(''); return }
  modifiers.value = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Win'].filter(Boolean).join(' + ')
  try { const value = shortcutFromEvent(event); if (value) record(value) }
  catch (error) { localError.value = (error as Error).message; pendingRow.value = recording.value }
}
function restore() { stop(); localError.value = ''; pendingRow.value = undefined; resetConfirm.value = false; emit('change', shortcutDefaults) }
watch(() => props.builtin, () => { stop(); query.value = ''; localError.value = ''; resetConfirm.value = false })
onMounted(async () => {
  window.addEventListener('blur', stop)
  const listener = await listen<string>('shortcut-recorded', event => record(event.payload))
  if (disposed) listener(); else unlisten = listener
})
onBeforeUnmount(() => { disposed = true; stop(); unlisten?.(); window.removeEventListener('blur', stop) })
</script>

<template>
  <BuiltinShortcutSettings v-if="builtin" :info="info" :busy="busy" :error="error" @change="emit('change', $event)" />
  <section v-else class="shortcut-page">
    <div class="page-heading"><div><h1>快捷键 / 动作</h1><p>点击按键框直接录入，修改后自动保存并立即生效。</p></div><button class="button" :disabled="busy" @click="stop(); presetConfirm = !presetConfirm">使用常用预设</button></div>
    <div v-if="presetConfirm" class="reset-confirm" role="alertdialog" aria-label="应用常用快捷键预设"><p>开始截图设为 Ctrl+1，剪贴板贴图设为 Ctrl+2，恢复最近贴图设为 Ctrl+3。将覆盖这三项，并清除其他全局动作占用的同组按键。</p><div><button class="button" @click="presetConfirm=false">取消</button><button class="button confirm" :disabled="busy" @click="usePreset">应用预设</button></div></div>
    <div v-if="transfer" class="reset-confirm" role="alertdialog" aria-label="全局快捷键冲突"><p>“{{shortcutParts(transfer.value).join(' + ')}}”已用于“{{transfer.label}}”。是否清除原绑定并转移到当前动作？</p><div><button class="button" @click="transfer=undefined">取消</button><button class="button confirm" :disabled="busy" @click="emit('change', {[transfer.other]:'', [transfer.key]:transfer.value}); transfer=undefined">转移按键</button></div></div>
    <div class="shortcut-topline"><label class="shortcut-search"><Search :size="15" /><input v-model="query" type="search" aria-label="搜索动作或快捷键" placeholder="搜索动作或快捷键…" /><button v-if="query" aria-label="清除搜索" @click="query = ''"><X :size="14" /></button></label><span class="shortcut-count">{{ enabledCount }} / {{ globalShortcuts.length }} 已设置</span></div>
    <div v-if="message" class="inline-error" role="alert"><AlertCircle :size="15" />{{ message }}</div>
      <div class="shortcut-table">
        <div class="shortcut-table-head"><span>动作</span><span>全局快捷键</span><span /></div>
        <div v-for="item in filtered" :key="item.key" class="shortcut-row" :class="{ 'row-recording': recording === item.key, 'row-error': pendingRow === item.key && message || registeredError(item.key) }">
          <div class="action-copy"><label :for="item.key">{{ item.label }}</label><p>{{ item.description }}</p></div>
          <div class="shortcut-field" :class="{ recording: recording === item.key }">
            <AlertCircle v-if="registeredError(item.key)" :size="14" class="status-error" :title="String(registeredError(item.key))" />
            <Keyboard v-else-if="recording === item.key" :size="14" /><CheckCircle2 v-else-if="info.settings[item.key]" :size="14" class="status-active" /><Circle v-else :size="13" class="status-unset" />
            <input :id="item.key" :aria-label="`${item.label}快捷键`" :title="info.settings[item.key] ? shortcutParts(info.settings[item.key]).join(' + ') : '点击设置快捷键'" :value="recording === item.key ? modifiers : shortcutParts(info.settings[item.key]).join(' + ')" :placeholder="recording === item.key ? (ready ? '请按下快捷键…' : '准备录入…') : '点击设置'" readonly :disabled="busy" @focus="start(item.key)" @blur="stop" @keydown="keydown" @keyup="modifiers = ''" />
            <button :aria-label="`清除${item.label}快捷键`" title="清除快捷键" :disabled="busy || !info.settings[item.key]" @click="change(item.key, '')"><X :size="13" /></button>
          </div>
          <button class="reset-shortcut" :aria-label="`恢复${item.label}默认快捷键`" :title="item.default ? `恢复默认：${shortcutParts(item.default).join(' + ')}` : '默认不设置快捷键'" :disabled="busy || info.settings[item.key] === item.default" @click="change(item.key, item.default)"><RotateCcw :size="15" /></button>
        </div>
        <div v-if="!filtered.length" class="empty-search">没有匹配的动作，试试其他关键词。</div>
      </div>
      <div class="shortcut-help"><Info :size="15" /><p>全局快捷键在其他应用中也可使用。录入时按 <kbd>Esc</kbd> 取消，按 <kbd>Delete</kbd> 或 <kbd>Backspace</kbd> 清除；动作间按键冲突可取消或转移。</p></div>
      <div class="shortcut-footer"><span>未设置的动作不占用按键</span><button class="button" :disabled="busy || !changed" @click="resetConfirm = !resetConfirm"><RotateCcw :size="14" />恢复全部默认</button></div>
      <div v-if="resetConfirm" class="reset-confirm" role="group" aria-label="确认恢复默认快捷键"><p>将恢复截图、截图并贴图、剪贴板贴图和关闭全部贴图的默认组合键，并清空其余动作的快捷键。</p><div><button class="button" @click="resetConfirm = false">取消</button><button class="button confirm" :disabled="busy" @click="restore">确认恢复</button></div></div>
  </section>
</template>

<style scoped>
kbd { padding:4px 7px; border:1px solid var(--line); border-bottom-width:2px; border-radius:4px; background:var(--surface); color:var(--muted); font-family:inherit; font-size:10px; white-space:nowrap; }
.shortcut-topline { display:flex; align-items:center; gap:16px; margin-bottom:18px; }.shortcut-search { display:flex; align-items:center; gap:9px; width:290px; min-width:0; padding:9px 11px; border:1px solid var(--line); border-radius:7px; background:var(--surface-raised); color:var(--subtle); }.shortcut-search:focus-within { border-color:var(--accent); }.shortcut-search input { border:0; outline:0; background:transparent; width:100%; color:var(--text); font-size:12px; }.shortcut-search input::-webkit-search-cancel-button { display:none; }.shortcut-search button { padding:0; display:flex; }.shortcut-count { margin-left:auto; font-size:11px; color:var(--subtle); white-space:nowrap; }.shortcut-table { border:1px solid var(--line-soft); border-radius:9px; background:var(--surface-raised); overflow:hidden; }.shortcut-table-head,.shortcut-row { display:grid; grid-template-columns:minmax(0,1fr) 220px 28px; align-items:center; gap:12px; padding:0 16px; }.shortcut-table-head { color:var(--subtle); background:var(--surface-inset); font-size:10px; height:35px; }.shortcut-row { min-height:67px; padding-top:10px; padding-bottom:10px; border-top:1px solid var(--line-soft); }.row-recording { background:var(--accent-soft); }.action-copy { min-width:0; }.action-copy label,.action-copy>span { font-size:12px; font-weight:500; }.action-copy label { cursor:pointer; }.action-copy p { color:var(--subtle); font-size:10px; line-height:1.65; margin-top:4px; }.shortcut-field { display:flex; align-items:center; gap:7px; height:33px; padding:0 8px; border:2px solid var(--line); border-radius:5px; color:var(--accent); background:var(--surface); }.shortcut-field.recording { border-color:var(--accent); background:var(--surface-raised);  }.shortcut-field input { background:transparent; border:0; outline:none; width:100%; text-align:center; color:var(--text); font-size:11px; padding:4px 0; }.shortcut-field input::placeholder { color:var(--subtle); }.shortcut-field button { padding:2px; display:flex; border-radius:3px; color:var(--subtle); }.shortcut-field button:hover:enabled { color:var(--danger); background:var(--surface-hover); }.shortcut-field button:disabled { opacity:.22; }.status-active { color:var(--accent); }.status-unset { color:var(--subtle); opacity:.45; }.status-error,.row-error .shortcut-field { color:var(--danger); border-color:var(--danger); }.reset-shortcut { display:flex; align-items:center; justify-content:center; width:28px; height:28px; border-radius:5px; color:var(--subtle); }.reset-shortcut:hover:enabled { color:var(--accent); background:var(--accent-soft); }.reset-shortcut:disabled { opacity:.24; }.shortcut-help { display:flex; gap:9px; align-items:flex-start; margin-top:16px; color:var(--subtle); }.shortcut-help svg { margin-top:2px; }.shortcut-help p { font-size:11px; line-height:1.9; }.shortcut-help kbd { font-size:10px; padding:1px 4px; }.shortcut-footer { display:flex; justify-content:space-between; align-items:center; gap:12px; margin-top:23px; padding-top:17px; border-top:1px solid var(--line-soft); color:var(--subtle); font-size:10px; }.reset-confirm { border:1px solid var(--line); border-radius:8px; padding:14px; margin-top:12px; background:var(--surface-raised); font-size:12px; line-height:1.8; }.reset-confirm>div { display:flex; justify-content:flex-end; gap:8px; margin-top:10px; }.confirm { color:#fff; background:var(--accent); }.inline-error { display:flex; gap:9px; align-items:center; }.empty-search { padding:40px 16px; text-align:center; color:var(--subtle); font-size:12px; }
@media(max-width:800px) { .shortcut-table-head,.shortcut-row { grid-template-columns:minmax(0,1fr) 190px 24px; gap:8px; padding-left:12px; padding-right:12px; }.action-copy p { font-size:10px; }.shortcut-search { width:245px; } }
</style>
