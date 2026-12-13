<script setup lang="ts">
import { canvasPng } from './screenshot/canvas-png'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { invoke } from './api/invoke'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useTauriListeners } from './composables/useTauriListeners'
import { CircleAlert, LoaderCircle, Maximize2, X } from '@lucide/vue'
import type { ImagePreviewInfo, PinWindowState } from './types'
import AnnotationEditor from './screenshot/AnnotationEditor.vue'
import type { ToolbarState, ToolbarCommand } from './screenshot/toolbar'
import { render, type PictureDocument } from './screenshot/canvas'
import PinTextSelection from './screenshot/PinTextSelection.vue'
import { makeMark, type Glyph, type Mark, type Quad } from './screenshot/pinText'
import { outputPayload } from './screenshot/outputPayload'
import { borderPadding } from './screenshot/appearance'
import { defaultPinShadow, pinShadowMargin, type PinShadow } from './screenshot/pin-shadow'
import PinShadowLayer from './components/PinShadow.vue'
import { forwardedKey, shortcutMatches, shortcutHint, gestureMatches } from './builtin-shortcut-runtime'

type PreviewAction = 'rotate-left' | 'rotate-right' | 'copy' | 'show-main' | 'save' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'ocr' | 'ocr-copy'
const info = ref<ImagePreviewInfo>()
const windowState = ref<PinWindowState>({locked:false,clickThrough:false,collapsed:false})
const imageUrl = ref('')
const textLayer = ref<InstanceType<typeof PinTextSelection>>()
const glyphs = shallowRef<Glyph[][]>([])
const autoOcr = ref(false)
let autoOcrVersion = 0
let recognition = 0
let textValid = false, textPending = false, displayDirty = false
function invalidateText() {
  recognition++; textValid = false; textPending = false; glyphs.value = []
}
async function detectText() {
  if (!autoOcr.value || textValid || textPending || disposed) return
  const request = ++recognition
  textPending = true
  // A pin may be closed or changed immediately after appearing. Let it settle
  // before starting native inference; obsolete requests never load the models.
  await new Promise(resolve => setTimeout(resolve, 250))
  if (!autoOcr.value || disposed || recognition !== request) return
  try {
    const lines = await invoke<Glyph[][]>('recognize_pin_text')
    if (!disposed && recognition === request) { glyphs.value = lines; textValid = true }
  } catch (reason) { if (!disposed && recognition === request) showError(reason) }
  finally { if (recognition === request) textPending = false }
}
function setAutoOcr(enabled: boolean) {
  if (autoOcr.value === enabled) return
  autoOcr.value = enabled
  invalidateText()
  if (enabled && !loading.value && !layout.value) void detectText()
}
const loading = ref(true)
const busy = ref(false)
const zooming = ref(false)
const pending = computed(() => busy.value || zooming.value)
const opacity = ref(1)
watch(opacity,value=>{void invoke('pin_opacity',{value}).catch(showError)})
const error = ref('')
const selected = ref(document.hasFocus())
const shadow = ref(defaultPinShadow())
const dpi = ref(devicePixelRatio)
const contentSize = ref<ImagePreviewInfo & {zoom?:number}>()
const resize = () => { void refreshBounds().catch(showError) }
let boundsVersion=0
const editor = ref<InstanceType<typeof AnnotationEditor>>()
const source = shallowRef<HTMLImageElement>()
const initial = ref<PictureDocument>()
const fitRatio=computed(()=>layout.value&&info.value?Math.min(
  layout.value.content[2]/info.value.width,layout.value.content[3]/info.value.height,
):1)
const editZoom = computed(()=>layout.value&&info.value
  ? fitRatio.value/layout.value.scale : 1)
