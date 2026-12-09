<script setup lang="ts">
import { computed, ref } from 'vue'
import { RefreshCw, Scan, Video } from '@lucide/vue'
import type { Appearance } from './appearance'
import type { Rect } from './geometry'
import { shortcutTitle } from '../builtin-shortcut-runtime'
const props = defineProps<{ appearance: Appearance; rect: Rect; display: Rect; scale: number; busy: boolean; refreshing: boolean; toolbar?: Rect }>()
const emit = defineEmits<{ change: [value: Appearance]; refresh: []; record: [] }>()
const panel = ref(false)
const radiusLimit = computed(() => Math.min(4096, Math.floor(Math.min(props.rect.width, props.rect.height) / 2)))
const buttonSize = 36, buttonGap = 8, buttonCount = 3, sideGap = 12, edgeGap = 8
const toolsSize = { width: buttonSize, height: buttonCount * buttonSize + (buttonCount - 1) * buttonGap }
function intersects(a: Rect, b: Rect) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}
function clamp(value: number, min: number, max: number) { return Math.max(min, Math.min(max, value)) }
const position = computed(() => {
  const d = props.display, r = props.rect
  const selection = { x: r.x / props.scale, y: r.y / props.scale, width: r.width / props.scale, height: r.height / props.scale }
  const displayRight = d.x + d.width, displayBottom = d.y + d.height
  // Include breathing room around the editor, including its expanded options row.
  const t = props.toolbar
  const toolbar = t && { x: t.x - edgeGap, y: t.y - edgeGap, width: t.width + edgeGap * 2, height: t.height + edgeGap * 2 }
  function place(x: number, y: number) {
    return { x: clamp(x, d.x + edgeGap, displayRight - toolsSize.width - edgeGap), y: clamp(y, d.y + edgeGap, displayBottom - toolsSize.height - edgeGap), ...toolsSize }
  }
  // Keep one column: try the right side, then the left, shifting past the editor.
  const sides = [selection.x + selection.width + sideGap, selection.x - sideGap - toolsSize.width]
  const ys = toolbar ? [selection.y, toolbar.y - toolsSize.height, toolbar.y + toolbar.height] : [selection.y]
  const adjacent = sides.filter(x => x >= d.x + edgeGap && x + toolsSize.width <= displayRight - edgeGap)
    .flatMap(x => ys.map(y => place(x, y)))
  const ends = [selection.y - toolsSize.height - sideGap, selection.y + selection.height + sideGap]
    .map(y => place(selection.x + selection.width - toolsSize.width, y))
  const shifted = sides.flatMap(x => ys.map(y => place(x, y)))
  const candidates = [...adjacent, ...ends, ...shifted]
  const clearOfToolbar = (p: Rect) => !toolbar || !intersects(p, toolbar)
  const outside = candidates.find(p => !intersects(p, selection) && clearOfToolbar(p))
  if (outside) return outside
  // Full-screen selections have no outside space; keep every control reachable.
  const fallback = sides.map(x => place(x, selection.y))
  return [...fallback, ...candidates].find(clearOfToolbar) ?? fallback[0]!
})
const panelPosition = computed(() => {
  const d = props.display, {x,y,width} = position.value, panelWidth = 224, panelHeight = 150
  const right = x + width + sideGap, left = x - panelWidth - sideGap
  const onLeft = x + width <= props.rect.x / props.scale
  const candidates = onLeft ? [left, right] : [right, left]
  const panelX = candidates.find(x => x >= d.x + edgeGap && x + panelWidth <= d.x + d.width - edgeGap) ?? candidates[0]!
  return { left: `${clamp(panelX, d.x + edgeGap, d.x + d.width - panelWidth - edgeGap)}px`, top: `${clamp(y, d.y + edgeGap, d.y + d.height - panelHeight - edgeGap)}px` }
})
function radius(value: number) { emit('change', {...props.appearance, radius: Math.max(0,Math.min(radiusLimit.value,Math.round(value)||0))}) }
function escape() { if (!panel.value) return false; panel.value = false; return true }
defineExpose({ escape })
</script>

