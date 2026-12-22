<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { invoke } from './api/invoke'
import AnnotationEditor from './screenshot/AnnotationEditor.vue'
import LongScreenshot from './screenshot/LongScreenshot.vue'
import { contain, resize, nudge, displayAt, type Rect, type Point } from './screenshot/geometry'
import { HoverDetection } from './screenshot/hover-detection'
import { PointerEntryState } from './screenshot/pointer-entry'
import { withFrozenPixels } from './screenshot/frozen-pixels'
import { isMac } from './platform'
import SelectionTools from './screenshot/SelectionTools.vue'
import { defaultAppearance } from './screenshot/appearance'
import { outputPayload } from './screenshot/outputPayload'
import { captureOutputAction, resolveQuickSelection } from './screenshot/quick-output'
import { loadWatermarkPreferences } from './screenshot/watermark'
import { localShortcutFromEvent, modifierKeys } from './builtin-shortcuts'
import { shortcutMatches, shortcutDirection, shortcutHint, gestureMatches, heldShortcut, matchedBinding, modifierTap } from './builtin-shortcut-runtime'

interface ScreenInfo { capabilities: { recording: boolean; longScreenshot: boolean }; origin: [number, number]; cursor: [number, number]; pointerDown?: boolean; scale: number; width: number; height: number; targets: [number, number, number, number][]; displays: [number, number, number, number][]; windowSnapping: boolean; borderWidth: number }
const params = new URLSearchParams(location.search), id = params.get('request')!, defaultAction = params.get('action') ?? 'copy'
const recordOnRelease = params.get('mode') === 'frozen-record'
const pinOnRelease = params.get('mode') === 'frozen-pin' || recordOnRelease
const info = ref<ScreenInfo>(), image = shallowRef<HTMLCanvasElement>(), editor = ref<InstanceType<typeof AnnotationEditor>>()
const error = ref(''), busy = ref(false), ready = ref(false), rect = ref<Rect>(), hover = ref<Rect>(), pointer = ref<Point>({ x: 0, y: 0 })
const alt = ref(false), snapping = ref(true), selecting = ref(false), detectElements = ref(true)
const loupe = ref<HTMLCanvasElement>(), pixelColor = ref(''), notice = ref('')
const scrolling = ref(false), horizontal = ref(false)
const appearance = ref(defaultAppearance()), refreshing = ref(false), selectionTools = ref<InstanceType<typeof SelectionTools>>()
const locked = computed(() => busy.value || refreshing.value)
const scrollDisplays = computed(() => (info.value?.displays ?? []).map(([x,y,width,height]) => ({x:(x-info.value!.origin[0])/scale.value,y:(y-info.value!.origin[1])/scale.value,width:width/scale.value,height:height/scale.value})))
const hoverDetection = new HoverDetection(async p => {
  const screen = info.value!
  const values = await invoke<[number,number,number,number][]>('detect_screenshot_control', { id, point: [p.x + screen.origin[0], p.y + screen.origin[1]] })
  return values.map(([x,y,width,height]) => ({ x: x-screen.origin[0], y: y-screen.origin[1], width, height }))
}, value => { hover.value = value })
const viewportScale = ref(window.devicePixelRatio)
const scale = computed(() => isMac ? info.value?.scale ?? viewportScale.value : viewportScale.value)
let stopDprWatch: (() => void) | undefined
function watchDevicePixelRatio() {
  stopDprWatch?.()
  stopDprWatch = undefined
  if (typeof matchMedia !== 'function') return
  const media = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
  const onChange = () => {
    viewportScale.value = window.devicePixelRatio
    watchDevicePixelRatio()
  }
  media.addEventListener('change', onChange, { once: true })
  stopDprWatch = () => media.removeEventListener('change', onChange)
}
function syncViewportScale() {
  if (viewportScale.value !== window.devicePixelRatio) {
    viewportScale.value = window.devicePixelRatio
    watchDevicePixelRatio()
  }
}
const backgroundStyle = computed(() => info.value ? { width: `${info.value.width / scale.value}px`, height: `${info.value.height / scale.value}px` } : {})
const display = computed(() => {
  const s = info.value
  const d = s?.displays.find(([x,y,w,h]) => pointer.value.x + s.origin[0] >= x && pointer.value.y + s.origin[1] >= y && pointer.value.x + s.origin[0] < x + w && pointer.value.y + s.origin[1] < y + h) ?? s?.displays[0]
  return d && s ? { x: (d[0]-s.origin[0])/scale.value, y: (d[1]-s.origin[1])/scale.value, width: d[2]/scale.value, height: d[3]/scale.value } : { x: 0, y: 0, width: innerWidth, height: innerHeight }
})
const shown = computed(() => rect.value ?? hover.value)
const selectionDisplay = computed(() => {
  const s = info.value, r = rect.value
  const d = s && r ? s.displays.find(([x,y,w,h]) => r.x+r.width-1+s.origin[0]>=x && r.x+r.width-1+s.origin[0]<x+w && r.y+s.origin[1]>=y && r.y+s.origin[1]<y+h) : undefined
  return d && s ? {x:(d[0]-s.origin[0])/scale.value,y:(d[1]-s.origin[1])/scale.value,width:d[2]/scale.value,height:d[3]/scale.value} : display.value
})
const style = computed(() => { const r = shown.value; return r ? { left: `${r.x / scale.value}px`, top: `${r.y / scale.value}px`, width: `${r.width / scale.value}px`, height: `${r.height / scale.value}px` } : {} })
const toolbarBounds = computed(() => {
  const r = rect.value!, width = editor.value?.toolbarSize.width ?? 520, height = editor.value?.toolbarSize.height ?? 49
  const bottom = (r.y + r.height) / scale.value + 9, top = r.y / scale.value - height - 9
  const d = display.value, minY = d.y + 8, maxY = d.y + d.height - height - 8
  return { x: Math.max(d.x + 8, Math.min(d.x + d.width - width - 8, (r.x + r.width) / scale.value - width)), y: Math.max(minY, Math.min(maxY, bottom <= maxY ? bottom : top >= minY ? top : maxY)), width, height }
})
const toolbarStyle = computed(() => ({ left: `${toolbarBounds.value.x}px`, top: `${toolbarBounds.value.y}px` }))
const loupeStyle = computed(() => ({ left: `${Math.max(display.value.x + 4, Math.min(display.value.x + display.value.width - 166, pointer.value.x / scale.value + 18))}px`, top: `${Math.max(display.value.y + 4, Math.min(display.value.y + display.value.height - 204, pointer.value.y / scale.value + 22))}px` }))
let gesture: { start: Point; last: Point; original: Rect; initial: Rect; kind: string; entryDrag?: boolean } | undefined, disposed = false, pixelSource: HTMLCanvasElement | undefined, frame = 0
let entryDragDone = false, unlistenEntryDrag: UnlistenFn | undefined
const pointerEntry = new PointerEntryState()
// macOS IPC owns these bytes. Keep them for the loupe so pointer movement never
// waits on a synchronous GPU readback. Windows' shared mapping is released by
// withFrozenPixels and must not be retained here.
let frozenPixels: Uint8ClampedArray<ArrayBuffer> | undefined
function frozenImage(buffer: ArrayBuffer, width: number, height: number) {
  const pixels = new Uint8ClampedArray(buffer)
  if (isMac) frozenPixels = pixels
  return new ImageData(pixels, width, height)
}
function point(event: MouseEvent): Point { return { x: Math.round(Math.max(0, Math.min(info.value!.width, event.clientX * scale.value))), y: Math.round(Math.max(0, Math.min(info.value!.height, event.clientY * scale.value))) } }
async function elementRect(event: MouseEvent): Promise<Rect | undefined> {
  const screen = info.value, crop = rect.value
  if (!screen || !crop) return
  const p = point(event)
  const px = p.x + screen.origin[0], py = p.y + screen.origin[1]
  const target = screen.targets.find(([x,y,w,h]) => px >= x && px < x+w && py >= y && py < y+h)
  if (!target) return
  const elements = detectElements.value ? await invoke<[number,number,number,number][]>('detect_screenshot_control', { id, point: [px,py] }).catch(() => []) : []
  let chosen: [number, number, number, number] = target
  for (const [el, et, ew, eh] of elements) {
    if (![el, et, ew, eh].every(Number.isFinite)) continue
    const cl = Math.max(el, target[0]), ct = Math.max(et, target[1])
    const cr = Math.min(el + ew, target[0] + target[2]), cb = Math.min(et + eh, target[1] + target[3])
    if (cr > cl && cb > ct && px >= cl && px < cr && py >= ct && py < cb) {
      chosen = [cl, ct, cr - cl, cb - ct]
      break
    }
  }
  const [left,top,width,height] = chosen
  const x = left - screen.origin[0] - crop.x, y = top - screen.origin[1] - crop.y
  const rx = Math.max(0, x), ry = Math.max(0, y)
  const right = Math.min(crop.width, x + width), bottom = Math.min(crop.height, y + height)
  if (right <= rx || bottom <= ry) return
  return { x: rx, y: ry, width: right - rx, height: bottom - ry }
}
function findWindow(p: Point, initial = false) {
  const screen = info.value!
  if (disposed || rect.value || gesture || locked.value) { hoverDetection.cancel(); return }
  if (!snapping.value) { hoverDetection.cancel(); hover.value = undefined; return }
  const targetIndex = screen.targets.findIndex(([x, y, w, h]) => p.x + screen.origin[0] >= x && p.y + screen.origin[1] >= y && p.x + screen.origin[0] < x + w && p.y + screen.origin[1] < y + h)
  const target = screen.targets[targetIndex]
  if (!target) {
    hoverDetection.move(p, -1, displayAt(p, screen.origin, screen.displays), false)
    return
  }
  const x = Math.max(0, target[0] - screen.origin[0]), y = Math.max(0, target[1] - screen.origin[1])
  const right = Math.min(screen.width, target[0] + target[2] - screen.origin[0]), bottom = Math.min(screen.height, target[1] + target[3] - screen.origin[1])
  return hoverDetection.move(p, targetIndex, { x, y, width: right - x, height: bottom - y }, detectElements.value, scale.value, initial)
}
function beginEntryGesture(start: Point, event?: PointerEvent) {
  hoverDetection.cancel()
  hover.value = undefined
  const original = rect.value ? { ...rect.value } : { x: start.x, y: start.y, width: 0, height: 0 }
  gesture = { start, last: start, kind: 'new', original, initial: { ...original }, entryDrag: true }
  selecting.value = true
  if (event) {
    try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId) } catch {}
  }
}
function finishGestureAt(p: Point, pan = false, shiftKey = false, altKey = false) {
  if (!gesture) return
  const g = gesture, click = Math.hypot(p.x - g.start.x, p.y - g.start.y) < 3 && g.kind === 'new'
  if (click) rect.value = hover.value ? { ...hover.value } : undefined
  else applyDragPoint(p, pan, shiftKey, altKey)
  gesture = undefined; selecting.value = false; hover.value = undefined
  if (pinOnRelease && g.kind === 'new' && rect.value) {
    if (rect.value.width > 1 && rect.value.height > 1) void output('pin')
    else rect.value = undefined
  }
}
function applyDragPoint(p: Point, pan = false, shiftKey = false, altKey = false) {
  const g = gesture!
  if (pan) {
    const active = rect.value ?? g.original
    rect.value = contain({ ...active, x: active.x + p.x - g.last.x, y: active.y + p.y - g.last.y }, info.value!.width, info.value!.height)
    const dx = rect.value.x - active.x, dy = rect.value.y - active.y
    g.original = { ...g.original, x: g.original.x + dx, y: g.original.y + dy }
    g.start = { x: g.start.x + dx, y: g.start.y + dy }
  } else rect.value = resize(g.original, g.kind === 'new' ? 'se' : g.kind, g.start, p, { x: info.value!.width, y: info.value!.height }, shiftKey, g.kind !== 'new' && altKey)
  g.last = p
  magnify()
}
function handleEntryDrag(payload: { id: string; x: number; y: number; down: boolean }) {
  if (disposed || entryDragDone || payload.id !== id || !info.value || !ready.value) return
  const p: Point = {
    x: Math.round(Math.max(0, Math.min(info.value.width, payload.x - info.value.origin[0]))),
    y: Math.round(Math.max(0, Math.min(info.value.height, payload.y - info.value.origin[1]))),
  }
  pointer.value = p
  if (!payload.down) {
    entryDragDone = true
    pointerEntry.adoptDragOnMove(0, p, false)
    if (gesture?.entryDrag) {
      finishGestureAt(p)
    } else if (!rect.value) {
      findWindow(p)
      magnify()
    }
    return
  }
  if (!gesture) {
    const start = pointerEntry.adoptDragOnMove(1, p, !rect.value && !locked.value && !scrolling.value)
    if (!start) { magnify(); return }
    beginEntryGesture(start)
    if (p.x === start.x && p.y === start.y) { magnify(); return }
  } else if (!gesture.entryDrag) {
    return
  }
  applyDragPoint(p)
}
function down(event: PointerEvent, kind = 'new') {
  if (!ready.value || locked.value || scrolling.value || event.button !== 0 || gesture) return
  entryDragDone = true
  pointerEntry.onPointerDown()
  hoverDetection.cancel()
  if (kind === 'new' && rect.value) {
    if (!pinOnRelease) return
    rect.value = undefined
  }
  event.preventDefault()
  const p = point(event)
  const original = rect.value ? { ...rect.value } : { x: p.x, y: p.y, width: 0, height: 0 }
  gesture = { start: p, last: p, kind, original, initial: { ...original } }
  selecting.value = kind === 'new'
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}
function move(event: PointerEvent) {
  if (!info.value || !ready.value) return
  const p = point(event); pointer.value = p; alt.value = gestureMatches('capture.loupe', event)
  if (!gesture) {
    const start = pointerEntry.adoptDragOnMove(event.buttons, p, !rect.value && !locked.value && !scrolling.value)
    if (!start) { if (!rect.value) findWindow(p); magnify(); return }
    beginEntryGesture(start, event)
  } else if ((event.buttons & 1) === 0) {
    entryDragDone = true
    pointerEntry.adoptDragOnMove(event.buttons, p, false)
    finishGestureAt(p, gestureMatches('capture.pan', event), event.shiftKey, event.altKey)
    return
  }
  applyDragPoint(p, gestureMatches('capture.pan', event), event.shiftKey, event.altKey)
}
function up(event: PointerEvent) {
  if (!gesture || event.button !== 0) return
  entryDragDone = true
  finishGestureAt(point(event), gestureMatches('capture.pan', event), event.shiftKey, event.altKey)
}
function cancelDrag() { entryDragDone = true; pointerEntry.onCancelDrag(); if (gesture && gesture.kind !== 'new') rect.value = gesture.initial; else if (gesture) rect.value = undefined; gesture = undefined; selecting.value = false }
async function cancel() {
  if (busy.value && !scrolling.value) return
  hoverDetection.cancel()
  busy.value = true
  try { await invoke('finish_screen_selection', { id, rectangle: null }) }
  catch (cause) { error.value = String(cause); busy.value = false }
}
function back() {
  if (scrolling.value) { void cancel(); return }
  if (busy.value) return
  if (selectionTools.value?.escape()) return
  if (refreshing.value) { void cancel(); return }
  if (gesture) { cancelDrag(); return }
  if (editor.value?.escape()) return
  if (rect.value) { rect.value = undefined; findWindow(pointer.value); error.value = ''; return }
  void cancel()
}
async function output(action: string) {
  if (recordOnRelease) { await startRecording(); return }
  if (!rect.value || locked.value) return
  if (gesture) { gesture = undefined; selecting.value = false; hover.value = undefined }
  error.value = ''
  busy.value = true
  try {
    if (!pinOnRelease && !editor.value && loadWatermarkPreferences().auto) {
      await nextTick()
      if (disposed || !rect.value) { busy.value = false; return }
    }
    const selection = { id, rectangle: [rect.value.x, rect.value.y, rect.value.width, rect.value.height] }
    const resolvedAction = pinOnRelease ? 'pin' : action
    // Direct capture or fast keyboard output before the editor mounts has no
    // user annotations. Let the host crop its frozen pixels directly unless
    // auto-watermark requires the editor to render it first.
    const request = pinOnRelease || !editor.value
      ? outputPayload(resolvedAction, { version: 1, revision: 0, objects: [], appearance: appearance.value }, new Uint8Array(), selection)
      : editor.value.payload(resolvedAction, selection)
    const result = await invoke<{ cancelled: boolean; warning: string | null }>('output_screenshot', await request)
    if (result.cancelled) { busy.value = false; if (pinOnRelease) rect.value = undefined; return }
    if (result.warning) { error.value = result.warning; notice.value = '图片已输出，点击此处退出'; return }
    await finishOutput()
  } catch (cause) { error.value = String(cause); busy.value = false; if (pinOnRelease) rect.value = undefined }
}
async function finishOutput() { await invoke('finish_screen_selection', { id, rectangle: null, completed: true }) }
async function startRecording() {
  if (!info.value?.capabilities.recording) { error.value = 'macOS 录屏适配中'; if (pinOnRelease) rect.value = undefined; return }
  if (!rect.value || locked.value || scrolling.value) return
  busy.value = true; error.value = ''
  try { const r=rect.value; await invoke('finish_screen_selection',{id,rectangle:[r.x/scale.value,r.y/scale.value,r.width/scale.value,r.height/scale.value],recording:true}) }
  catch (cause) {error.value=String(cause);busy.value=false;if (pinOnRelease) rect.value = undefined}
}
function startLong(across = false) {
  if (!info.value?.capabilities.longScreenshot) { error.value = 'macOS 长截图适配中'; return }
  if (!rect.value || locked.value || scrolling.value) return
  if (appearance.value.radius) { error.value = '长截图暂不支持圆角，请先重置圆角'; return }
  if (editor.value?.objects.length) { error.value = '请先清除标注，再选择滚动内容进行长截图'; return }
  horizontal.value=across; scrolling.value=true; hoverDetection.cancel()
}
function key(event: KeyboardEvent) {
  if (event.isComposing) return
  if (editor.value?.modalOpen) { editor.value.key(event); return }
  if (scrolling.value) return
  if (notice.value && shortcutMatches('capture.finish', event)) { void finishOutput(); return }
  if (busy.value) return
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) { editor.value?.key(event); return }
  if (!pinOnRelease && shortcutMatches('capture.record',event)) {event.preventDefault();void startRecording();return}
  if (!modifierTap(event) && matchedBinding('capture.refresh', event)) { event.preventDefault(); if (!event.repeat) void refresh(localShortcutFromEvent(event) ?? modifierKeys(event).join('+')); return }
  if (shortcutMatches('capture.cancel', event) && selectionTools.value?.escape()) { event.preventDefault(); return }
  if (refreshing.value) { if (shortcutMatches('capture.cancel', event)) { event.preventDefault(); void cancel() }; return }
  if (editor.value?.key(event)) return
  alt.value = heldShortcut('capture.loupe', event); if (alt.value) magnify()
  if (heldShortcut('capture.pan', event)) event.preventDefault()
  if (shortcutMatches('capture.cancel', event)) { event.preventDefault(); void cancel(); return }
  if (!ready.value) return
  const quickAction = captureOutputAction(shortcutId => shortcutMatches(shortcutId, event), defaultAction, { pinOnRelease, recordOnRelease })
  if (quickAction) {
    const target = resolveQuickSelection({ rect: rect.value, hover: hover.value, gesture })
    if (target) {
      event.preventDefault()
      hoverDetection.cancel()
      rect.value = target
      gesture = undefined; selecting.value = false; hover.value = undefined
      void output(quickAction)
      return
    }
  }
  if (shortcutMatches('capture.detect', event)) { event.preventDefault(); detectElements.value = !detectElements.value; snapping.value = true; findWindow(pointer.value) }
  if (shortcutMatches('capture.selectAll', event)) {
    hoverDetection.cancel()
    event.preventDefault(); const d=display.value, current=contain({x:d.x*scale.value,y:d.y*scale.value,width:d.width*scale.value,height:d.height*scale.value},info.value!.width,info.value!.height)
    rect.value=JSON.stringify(rect.value)===JSON.stringify(current)?{x:0,y:0,width:info.value!.width,height:info.value!.height}:current; hover.value=undefined
  }
  for (const mode of ['move','shrink','grow'] as const) {
    const direction = shortcutDirection(`capture.${mode}`, event)
    if (rect.value && direction) { event.preventDefault(); rect.value = nudge(rect.value, direction, mode, info.value!.width, info.value!.height); return }
  }
}
function releaseKey(event: KeyboardEvent) { alt.value = heldShortcut('capture.loupe', event) }
function drawLoupe() {
  if (!pixelSource || !loupe.value || !info.value || scrolling.value || (rect.value && !alt.value)) return
  const x = Math.min(info.value.width - 1, pointer.value.x), y = Math.min(info.value.height - 1, pointer.value.y), ctx = loupe.value.getContext('2d')!
  ctx.imageSmoothingEnabled = false; ctx.clearRect(0, 0, 135, 135)
  const left = frozenPixels ? 0 : Math.max(0, x - 4), top = frozenPixels ? 0 : Math.max(0, y - 4)
  const right = frozenPixels ? info.value.width : Math.min(info.value.width, x + 5), bottom = frozenPixels ? info.value.height : Math.min(info.value.height, y + 5)
  const pixels = frozenPixels ?? pixelSource.getContext('2d')!.getImageData(left, top, right - left, bottom - top).data
  for (let row = -4; row <= 4; row++) for (let col = -4; col <= 4; col++) {
    const offset = (Math.max(0, Math.min(bottom - top - 1, y + row - top)) * (right - left) + Math.max(0, Math.min(right - left - 1, x + col - left))) * 4
    const rgb = pixels.subarray(offset, offset + 3)
    ctx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`; ctx.fillRect((col + 4) * 15, (row + 4) * 15, 15, 15)
    if (!row && !col) pixelColor.value = '#' + Array.from(rgb).slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase()
  }
  ctx.strokeStyle = '#ffffff33'; ctx.lineWidth = 1
  for (let i = 15; i < 135; i += 15) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 135); ctx.moveTo(0, i); ctx.lineTo(135, i); ctx.stroke() }
  ctx.strokeStyle = 'white'; ctx.lineWidth = 2; ctx.strokeRect(60, 60, 15, 15)
}
function magnify() {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    drawLoupe()
  })
}
function wheel(event: WheelEvent) {
  if (scrolling.value) return
  if (!rect.value && !gesture && !locked.value && hoverDetection.cycle(event.deltaY < 0 ? 1 : -1)) { event.preventDefault(); return }
  if (locked.value || !rect.value || editor.value?.tool) return
  event.preventDefault(); const amount = event.deltaY < 0 ? 1 : -1, r = rect.value
  rect.value = contain({ x: r.x - amount, y: r.y - amount, width: r.width + amount * 2, height: r.height + amount * 2 }, info.value!.width, info.value!.height)
}
// Reload the original frozen bytes, never recapture a changed desktop. WebKit
// can lose the background canvas together with the annotation export surface.
async function restoreImage() {
  const s = info.value
  if (disposed || !s || !pixelSource) throw new Error('截图已关闭')
  // A new source also replaces WebKit's discarded backing store. Reusing the
  // visible canvas can silently keep returning zeros after a GPU restart.
  const restored = document.createElement('canvas')
  restored.width = s.width; restored.height = s.height
  try {
    await withFrozenPixels(id, buffer => {
      if (disposed || !pixelSource) throw new Error('截图已关闭')
      if (buffer.byteLength !== s.width * s.height * 4) throw new Error('截图像素数据不完整')
      const pixels = frozenImage(buffer, s.width, s.height)
      restored.getContext('2d', { willReadFrequently: true })!.putImageData(pixels, 0, 0)
      pixelSource.width = s.width; pixelSource.height = s.height
      pixelSource.getContext('2d', { willReadFrequently: true })!.putImageData(pixels, 0, 0)
    })
    return restored
  } catch (error) { restored.width = restored.height = 0; throw error }
}
async function refresh(held?: string) {
  if (!ready.value || locked.value || scrolling.value || gesture) return
  hoverDetection.cancel()
  refreshing.value = true; error.value = ''; editor.value?.refresh()
  try {
    await invoke('refresh_frozen_screen', { id, held: typeof held === 'string' ? held : null })
    if (disposed) return
    const s = info.value!
    await withFrozenPixels(id, buffer => {
      if (disposed) return
      if (buffer.byteLength !== s.width * s.height * 4) throw new Error('刷新像素数据不完整')
      pixelSource!.getContext('2d')!.putImageData(frozenImage(buffer,s.width,s.height),0,0)
    })
    if (!disposed) { editor.value?.refresh(); magnify() }
  } catch (cause) { if (!disposed) error.value = String(cause) }
  finally { if (!disposed) { refreshing.value = false; if (!rect.value) findWindow(pointer.value) } }
}
function waitForPaint() {
  return new Promise<void>(resolve => {
    let done = false
    const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve() } }
    // Hidden WebViews may throttle rAF; cap the wait so reveal never stalls.
    const timer = setTimeout(finish, 32)
    requestAnimationFrame(() => finish())
  })
}
function backgroundAligned() {
  const s = info.value, canvas = image.value
  if (!s || !canvas || !ready.value) return true
  const r = canvas.getBoundingClientRect(), dpr = scale.value
  return Math.abs(r.left) < 0.5 && Math.abs(r.top) < 0.5
    && Math.abs(r.width * dpr - s.width) <= dpr
    && Math.abs(r.height * dpr - s.height) <= dpr
}
async function reveal() {
  const deadline = performance.now() + 5000
  while (!disposed) {
    syncViewportScale()
    await nextTick()
    if (disposed) return
    await waitForPaint()
    if (disposed) return
    if (backgroundAligned() && await invoke<boolean>('show_frozen_screen', { id, viewport: [innerWidth, innerHeight, viewportScale.value] })) return
    if (performance.now() >= deadline) throw new Error('截图窗口尺寸未就绪，请重试')
    // Hidden WebViews can pause rAF. Yield a timer so a native layout/DPI
    // correction reaches the renderer before the next readiness handshake.
    await new Promise(resolve => setTimeout(resolve, 16))
  }
}
onMounted(async () => {
  performance.mark('screenshot:mounted')
  document.documentElement.classList.add('frozen-screen')
  addEventListener('keydown', key); addEventListener('keyup', releaseKey)
  addEventListener('resize', syncViewportScale)
  watchDevicePixelRatio()
  try {
    const metadata = await invoke<ScreenInfo>('get_frozen_screen_info', { id })
    if (disposed) return
    info.value = metadata; snapping.value = metadata.windowSnapping
    syncViewportScale()
    pointer.value = { x: metadata.cursor[0] - metadata.origin[0], y: metadata.cursor[1] - metadata.origin[1] }
    appearance.value = defaultAppearance(metadata.borderWidth)
    const initialSelection = metadata.pointerDown ? undefined : findWindow(pointer.value, true)
    // One lossless canvas backs the desktop and annotation source.
    // PNG compression and thumbnails are only needed after choosing an output.
    pixelSource = image.value!; pixelSource.width = metadata.width; pixelSource.height = metadata.height
    const context = pixelSource.getContext('2d', { willReadFrequently: true })!
    await withFrozenPixels(id, buffer => {
      if (disposed) return
      performance.mark('screenshot:pixels-received')
      if (buffer.byteLength !== metadata.width * metadata.height * 4) throw new Error('截图像素数据不完整')
      context.putImageData(frozenImage(buffer, metadata.width, metadata.height), 0, 0)
    })
    await initialSelection
    if (disposed) return
    unlistenEntryDrag = await listen<{ id: string; x: number; y: number; down: boolean }>('frozen-entry-drag', event => handleEntryDrag(event.payload))
    if (disposed) { unlistenEntryDrag(); unlistenEntryDrag = undefined; return }
    pointerEntry.arm(pointer.value)
    ready.value = true; performance.mark('screenshot:ready')
    await nextTick()
    drawLoupe()
    // Wait for both the native frame and the CSS viewport to cover the desktop.
    await reveal()
    if (disposed) return
    performance.mark('screenshot:shown')
    if (recordOnRelease) {
      await nextTick()
      requestAnimationFrame(() => {
        if (!disposed) void invoke('prepare_screen_recording', { id }).catch(() => {})
      })
    }
  } catch (cause) {
    if (disposed) return
    hoverDetection.cancel()
    error.value = String(cause)
    await nextTick()
    // A failed pixel transfer still needs a visible error and a way to cancel.
    if (!disposed) await reveal().catch(() => {})
  }
})
onBeforeUnmount(() => { disposed = true; stopDprWatch?.(); stopDprWatch = undefined; unlistenEntryDrag?.(); unlistenEntryDrag = undefined; frozenPixels = undefined; hoverDetection.cancel(); removeEventListener('keydown', key); removeEventListener('keyup', releaseKey); removeEventListener('resize', syncViewportScale); cancelAnimationFrame(frame); if (pixelSource) pixelSource.width = pixelSource.height = 0 })
</script>

<template>
  <main class="frozen-overlay" :data-ready="ready" @pointerdown="down($event)" @pointermove="move" @pointerup="up" @pointercancel="cancelDrag" @contextmenu.prevent="back" @wheel="wheel">
    <canvas ref="image" v-show="ready && !scrolling" class="frozen-background" :style="backgroundStyle" aria-label="冻结的屏幕画面" />
    <svg class="frozen-shade" width="100%" height="100%" aria-hidden="true">
      <defs><mask id="selection-shade" maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
        <rect width="100%" height="100%" fill="white" />
        <rect v-if="shown" :x="shown.x/scale" :y="shown.y/scale" :width="shown.width/scale" :height="shown.height/scale" :rx="rect ? Math.min(appearance.radius,shown.width/2,shown.height/2)/scale : 0" fill="black" />
      </mask></defs>
      <rect width="100%" height="100%" fill="#0006" mask="url(#selection-shade)" />
    </svg>
    <div v-if="(!rect || error || pinOnRelease && !busy) && !scrolling" class="frozen-hint" :style="{left:`${display.x+display.width/2}px`,top:`${display.y+20}px`}" :class="{ error: !!error }">{{ error || (ready ? [pinOnRelease && (recordOnRelease ? '框选后松开鼠标进入录屏' : '框选后松开鼠标直接贴图'), pinOnRelease && shortcutHint(recordOnRelease ? '录屏' : '贴图','capture.finish'), '可跨屏拖动', snapping && (detectElements ? '单击选中控件 / 窗口 · 滚轮切换层级' : '仅检测窗口'), shortcutHint('切换窗口 / 元素检测','capture.detect'), shortcutHint('当前屏 / 再按全部','capture.selectAll'), shortcutHint('取消','capture.cancel')].filter(Boolean).join(' · ') : '正在读取画面…') }}</div>
    <div v-if="shown" class="frozen-rect" :class="{ candidate: !rect }" :style="[style, {borderRadius: rect ? `${Math.min(appearance.radius,shown.width/2,shown.height/2)/scale}px` : undefined}]">
      <div v-if="!scrolling" class="frozen-size" :style="{ top: shown.y / scale < 29 ? '5px' : '-27px' }">{{ shown.x + (info?.origin[0] ?? 0) }}, {{ shown.y + (info?.origin[1] ?? 0) }} <i />{{ shown.width }} × {{ shown.height }} px</div>
      <AnnotationEditor :supports-long-screenshot="info?.capabilities.longScreenshot" v-if="!pinOnRelease && rect && !selecting && image && !scrolling" ref="editor" :image="image" :restore-image="restoreImage" :crop="rect" :scale="1 / scale" :appearance="appearance" inline :busy="locked" :toolbar-style="toolbarStyle" :default-action="defaultAction" :element-rect="snapping ? elementRect : undefined" @output="output" @cancel="cancel" @long="startLong" @move-selection="down($event, 'move')" />
      <template v-if="!pinOnRelease && rect && !selecting && !busy && !scrolling"><button v-for="handle in ['nw','n','ne','e','se','s','sw','w']" :key="handle" :class="['frozen-handle', handle]" :aria-label="`调整选区 ${handle}`" @pointerdown.stop="down($event, handle)" /></template>
    </div>
    <SelectionTools v-if="!pinOnRelease && rect && !selecting && !scrolling" ref="selectionTools" :appearance="appearance" :rect="rect" :display="selectionDisplay" :scale="scale" :toolbar="toolbarBounds" :busy="locked" :refreshing="refreshing" @change="appearance=$event" @refresh="refresh" @record="startRecording" />
    <div v-show="ready && !scrolling && (alt || !rect)" class="frozen-loupe" :style="loupeStyle"><canvas ref="loupe" width="135" height="135" /><strong>{{ pixelColor }}</strong><span>{{ pointer.x + (info?.origin[0] ?? 0) }}, {{ pointer.y + (info?.origin[1] ?? 0) }}</span></div>
    <LongScreenshot v-if="scrolling && rect" :id="id" :rectangle="[rect.x,rect.y,rect.width,rect.height]" :displays="scrollDisplays" :scale="scale" :horizontal="horizontal" @cancel="cancel" @stopped="scrolling=false; refresh()" @complete="finishOutput" @failed="error=$event; scrolling=false" />
    <button v-if="notice" class="frozen-output-notice" @pointerdown.stop @click="finishOutput">{{ notice }}</button>
  </main>
</template>

<style>
.frozen-overlay { position: fixed; inset: 0; overflow: clip; user-select: none; cursor: crosshair; color: white; }.frozen-background { position: absolute; left: 0; top: 0; pointer-events: none; }.frozen-shade { position: absolute; inset: 0; pointer-events: none; }.frozen-hint { position: absolute; top: 20px; left: 50%; transform: translateX(-50%); background: #252a32ed; padding: 9px 16px; border-radius: 6px; pointer-events: none; z-index: 15; font-size: 12px; white-space: nowrap; }.frozen-hint.error { color: #ffb7b7; }
.frozen-rect { position: absolute; cursor: move; }.frozen-rect::after { content: ''; position: absolute; inset: 0; border: 2px solid #63acff; border-radius: inherit; pointer-events: none; z-index: 7; }.frozen-rect.candidate { pointer-events: none; }.frozen-size { position: absolute; left: 0; display: flex; align-items: center; gap: 8px; padding: 4px 7px; background: #252a32ed; border-radius: 3px; font: 11px Consolas,monospace; white-space: nowrap; pointer-events: none; z-index: 5; }.frozen-size i { height: 12px; width: 1px; background: #ffffff40; }
.frozen-handle { position: absolute; padding: 0; width: 8px; height: 8px; background: white; border: 1px solid #2586ee; border-radius: 1px; z-index: 6; }.frozen-handle.nw { left:-4px;top:-4px;cursor:nwse-resize; }.frozen-handle.n { left:calc(50% - 4px);top:-4px;cursor:ns-resize; }.frozen-handle.ne { right:-4px;top:-4px;cursor:nesw-resize; }.frozen-handle.e { right:-4px;top:calc(50% - 4px);cursor:ew-resize; }.frozen-handle.se { right:-4px;bottom:-4px;cursor:nwse-resize; }.frozen-handle.s { left:calc(50% - 4px);bottom:-4px;cursor:ns-resize; }.frozen-handle.sw { left:-4px;bottom:-4px;cursor:nesw-resize; }.frozen-handle.w { left:-4px;top:calc(50% - 4px);cursor:ew-resize; }
.frozen-loupe { position: fixed; z-index: 14; padding: 6px; width: 149px; background: #252a32; border: 1px solid #ffffff40; border-radius: 5px; pointer-events: none; display: flex; flex-wrap: wrap; gap: 4px 9px; font: 11px Consolas,monospace; }.frozen-loupe canvas { display: block; width: 135px; height: 135px; }.frozen-loupe strong { font-weight: 500; }.frozen-loupe span { color: #c5c9d3; }.frozen-output-notice { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); padding: 12px 20px; background: #252a32; color: white; border: 1px solid #83b7ff; border-radius: 8px; z-index: 20; }
</style>