const zoomVisible=ref(false)
const zoomPercent=computed(()=>Math.round(100*(contentSize.value?.zoom ?? (layout.value?editZoom.value*dpi.value:Math.min(
  (contentSize.value?.width??info.value?.width??1)/(info.value?.width??1),
  (contentSize.value?.height??info.value?.height??1)/(info.value?.height??1),
)))))
let zoomTimer=0
function showZoom(){clearTimeout(zoomTimer);zoomVisible.value=true;zoomTimer=window.setTimeout(()=>zoomVisible.value=false,1500)}
const crop = computed(() => ({ x: 0, y: 0, width: source.value?.naturalWidth ?? info.value?.width ?? 1, height: source.value?.naturalHeight ?? info.value?.height ?? 1 }))
type EditLayout = {content: [number,number,number,number]; toolbar: [number,number]; scale: number}
const layout = ref<EditLayout>()
const contentStyle = computed(() => layout.value ? { position: 'absolute' as const, left: `${layout.value.content[0]/layout.value.scale}px`, top: `${layout.value.content[1]/layout.value.scale}px`, width: `${layout.value.content[2]/layout.value.scale}px`, height: `${layout.value.content[3]/layout.value.scale}px` } : {})
const listeners = useTauriListeners()
const previewWindow = getCurrentWebviewWindow()
let originalUrl = ""
let originalTimer = 0
function releaseOriginal() {
  clearTimeout(originalTimer)
  const image = source.value
  source.value = undefined
  if (image) image.src = ''
  if (originalUrl) URL.revokeObjectURL(originalUrl)
  originalUrl = ''
}
function releaseOriginalAfterIdle() {
  clearTimeout(originalTimer)
  if (disposed || !source.value) return
  if (!layout.value) originalTimer = window.setTimeout(() => {
    if (!layout.value && !busy.value) releaseOriginal()
    else releaseOriginalAfterIdle()
  }, 5000)
}
// Hidden WebView2 windows may throttle animation frames to once per second.
// The decoded image and Vue DOM are ready already; bound the compositor yield.
const painted = () => new Promise<void>(resolve=>{
  const timer=window.setTimeout(resolve,40)
  requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);resolve()}))
})
function toolbarState(value: ToolbarState) { void invoke('image_preview_toolbar',{action:'state',value}).catch(showError) }
let disposed = false

async function refreshBounds(){
  const version=++boundsVersion
  const size=await invoke<ImagePreviewInfo & {zoom?:number}>('preview_image_action',{action:'content-size'})
  if(disposed || version!==boundsVersion)return
  const scale=devicePixelRatio, previous=layout.value
  if(previous){
    // Derive the canvas scale from the latest native bounds. Resize events and
    // command responses may arrive in either order; never multiply twice.
    layout.value={...previous,content:[pinShadowMargin,pinShadowMargin,size.width,size.height],scale}
  }
  dpi.value=scale;contentSize.value=size
}

async function beginEdit() {
  if (pending.value || loading.value || layout.value) return
  clearTimeout(originalTimer)
  busy.value = true; error.value = ''
  try {
    if(windowState.value.collapsed)await toggleCollapse()
    textLayer.value?.clear()
    const [metadata] = await Promise.all([invoke<{document:PictureDocument}>('get_screenshot_editor'),loadOriginal()])
    if (disposed) return
    initial.value = metadata.document
    const next = await invoke<EditLayout>('set_image_preview_editing', { editing: true })
    layout.value = next
    await nextTick()
    if(editor.value) await invoke('image_preview_toolbar',{action:'state',value:editor.value.toolbarState})
  } catch (reason) { showError(reason) }
  finally { busy.value = false; releaseOriginalAfterIdle() }
}

async function loadOriginal() {
  if (source.value) return source.value
  const bytes = await invoke<ArrayBuffer>('read_screenshot_image')
  const url = URL.createObjectURL(new Blob([bytes],{type:'image/png'}))
  const image = new Image()
  image.src = url
  try { await image.decode() } catch(error) { URL.revokeObjectURL(url); throw error }
  if (disposed) { URL.revokeObjectURL(url); throw Error('贴图已关闭') }
  source.value=image; originalUrl=url
  return image
}

