<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { invoke } from '../api/invoke'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { Search, X, RotateCcw, Keyboard, Info, AlertCircle } from '@lucide/vue'
import type { AppInfo, Settings } from '../types'
import { globalShortcuts, shortcutParts } from '../shortcuts'
import { builtinActions, builtinGroups, builtinById, bindings, conflict, bindingConflicts, transferBinding, localShortcutFromEvent, modifierKeys, modifierOnly, eventKey, type BuiltinOverrides } from '../builtin-shortcuts'

const props = defineProps<{ info: AppInfo; busy: boolean; error?: string }>()
const emit = defineEmits<{ change: [value: Partial<Settings>] }>()
const query = ref(''), group = ref('capture'), localError = ref(''), resetConfirm = ref(false)
const recording = ref<string>(), ready = ref(false), modifiers = ref('')
const transfer = ref<{ next: BuiltinOverrides; names: string[]; value: string }>()
let unlisten: UnlistenFn | undefined, disposed = false, generation = 0, heldModifiers = '', modifierTimer = 0
const overrides = computed(() => props.info.settings.builtinShortcuts ?? {})
const rows = computed(() => {
  const search = query.value.trim().toLowerCase()
  return builtinActions.filter(item => search
    ? [item.action, item.note, ...bindings(item.id, overrides.value).flatMap(key => [key, shortcutParts(key).join('+')])].join(' ').toLowerCase().includes(search)
    : item.group === group.value)
})
const message = computed(() => localError.value || props.error)
const mixed = computed(() => props.info.settings.builtinNumpadMixed ?? true)
const changed = computed(() => Object.keys(overrides.value).length > 0 || !mixed.value)
const label = (value: string) => shortcutParts(value).join(' + ')
const inputId = (id: string) => `builtin-${id}`
const isRecording = (id: string) => recording.value === id
function stop() {
  clearTimeout(modifierTimer)
  generation++; recording.value = undefined; ready.value = false; modifiers.value = ''; heldModifiers = ''
  void invoke('set_shortcut_recording', { active: false }).catch(() => {})
}
async function start(id: string) {
  if (props.busy) return
  const token = ++generation
  recording.value = id; ready.value = false; localError.value = ''; modifiers.value = ''; heldModifiers = ''; transfer.value = undefined
  try { await invoke('set_shortcut_recording', { active: true }); if (!disposed && token === generation) ready.value = true }
  catch (error) { if (token === generation) { stop(); localError.value = String(error) } }
}
function save(next: BuiltinOverrides, numpadMixed = mixed.value) {
  const error = conflict(next, globalShortcuts.map(item => ({ label: item.label, value: props.info.settings[item.key] })), overrides.value, numpadMixed)
  if (error) { localError.value = error; return }
  localError.value = ''; transfer.value = undefined; emit('change', { builtinShortcuts: next, builtinNumpadMixed: numpadMixed })
}
function change(id: string, value?: string) {
  const keys = value === undefined ? [] : [value]
  const next = { ...overrides.value, [id]: keys }
  const action = builtinById.get(id)!
  if (!action.inherit && JSON.stringify(keys) === JSON.stringify(action.keys)) delete next[id]
  if (value) {
    const affected = [action, ...builtinActions.filter(item => item.inherit === id && overrides.value[item.id] === undefined)]
    const names = new Set<string>()
    let resolved = { ...next }
    for (const changed of affected) for (const key of bindings(changed.id, next)) {
      bindingConflicts(changed.id, key, resolved, mixed.value).forEach(item => names.add(item.action))
      resolved = transferBinding(changed.id, key, resolved, mixed.value)
    }
    if (names.size) { localError.value = ''; transfer.value = { next: resolved, names: [...names], value }; return }
  }
  save(next)
}
function acceptTransfer() { if (transfer.value) save(transfer.value.next) }
function mixChanged(event: Event) {
  const input = event.target as HTMLInputElement
  save(overrides.value, input.checked)
  input.checked = mixed.value
}
watch(transfer, async value => { if (value) { await nextTick(); document.querySelector('.shortcut-conflict')?.scrollIntoView({block:'nearest'}); document.querySelector<HTMLButtonElement>('.shortcut-conflict button')?.focus() } })
function record(value: string) {
  const target = recording.value
  if (!target || !ready.value || props.busy) return
  const kind = builtinById.get(target)!.kind
  if (kind === 'wheel' && !value.endsWith('Wheel')) return
  stop(); document.getElementById(inputId(target))?.blur()
  change(target, value)
}
function keydown(event: KeyboardEvent) {
  event.preventDefault(); event.stopPropagation()
  if (!ready.value) return
  heldModifiers = modifierKeys(event).join('+'); modifiers.value = label(heldModifiers)
  const value = localShortcutFromEvent(event)
  if (value) record(value)
}
function keyup(event: KeyboardEvent) {
  event.preventDefault(); event.stopPropagation()
  if (!modifierOnly(eventKey(event))) { heldModifiers = ''; clearTimeout(modifierTimer); return }
  if (recording.value && builtinById.get(recording.value)!.kind !== 'wheel' && heldModifiers) {
    const value = heldModifiers, token = generation
    heldModifiers = ''
    // Registered OS chords arrive through IPC; give that event priority over
    // modifier releases when Windows has consumed the main key's keydown.
    modifierTimer = window.setTimeout(() => { if (generation === token) record(value) }, 100)
  }
  modifiers.value = ''
}
function wheel(event: WheelEvent) {
  if (recording.value && builtinById.get(recording.value)!.kind === 'wheel') {
    event.preventDefault(); record([...modifierKeys(event), 'Wheel'].join('+'))
  }
}
function restore(id?: string) {
  stop(); resetConfirm.value = false
  const next = id ? { ...overrides.value } : {}
  if (id) delete next[id]
  save(next, id ? mixed.value : true)
}
watch(group, () => { stop(); transfer.value = undefined })
watch(() => props.info.settings, () => { transfer.value = undefined })
onMounted(async () => {
  window.addEventListener('blur', stop)
  const listener = await listen<string>('shortcut-recorded', event => record(event.payload))
  if (disposed) listener(); else unlisten = listener
})
onBeforeUnmount(() => { disposed = true; stop(); unlisten?.(); window.removeEventListener('blur', stop) })
</script>

