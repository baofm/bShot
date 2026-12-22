<script setup lang="ts">
import { shortcutMatches, shortcutHint } from './builtin-shortcut-runtime'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { invoke } from './api/invoke'
import { getCurrentWindow } from '@tauri-apps/api/window'
import AnnotationEditor from './screenshot/AnnotationEditor.vue'
import AnnotationToolbar from './screenshot/AnnotationToolbar.vue'
import type { PictureDocument } from './screenshot/canvas'
import type { ToolbarCommand } from './screenshot/toolbar'
import { editorZoom } from './screenshot/geometry'
interface EditorInfo { id: string; width: number; height: number; document: PictureDocument }
const info = ref<EditorInfo>(), image = shallowRef<HTMLImageElement>(), area = ref<HTMLElement>(), editor = ref<InstanceType<typeof AnnotationEditor>>()
const zoom = ref(1), busy = ref(false), notice = ref(''), failure = ref(false)
const panMode = ref(false), dragging = ref(false)
const toolbar = ref<InstanceType<typeof AnnotationToolbar>>()
const crop = computed(() => ({ x: 0, y: 0, width: info.value?.width ?? 1, height: info.value?.height ?? 1 }))
let url = '', disposed = false, dirty = false
let pan: { id: number; x: number; y: number; left: number; top: number } | undefined
async function setZoom(value: number, anchor?: { x: number; y: number }) {
  const workspace = area.value, surface = workspace?.querySelector('.annotation-surface')
  if (!workspace || !surface || busy.value || dragging.value) return
  const bounds = workspace.getBoundingClientRect(), before = surface.getBoundingClientRect()
  const point = anchor ?? { x: bounds.left + workspace.clientWidth / 2, y: bounds.top + workspace.clientHeight / 2 }
  const x = (point.x - before.left) / zoom.value, y = (point.y - before.top) / zoom.value
  zoom.value = editorZoom(value)
  await nextTick()
  if (disposed || workspace !== area.value) return
  const after = surface.getBoundingClientRect()
  workspace.scrollLeft += after.left + x * zoom.value - point.x
  workspace.scrollTop += after.top + y * zoom.value - point.y
}
function fit() { if (info.value && area.value) void setZoom(Math.min(1, (area.value.clientWidth - 64) / info.value.width, (area.value.clientHeight - 64) / info.value.height)) }
function wheel(event: WheelEvent) {
  if (event.target instanceof HTMLTextAreaElement) return
  event.preventDefault()
  if (event.deltaY) void setZoom(zoom.value * (event.deltaY < 0 ? 1.1 : 1 / 1.1), { x: event.clientX, y: event.clientY })
}
function panStart(event: PointerEvent) {
  if (busy.value || (!panMode.value && event.button !== 1) || ![0, 1].includes(event.button)) return
  event.preventDefault(); event.stopPropagation(); editor.value?.finishText()
  const workspace = area.value!
  pan = { id: event.pointerId, x: event.clientX, y: event.clientY, left: workspace.scrollLeft, top: workspace.scrollTop }
  dragging.value = true; workspace.setPointerCapture(event.pointerId)
}
function panMove(event: PointerEvent) {
  if (!pan || event.pointerId !== pan.id) return
  event.preventDefault(); event.stopPropagation()
  area.value!.scrollLeft = pan.left + pan.x - event.clientX
  area.value!.scrollTop = pan.top + pan.y - event.clientY
}
function panEnd(event: PointerEvent) {
  if (!pan || event.pointerId !== pan.id) return
  event.stopPropagation()
  if (area.value?.hasPointerCapture(event.pointerId)) area.value.releasePointerCapture(event.pointerId)
  pan = undefined; dragging.value = false
}
function command(value: ToolbarCommand) { if (value.action === 'choose' || value.action === 'variant') panMode.value = false; editor.value?.command(value) }
async function output(action: string) {
  if (!editor.value || busy.value) return
  const payload = editor.value.payload(action); busy.value = true; notice.value = ''; failure.value = false
  try {
    const result = await invoke<{ cancelled: boolean; historySaved: boolean; warning: string | null }>('output_screenshot', await payload)
    if (action === 'translate') { notice.value = '已打开翻译窗口'; return }
    if (action === 'ocr' || action === 'ocr-copy') { notice.value = action === 'ocr-copy' ? '识别文字已复制' : '已打开文字识别窗口'; return }
    if (!result.cancelled) { notice.value = result.warning || `${action === 'copy' ? '已复制图片' : action === 'pin' ? '已贴到桌面' : '图片已保存'}${result.historySaved ? '，已保存可编辑历史' : ''}`; failure.value = !!result.warning; dirty = false }
  } catch (error) { notice.value = String(error); failure.value = true } finally { busy.value = false }
}
function togglePan() {
  if (busy.value || dragging.value) return
  editor.value?.finishText()
  panMode.value = !panMode.value
}
function key(event: KeyboardEvent) {
  if (editor.value?.modalOpen) { editor.value.key(event); return }
  if (event.isComposing || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement || (event.target instanceof HTMLElement && event.target.isContentEditable)) return
  if (shortcutMatches('capture.cancel', event) && toolbar.value?.escape()) { event.preventDefault(); return }
  if (shortcutMatches('annotation.pan', event)) {
    event.preventDefault()
    if (!event.repeat) togglePan()
    return
  }
  if (editor.value?.key(event)) return
  if (shortcutMatches('capture.cancel', event)) { event.preventDefault(); void getCurrentWindow().close() }
}
function beforeUnload(event: BeforeUnloadEvent) { if (busy.value || dirty) { event.preventDefault(); event.returnValue = '' } }
onMounted(async () => {
  addEventListener('keydown', key); addEventListener('beforeunload', beforeUnload)
  try {
    const [metadata, bytes] = await Promise.all([invoke<EditorInfo>('get_screenshot_editor'), invoke<ArrayBuffer>('read_screenshot_image')])
    if (disposed) return
    info.value = metadata; url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
    const source = new Image(); source.src = url; await source.decode(); if (disposed) return
    image.value = source
    await nextTick()
    if (disposed || !area.value) return
    zoom.value = editorZoom(Math.min(1, (area.value.clientWidth - 64) / Math.max(1, metadata.width)))
  } catch (error) { notice.value = String(error); failure.value = true }
})
onBeforeUnmount(() => { disposed = true; if (url) URL.revokeObjectURL(url); removeEventListener('keydown', key); removeEventListener('beforeunload', beforeUnload) })
</script>