async function markText(quads: Quad[], mark: Mark, color: string, ids: string[]) {
  if (!info.value || pending.value || layout.value) throw Error('贴图正在更新，请稍后重试')
  busy.value = true
  try {
    const [{ document: picture }, image] = await Promise.all([invoke<{ document: PictureDocument }>('get_screenshot_editor'), loadOriginal()])
    const group = new Set(ids)
    picture.objects = picture.objects.filter(item => !group.has(item.id))
    const padding = borderPadding(picture.appearance)
    picture.objects.push(...quads.map((quad, i) => makeMark(quad.map(([x,y]) => [x-padding,y-padding]) as Quad, mark, color, ids[i]!)))
    picture.revision++
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    render(canvas, image, picture.objects)
    const blob = await canvasPng(canvas)
    canvas.width = canvas.height = 0
    const payload = outputPayload('pin', picture, new Uint8Array(await blob.arrayBuffer()))
    const result = await invoke<{ warning: string | null }>('output_screenshot', payload)
    await readImage(info.value)
    if (result.warning) showError(result.warning)
  } finally { busy.value = false; releaseOriginalAfterIdle() }
}

async function endEdit() {
  if (displayDirty) {
    await readImage(await invoke<ImagePreviewInfo>('get_image_preview'))
    displayDirty = false
  }
  await invoke('set_image_preview_editing', { editing: false })
  layout.value = undefined; initial.value = undefined
  await nextTick()
  releaseOriginal()
  await refreshBounds()
  void detectText()
}

async function cancelEdit() {
  if (pending.value) return
  busy.value = true
  try { await endEdit() } catch (reason) { showError(reason) }
  finally { busy.value = false }
}

async function output(action: string) {
  if (pending.value || !editor.value) return
  busy.value = true; error.value = ''
  try {
    const result = await invoke<{cancelled:boolean;warning:string|null}>('output_screenshot', await editor.value.payload(action))
    if (result.cancelled) return
    if (!['ocr', 'ocr-copy', 'translate'].includes(action)) { displayDirty = true; invalidateText() }
    if (action === 'pin') await endEdit()
    if (result.warning) error.value = result.warning
  } catch (reason) { showError(reason) }
  finally { busy.value = false }
}

function showError(reason: unknown) {
  error.value = reason instanceof Error ? reason.message : String(reason)
}

async function readImage(metadata: ImagePreviewInfo) {
  const bytes = await invoke<ArrayBuffer>('read_image_preview')
  if (disposed) return
  const previous = imageUrl.value
  const next = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
  const decoded = new Image(); decoded.src=next
  try { await decoded.decode() } catch(error) { URL.revokeObjectURL(next);throw error }
  if(disposed){URL.revokeObjectURL(next);return}
  imageUrl.value = next
  info.value = metadata
  await refreshBounds()
  await nextTick()
  if (previous) URL.revokeObjectURL(previous)
}

async function act(action: PreviewAction) {
  const zoom = action.startsWith('zoom-')
  if (pending.value || loading.value || (layout.value && !zoom)) return
  // Display zoom is serialized without disabling and dimming the edit toolbar.
  // Image output and other content operations still use the editor's busy state.
  const active = zoom ? zooming : busy
  active.value = true
  error.value = ''
  try {
    const metadata = await invoke<ImagePreviewInfo>('preview_image_action', { action })
    if(zoom){await refreshBounds();showZoom()}
    if (action === 'rotate-left' || action === 'rotate-right') { textLayer.value?.clear();releaseOriginal();invalidateText();await readImage(metadata);void detectText() }
  } catch (reason) { showError(reason) }
  finally { active.value = false }
}

async function closePreview() {
  if (pending.value) return
  try {
    await invoke('preview_image_action', { action: 'close' })
  }
  catch (reason) { showError(reason) }
}
async function closeAllPreviews() {
  try { await invoke('preview_image_action', { action: 'close-all' }) }
  catch (reason) { showError(reason) }
}