<template>
  <section class="shortcut-page">
    <div class="page-heading"><div><h1>内置快捷键</h1><p>点击按键框录入，修改后自动保存并立即生效。</p></div></div>
    <div class="shortcut-topline"><label class="shortcut-search"><Search :size="15" /><input v-model="query" type="search" aria-label="搜索内置快捷键" placeholder="搜索动作或快捷键…" /><button v-if="query" aria-label="清除搜索" @click="query = ''"><X :size="14" /></button></label><span class="shortcut-count">{{ rows.length }} 项操作</span></div>
    <div v-if="message" class="inline-error" role="alert"><AlertCircle :size="15" />{{ message }}</div>
    <div v-if="transfer" class="reset-confirm shortcut-conflict" role="alertdialog" aria-label="快捷键冲突"><p>“{{ label(transfer.value) }}”已用于：{{ transfer.names.join('、') }}。是否清除这些绑定，将按键用于当前操作？</p><div><button class="button" @click="transfer = undefined">取消</button><button class="button confirm" :disabled="busy" @click="acceptTransfer">转移按键</button></div></div>
    <div class="shortcut-tabs" role="tablist" aria-label="内置快捷键场景"><button v-for="tab in builtinGroups" :id="`tab-${tab.id}`" :key="tab.id" role="tab" :aria-selected="group === tab.id" aria-controls="builtin-shortcuts" :class="{ active: group === tab.id }" @click="group = tab.id; query = ''">{{ tab.label }}</button></div>
    <div id="builtin-shortcuts" class="builtin-table" role="tabpanel" :aria-labelledby="`tab-${group}`">
      <div class="builtin-head"><span>操作</span><span>快捷键</span><span /></div>
      <div v-for="row in rows" :key="row.id" class="builtin-row" :data-action="row.id" :class="{ 'row-recording': isRecording(row.id) }">
        <div class="action-copy"><label :for="inputId(row.id)" :class="{ modified: overrides[row.id] !== undefined }">{{ row.action }}</label><small v-if="query" class="context-label">{{ builtinGroups.find(tab => tab.id === row.group)?.label }}</small><p v-if="row.note">{{ row.note }}</p><p v-if="row.inherit">{{ overrides[row.id] === undefined ? `跟随“${builtinById.get(row.inherit)?.action}”；可单独改键` : '已单独设置，恢复默认后继续跟随' }}</p><p v-if="row.kind === 'drag'">按住按键并拖动鼠标</p><p v-if="row.kind === 'wheel'">录入时滚动鼠标滚轮，可搭配修饰键</p></div>
        <div class="shortcut-field" :class="{ recording: isRecording(row.id) }">
          <Keyboard :size="14" />
          <input :id="inputId(row.id)" :aria-label="`${row.action}快捷键`" :value="isRecording(row.id) ? modifiers : label(bindings(row.id, overrides)[0] ?? '')" :placeholder="isRecording(row.id) ? (ready ? (row.kind === 'wheel' ? '请滚动滚轮…' : '请按下快捷键…') : '准备录入…') : '点击设置'" readonly :disabled="busy" @focus="start(row.id)" @blur="stop" @keydown="keydown" @keyup="keyup" @wheel="wheel" />
          <button v-if="isRecording(row.id)" aria-label="取消录入" title="取消录入（保留原按键）" @mousedown.prevent @click="stop(); ($event.currentTarget as HTMLElement).closest('.shortcut-field')?.querySelector('input')?.blur()"><X :size="13" /></button>
          <button v-else :aria-label="`清除${row.action}快捷键`" title="清除此按键" :disabled="busy || !bindings(row.id, overrides)[0]" @click="change(row.id)"><X :size="13" /></button>
        </div>
        <button class="reset-shortcut" :aria-label="`恢复${row.action}默认快捷键`" :title="`恢复默认：${row.keys.map(label).join(' / ')}`" :disabled="busy || !overrides[row.id]" @click="restore(row.id)"><RotateCcw :size="15" /></button>
      </div>
      <div v-if="!rows.length" class="empty-search">没有匹配的操作，试试“复制”“缩放”或按键名称。</div>
    </div>
    <label class="keypad-setting"><input type="checkbox" :checked="mixed" :disabled="busy" aria-label="混用小键盘和主键盘" @change="mixChanged" />混用小键盘和主键盘<span>数字、回车与对应符号可混用；关闭后可分别绑定</span></label>
    <div class="shortcut-help"><Info :size="15" /><p>仅在对应场景生效，输入文字时优先使用文本编辑按键。每项可设置一组按键，清除可禁用此动作的快捷键。Esc、Tab、Delete 也可录入；点击录入框右侧 × 取消录入。</p></div>
    <div class="shortcut-footer"><span>冲突时可取消或转移按键</span><button class="button" :disabled="busy || !changed" @click="resetConfirm = !resetConfirm"><RotateCcw :size="14" />恢复全部默认</button></div>
    <div v-if="resetConfirm" class="reset-confirm" role="group" aria-label="确认恢复默认内置快捷键"><p>将恢复截图、标注、贴图和长截图的全部默认按键。</p><div><button class="button" @click="resetConfirm = false">取消</button><button class="button confirm" :disabled="busy" @click="restore()">确认恢复</button></div></div>
  </section>