<template>
  <main class="shot-editor">
    <header class="editor-heading"><span>图片标注</span><small>{{ [shortcutHint('切换编辑 / 拖动','annotation.pan'), '滚轮缩放'].filter(Boolean).join(' · ') }}</small><button :aria-pressed="panMode" :disabled="busy" @click="togglePan">{{ panMode ? '拖动模式' : '编辑模式' }}</button><button @click="fit">适合窗口</button><button @click="setZoom(1)">原始大小</button><label>缩放 <input :value="zoom" type="range" min="0.05" max="5" step="0.05" aria-label="画布缩放" @input="setZoom(Number(($event.target as HTMLInputElement).value))" /></label><span>{{ Math.round(zoom * 100) }}%</span></header>
    <div class="editor-tools"><AnnotationToolbar v-if="editor" ref="toolbar" :state="editor.toolbarState" @command="command" /></div>
    <div ref="area" class="shot-workspace" :class="{panning:panMode,dragging}" :data-pan="panMode" @wheel="wheel" @pointerdown.capture="panStart" @pointermove.capture="panMove" @pointerup.capture="panEnd" @pointercancel.capture="panEnd" @lostpointercapture="panEnd" @dblclick.capture="panMode && $event.stopPropagation()" @contextmenu.prevent="editor?.escape()"><AnnotationEditor v-if="info && image" ref="editor" :image="image" :crop="crop" :scale="zoom" :initial="info.document" :busy="busy" external-toolbar @changed="dirty = true" @output="output" @cancel="getCurrentWindow().close()" /><p v-else>正在读取图片…</p></div>
    <footer><span>{{ info ? `${info.width} × ${info.height} px` : '' }}</span><div class="shot-message" :class="{ failure }" role="status">{{ notice || (panMode ? ['拖动查看长图', shortcutHint('返回编辑','annotation.pan'), '滚轮缩放'] : ['点击工具开始标注', shortcutHint('复制','capture.finish'), shortcutHint('保存','capture.save'), shortcutHint('贴图','capture.pin')]).filter(Boolean).join(' · ') }}</div></footer>
  </main>
</template>

<style scoped>
.shot-workspace.panning :deep(.annotation-editor) { pointer-events:none; }
.shot-editor { height: 100%; display: flex; flex-direction: column; background: var(--surface); color: var(--text); }.editor-heading { display: flex; align-items: center; gap: 12px; padding: 12px 16px; font-size: 12px; border-bottom: 1px solid var(--line); }.editor-heading>span:first-child { font-size: 14px; font-weight: 600; }.editor-heading small { color: var(--muted); margin-right: auto; }.editor-heading button { padding: 5px 10px; border: 1px solid var(--line); border-radius: 5px; background: transparent; color: inherit; }.editor-heading label { display: flex; align-items: center; gap: 8px; }.editor-heading input { width: 80px; }.shot-workspace { flex: 1; min-height: 0; overflow: auto; padding: 32px; background: #18202b; }.shot-workspace :deep(.annotation-editor) { width: max-content; margin: auto; }.shot-workspace :deep(.annotation-surface) { background: repeating-conic-gradient(#e5e5e5 0% 25%,white 0% 50%) 0/16px 16px; outline: 2px solid #7799bf; }.editor-tools { display:flex;justify-content:center;background:#18202b;padding:8px;z-index:5; }footer { display: flex; gap: 20px; padding: 8px 16px; font-size: 12px; color: var(--muted); }.shot-message.failure { color: var(--danger); }
</style>
<style scoped>
.editor-heading { flex-wrap: wrap; }.editor-heading button[aria-pressed=true] { color:#8ec0ff;border-color:#6389bd; }.shot-workspace.panning,.shot-workspace.panning :deep(canvas) { cursor:grab!important; }.shot-workspace.dragging,.shot-workspace.dragging :deep(canvas) { cursor:grabbing!important; }.shot-workspace { touch-action:none;overscroll-behavior:contain; }.editor-tools :deep(.annotation-toolbar) { position:relative; }
</style>