async function toggleCollapse() {
  try {
    const result=await invoke<ImagePreviewInfo>('preview_image_action',{action:'toggle-collapse'})
    if(result.windowState)windowState.value=result.windowState
    textLayer.value?.clear()
    await refreshBounds()
  } catch(reason){showError(reason)}
}

function drag(event: MouseEvent) {
  if (windowState.value.locked || event.button !== 0 || pending.value || loading.value) return
  textLayer.value?.clear()
  selected.value = true
  event.preventDefault()
  if(layout.value)editor.value?.finishText()
  void invoke('preview_image_action', { action: 'drag' }).catch(showError)
}

function openMenu(event: MouseEvent) {
  event.preventDefault()
  if (pending.value || layout.value) return
  void invoke('show_image_preview_menu', { x: event.clientX, y: event.clientY }).catch(showError)
}

function handleCopy(event: ClipboardEvent) {
  if (event.defaultPrevented || pending.value || layout.value) return
  if (textLayer.value?.copy()) event.preventDefault()
}

function handleKey(event: KeyboardEvent) {
  if (event.isComposing || event.repeat) return
  if (editor.value?.modalOpen) { editor.value.key(event); return }
  if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return
  if (pending.value) return
  if (shortcutMatches('pin.shadow',event)) { event.preventDefault(); void invoke('preview_image_action',{action:'toggle-shadow'}).catch(showError); return }
  if (!layout.value && textLayer.value?.key(event)) return
  if (shortcutMatches('pin.edit', event)) {
    event.preventDefault()
    if (layout.value) void output('pin'); else void beginEdit()
    return
  }
  if (layout.value) {
    if(shortcutMatches('pin.reset', event)){event.preventDefault();opacity.value=1;void act('zoom-reset');return}
    if (editor.value?.key(event)) return
    if (shortcutMatches('pin.close', event)) { event.preventDefault(); void cancelEdit() }
    return
  }
  if (shortcutMatches('pin.close', event)) {
    event.preventDefault()
    void invoke('preview_image_action', { action: 'request-close' }).catch(showError)
  } else if (shortcutMatches('pin.copy', event)) {
    event.preventDefault(); void act('copy')
  } else if (shortcutMatches('pin.save', event)) {
    event.preventDefault(); void act('save')
  } else if (shortcutMatches('pin.ocr', event)) {
    event.preventDefault(); void act('ocr-copy')
  } else if (shortcutMatches('pin.rotateRight', event)) {
    event.preventDefault(); void act('rotate-right')
  } else if (shortcutMatches('pin.rotateLeft', event)) {
    event.preventDefault(); void act('rotate-left')
  } else if (shortcutMatches('pin.reset', event)) {
    opacity.value = 1; void act('zoom-reset')
  } else if (shortcutMatches('pin.menu', event)) {
    event.preventDefault()
    if (!pending.value) void invoke('show_image_preview_menu', { x: null, y: null }).catch(showError)
  }
}
function wheel(event: WheelEvent) {
  event.preventDefault()
  if (pending.value || !event.deltaY) return
  if (gestureMatches('pin.opacity', event)) opacity.value = Math.max(.2, Math.min(1, opacity.value + (event.deltaY < 0 ? .05 : -.05)))
  else if (gestureMatches('pin.zoom', event)) void act(event.deltaY < 0 ? 'zoom-in' : 'zoom-out')
}

function releaseImage() {
  disposed = true
  recognition++
  clearTimeout(zoomTimer)
  if (imageUrl.value) URL.revokeObjectURL(imageUrl.value)
  releaseOriginal()
}