</template>

<style scoped>
.action-copy label.modified { font-weight:700; color:var(--accent); }.keypad-setting { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-top:18px; font-size:12px; }.keypad-setting span { font-size:10px; color:var(--subtle); }
.shortcut-topline { display:flex; align-items:center; gap:16px; margin-bottom:18px; }
.shortcut-search { display:flex; align-items:center; gap:9px; width:290px; min-width:0; padding:9px 11px; border:1px solid var(--line); border-radius:7px; background:var(--surface-raised); color:var(--subtle); }
.shortcut-search:focus-within { border-color:var(--accent); }.shortcut-search input { border:0; outline:0; background:transparent; width:100%; color:var(--text); font-size:12px; }.shortcut-search input::-webkit-search-cancel-button { display:none; }.shortcut-search button { padding:0; display:flex; }
.shortcut-count { margin-left:auto; font-size:11px; color:var(--subtle); white-space:nowrap; }
.builtin-table { border:1px solid var(--line-soft); border-radius:9px; background:var(--surface-raised); overflow:hidden; }
.builtin-head,.builtin-row { display:grid; grid-template-columns:minmax(0,1fr) 210px 28px; align-items:center; gap:12px; padding:0 16px; }
.builtin-head { color:var(--subtle); background:var(--surface-inset); font-size:10px; height:35px; }
.builtin-row { min-height:67px; padding-top:12px; padding-bottom:12px; border-top:1px solid var(--line-soft); }.row-recording { background:var(--accent-soft); }
.action-copy { min-width:0; }.action-copy label { font-size:12px; font-weight:500; cursor:pointer; }.action-copy p { color:var(--subtle); font-size:10px; line-height:1.65; margin-top:4px; }
.shortcut-field { display:flex; align-items:center; gap:7px; height:32px; padding:0 8px; border:2px solid var(--line); border-radius:5px; color:var(--accent); background:var(--surface); }.shortcut-field.recording { border-color:var(--accent); background:var(--surface-raised); }
.shortcut-field input { background:transparent; border:0; outline:none; width:100%; min-width:0; text-align:center; color:var(--text); font-size:11px; padding:4px 0; }.shortcut-field input::placeholder { color:var(--subtle); }.shortcut-field button { padding:2px; display:flex; border-radius:3px; color:var(--subtle); }.shortcut-field button:hover:enabled { color:var(--danger); background:var(--surface-hover); }.shortcut-field button:disabled { opacity:.22; }
.reset-shortcut { display:flex; align-items:center; justify-content:center; width:28px; height:28px; border-radius:5px; color:var(--subtle); }.reset-shortcut:hover:enabled { color:var(--accent); background:var(--accent-soft); }.reset-shortcut:disabled { opacity:.24; }
.shortcut-help { display:flex; gap:9px; align-items:flex-start; margin-top:16px; color:var(--subtle); }.shortcut-help svg { margin-top:2px; flex-shrink:0; }.shortcut-help p { font-size:11px; line-height:1.9; }
.shortcut-footer { display:flex; justify-content:space-between; align-items:center; gap:12px; margin-top:23px; padding-top:17px; border-top:1px solid var(--line-soft); color:var(--subtle); font-size:10px; }.reset-confirm { border:1px solid var(--line); border-radius:8px; padding:14px; margin-top:12px; background:var(--surface-raised); font-size:12px; line-height:1.8; }.reset-confirm>div { display:flex; justify-content:flex-end; gap:8px; margin-top:10px; }.confirm { color:#fff; background:var(--accent); }.inline-error { display:flex; gap:9px; align-items:center; }
.shortcut-tabs { display:flex; gap:23px; border-bottom:1px solid var(--line); margin-bottom:16px; }.shortcut-tabs button { position:relative; padding:0 3px 12px; color:var(--muted); font-size:12px; }.shortcut-tabs button.active { color:var(--accent); font-weight:600; }.shortcut-tabs button.active::after { content:''; position:absolute; height:2px; border-radius:2px; background:var(--accent); left:0; right:0; bottom:-1px; }
.context-label { display:inline-block; margin-left:8px; padding:2px 5px; color:var(--accent); background:var(--accent-soft); border-radius:3px; font-size:9px; }.empty-search { padding:40px 16px; text-align:center; color:var(--subtle); font-size:12px; }
@media(max-width:800px) { .builtin-head,.builtin-row { grid-template-columns:minmax(0,1fr) 180px 24px; gap:8px; padding-left:12px; padding-right:12px; }.shortcut-search { width:245px; } }
</style>