<template>
  <aside class="selection-tools" aria-label="选区外观与刷新" :style="{left:position.x+'px',top:position.y+'px'}" @pointerdown.stop @pointermove.stop @pointerup.stop @wheel.stop @dblclick.stop @contextmenu.prevent.stop="panel=false">
    <button aria-label="圆角截图" title="圆角截图" :aria-expanded="panel" :class="{active:appearance.radius>0}" :disabled="busy" @click="panel=!panel"><Scan :size="18" /></button>
    <button aria-label="刷新截图" :title="shortcutTitle('刷新截图，保留选区和标注','capture.refresh')" :disabled="busy" @click="emit('refresh')"><RefreshCw :size="18" :class="{spinning:refreshing}" /></button>
    <button aria-label="录制此区域" :title="shortcutTitle('录制此区域','capture.record')" :disabled="busy" @click="emit('record')"><Video :size="18" /></button>
    <div v-if="panel" class="selection-tools-panel" :style="panelPosition">
      <header><strong>圆角截图</strong><button :disabled="busy" @click="radius(0)">重置</button></header>
      <label>圆角半径 <span>{{ Math.min(appearance.radius,radiusLimit) }} px</span></label>
      <input type="range" aria-label="截图圆角半径" min="0" :max="radiusLimit" step="1" :value="Math.min(appearance.radius,radiusLimit)" :disabled="busy" @input="radius(Number(($event.target as HTMLInputElement).value))" />
      <small>圆角外透明，复制、保存和贴图均生效</small>
    </div>
  </aside>
</template>

<style scoped>
.selection-tools { position:fixed;z-index:20;display:flex;flex-direction:column;gap:8px;cursor:default; }
.selection-tools>button { display:grid;place-items:center;width:36px;height:36px;padding:0;border:2px solid #c1d5ec;border-radius:50%;background:#f8fbff;color:#406181;cursor:pointer; }
.selection-tools>button:hover,.selection-tools>button.active,.selection-tools>button[aria-expanded=true] { color:#1671df;border-color:#76b0f7;background:#e9f3ff; }
.selection-tools button:disabled { opacity:.55;cursor:wait; }.selection-tools button:focus-visible { outline:2px solid #5ca3ff;outline-offset:2px; }
.selection-tools-panel { position:fixed;box-sizing:border-box;width:224px;padding:14px;border:2px solid #c1d5ec;border-radius:12px;background:#f8fbff;color:#284766;font-size:12px; }
.selection-tools-panel header { display:flex;align-items:center;justify-content:space-between;margin-bottom:16px; }.selection-tools-panel header strong { font-size:13px; }
.selection-tools-panel header button { padding:0;border:0;background:none;color:#1671df;font-size:12px;cursor:pointer; }
.selection-tools-panel>label { display:flex;justify-content:space-between; }.selection-tools-panel input[type=range] { width:100%;margin:10px 0;accent-color:#2586ee; }
.selection-tools-panel small { font-size:10px;color:#6b829b;white-space:nowrap; }
.spinning { animation:spin .8s linear infinite; }@keyframes spin { to {transform:rotate(360deg)} }
:global([data-theme=dark] .selection-tools>button),:global([data-theme=dark] .selection-tools-panel) { background:#202e40;border-color:#3b526e;color:#d6e7ff; }
:global([data-theme=dark] .selection-tools>button:hover),:global([data-theme=dark] .selection-tools>button.active),:global([data-theme=dark] .selection-tools>button[aria-expanded=true]) { background:#263e5c;color:#8ac1ff;border-color:#568bcc; }
:global([data-theme=dark] .selection-tools-panel header button) { color:#8ac1ff; }:global([data-theme=dark] .selection-tools-panel small) { color:#9db0c8; }
</style>