onMounted(async () => {
  window.addEventListener('resize', resize)
  window.addEventListener('keydown', handleKey)
  window.addEventListener('copy', handleCopy)
  window.addEventListener('pagehide', releaseImage, { once: true })
  try {
    const registered = await Promise.all([
      listeners.add(previewWindow.listen<string>('image-preview-menu', event => {
        switch (event.payload) {
          case 'edit':
            void beginEdit()
            break
          case 'rotate-left':
          case 'ocr':
          case 'rotate-right':
          case 'copy':
          case 'show-main':
          case 'save':
            void act(event.payload)
            break
          case 'close':
            void closePreview()
            break
          case 'close-all':
            void closeAllPreviews()
            break
        }
      })),
      listeners.add(previewWindow.listen<boolean>('image-preview-focus', event => { selected.value = event.payload; if (!event.payload) textLayer.value?.clear() })),
      listeners.add(previewWindow.listen<PinShadow>('pin-shadow-changed', event => shadow.value = event.payload)),
      listeners.add(previewWindow.listen<boolean>('pin-auto-ocr-changed', event => {
        autoOcrVersion++; setAutoOcr(event.payload)
      })),
      listeners.add(previewWindow.listen('ocr-settings-changed', () => { invalidateText(); if (!layout.value) void detectText() })),
      listeners.add(previewWindow.listen<PinWindowState>('pin-window-state-changed', event => { windowState.value = event.payload; void refreshBounds().catch(showError) })),
      listeners.add(previewWindow.listen<ToolbarCommand>('pin-toolbar-command', event => {
        if (layout.value) editor.value?.command(event.payload)
        else textLayer.value?.command(event.payload)
      })),
      listeners.add(previewWindow.listen<KeyboardEventInit>('pin-toolbar-key', event => handleKey(forwardedKey(event.payload)))),
    ])
    if (disposed || registered.some(ok => !ok)) return
    selected.value = document.hasFocus()
    const settingsVersion = autoOcrVersion
    const [ocrSettings, metadata, shadowSettings, nativeState, initialOpacity] = await Promise.all([
      invoke<ImagePreviewInfo>('preview_image_action', { action: 'ocr-settings' }),
      invoke<ImagePreviewInfo>('get_image_preview'),
      invoke<ImagePreviewInfo>('preview_image_action', { action: 'shadow-settings' }),
      invoke<ImagePreviewInfo>('preview_image_action', { action: 'window-state' }),
      invoke<number>('pin_opacity'),
    ])
    if (disposed) return
    if (settingsVersion === autoOcrVersion) setAutoOcr(ocrSettings.pinAutoOcr === true)
    shadow.value = shadowSettings.shadow ?? defaultPinShadow()
    windowState.value = nativeState.windowState ?? { locked: false, clickThrough: false, collapsed: false }
    opacity.value = initialOpacity
    await readImage(metadata)
    await painted()
    await invoke('preview_image_action',{action:'ready'})
    void detectText()
  } catch (reason) { showError(reason) }
  finally { loading.value = false }
})

onBeforeUnmount(() => {
  releaseImage()
  window.removeEventListener('keydown', handleKey)
  window.removeEventListener('copy', handleCopy)
  window.removeEventListener('resize', resize)
  window.removeEventListener('pagehide', releaseImage)
})
</script>

<template>
  <main class="image-preview" :class="{selected, editing:!!layout}" :style="{'--pin-margin': `${pinShadowMargin/dpi}px`}" aria-label="图片悬浮预览" :aria-busy="loading || pending" @contextmenu="openMenu" @wheel="wheel" @pointerdown.self="drag">
    <PinShadowLayer v-if="imageUrl" class="image-preview-shadow" :value="shadow" :selected="selected" :scale="dpi" :style="[layout?contentStyle:{width:contentSize?contentSize.width/dpi+'px':undefined,height:contentSize?contentSize.height/dpi+'px':undefined},{opacity}]"/>
    <div v-if="layout && source && info" class="image-preview-edit" :style="[contentStyle,{opacity}]">
      <AnnotationEditor ref="editor" :image="source" :initial="initial" :crop="crop" :scale="editZoom" :external-toolbar="true" @toolbar="toolbarState" @move-selection="drag" :busy="busy" default-action="pin" shortcut-scope="pin" @output="output" @cancel="cancelEdit" />
    </div>
    <img v-if="imageUrl" v-show="!layout" class="image-preview-content" :src="imageUrl" :style="{ opacity, width:contentSize?contentSize.width/dpi+'px':undefined, height:contentSize?contentSize.height/dpi+'px':undefined }" :alt="`图片预览，${info?.width} × ${info?.height}`" :title="['拖动移动', shortcutHint('标注','pin.edit'), shortcutHint('缩放','pin.zoom'), shortcutHint('透明度','pin.opacity'), shortcutHint('恢复','pin.reset'), '右键菜单'].filter(Boolean).join(' · ')" draggable="false" @mousedown="drag" @error="error = '图片未能显示，请关闭后重新预览。'" />
    <PinTextSelection v-if="autoOcr && info && !layout && !windowState.collapsed" ref="textLayer" :lines="glyphs" :width="info.width" :height="info.height" :busy="pending" :apply-mark="markText" :style="{opacity}" @drag="drag" @error="showError" />
    <button v-if="windowState.collapsed" class="pin-expand" aria-label="展开贴图" title="恢复折叠前的大小" @pointerdown.stop @mousedown.stop @click="toggleCollapse"><Maximize2 :size="14"/>展开</button>
    <div v-if="loading && !imageUrl" class="image-preview-loading" role="status"><LoaderCircle class="spin" :size="20" /><span>正在读取图片…</span></div>
    <output v-if="zoomVisible" class="image-preview-zoom" aria-label="贴图缩放倍率">{{zoomPercent}}%</output>
    <div v-if="error" class="image-preview-error" role="alert" @mousedown.stop>
      <CircleAlert :size="15" /><span>{{ error }}</span>
      <button class="icon-button small" aria-label="关闭图片预览" title="关闭图片预览" @click="closePreview"><X :size="15" /></button>
    </div>
  </main>
</template>

<style scoped>
.pin-expand{position:absolute;left:50%;transform:translateX(-50%);bottom:var(--pin-margin);z-index:25;display:flex;align-items:center;gap:4px;padding:4px 7px;border-radius:5px;background:#202631e8;color:white;font-size:11px;cursor:pointer;white-space:nowrap}
:global(html:has(.image-preview)), :global(body:has(.image-preview)), :global(#app:has(.image-preview)) { background: transparent !important; border-radius: 0; }
.image-preview { position: relative; width: 100%; height: 100%; overflow: hidden; background: transparent; }
.image-preview>.image-preview-shadow{inset:var(--pin-margin)}
.image-preview-content { display: block; position: absolute; left: var(--pin-margin); top: var(--pin-margin); width: calc(100% - 2 * var(--pin-margin)); height: calc(100% - 2 * var(--pin-margin)); object-fit: contain; user-select: none; cursor: default; }
.image-preview.editing { cursor:move; }
.image-preview-edit { display:flex;overflow: auto; overscroll-behavior: contain; }
.image-preview-edit :deep(.annotation-editor) { flex:none;margin:auto; }
.image-preview-zoom { position:absolute;left:var(--pin-margin);top:var(--pin-margin);z-index:20;padding:4px 7px;border-radius:0 0 5px 0;background:#202631df;color:#fff;font:12px "Segoe UI",sans-serif;font-variant-numeric:tabular-nums;pointer-events:none;user-select:none; }
.image-preview-loading { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; height: 100%; color: var(--muted); font-size: 12px; }
.image-preview-error { position: absolute; left: 6px; right: 6px; bottom: 6px; display: flex; align-items: center; gap: 7px; max-height: calc(100% - 12px); padding: 6px 8px; overflow: auto; border: 1px solid var(--line); border-radius: 6px; background: var(--surface-raised); color: var(--danger); font-size: 12px; line-height: 1.5; }
.image-preview-error > span { flex: 1; overflow-wrap: anywhere; }
</style>
