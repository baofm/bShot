<script setup lang="ts">
import { canvasPng } from './canvas-png'
import { isMac } from '../platform'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, watch } from 'vue'
import { AnnotationHistory, beforeChange } from './annotation-history'
import { frameDraw } from './frame-draw'
import AnnotationToolbar from './AnnotationToolbar.vue'
import { outputPayload } from './outputPayload'
import { shortcutMatches, shortcutDirection } from '../builtin-shortcut-runtime'
import ShapeControls from './ShapeControls.vue'
import { arrowMiddle } from './arrow'
import { caretAt, defaultTextStyle, sizeText, textLocal, textStyleOf, type TextStyle } from './text'
import { resizeShape, rotateVector, rotationAt, type Point, type ShapeControl } from './shapeTransform'
import { arrowStyles, bounds, cloneObjects, drawMosaicBrush, hasCorners, hit, lineStyles, mosaicStrengthOf, polylineStyles, render, supportsLine, usesStroke, type Annotation, type ArrowStyle, type LineStyle, type MosaicEffect, type PictureDocument, type Tool } from './canvas'
import { startMosaicBrush } from './mosaic-preview'
import { hasVariants, toolButtons, toolGroup, toolVariants, type VariantGroup, type ToolbarState, type ToolbarCommand } from './toolbar'
import type { Rect } from './geometry'
import { appearanceStyle, defaultAppearance, borderPadding, type Appearance } from './appearance'
import { loadWatermarkPreferences } from './watermark'
import { useWatermark } from './useWatermark'
import { useTextEditor } from './useTextEditor'

const props = defineProps<{ image: CanvasImageSource; restoreImage?: () => Promise<HTMLCanvasElement>; crop: Rect; scale: number; initial?: PictureDocument; appearance?: Appearance; inline?: boolean; busy: boolean; toolbarStyle?: Record<string, string>; defaultAction?: string; externalToolbar?: boolean; supportsLongScreenshot?: boolean; recording?: boolean; shortcutScope?: 'capture' | 'pin'; elementRect?: (event: MouseEvent) => Promise<Rect | undefined> }>()
const emit = defineEmits<{ output: [action: string]; cancel: []; moveSelection: [event: PointerEvent]; changed: []; long: [horizontal: boolean]; toolbar: [state: ToolbarState]; painted: [canvas: HTMLCanvasElement] }>()
const canvas = ref<HTMLCanvasElement>()
const toolbar = ref<InstanceType<typeof AnnotationToolbar>>(), toolbarSize = ref({width:520,height:49})
const tool = ref<Tool | null>(null), color = ref('#ff4545'), width = ref(4), selected = ref<string>()
const textStyle = ref({ ...defaultTextStyle })
const filled = ref(false), numberOverride = ref<number>()
const variants = ref<Record<VariantGroup, Tool>>({ geometry: 'rect', pen: 'pen', arrow: 'arrow', text: 'text', mosaic: 'mosaicBrush', eraser: 'eraser' })
const lineStyle = ref<LineStyle>('solid'), arrowStyle = ref<ArrowStyle>('straight'), cornerRadius = ref(0)
const polylineStyle = ref<LineStyle>('solid')
const highlighterColor = ref('#ffd23f'), highlighterWidth = ref(16)
const mosaicEffect = ref<MosaicEffect>('pixelate'), mosaicBrushWidth = ref(12)
const strengths = ref({ pixelate: 2, blur: 4 })
const brushPosition = ref<Point>()
const objects = ref<Annotation[]>(cloneObjects(props.initial?.objects ?? []))
const history = shallowReactive(new AnnotationHistory())
const revision = ref(props.initial?.revision ?? 0)
const { watermark, watermarkEditing, watermarkItem, syncWatermark, activateWatermark, finishWatermark, watermarkCommand } = useWatermark({
  objects,
  tool,
  revision,
  isRecording: () => !!props.recording,
  commit: (before, merge) => commit(before, merge),
  draw: () => draw(),
})
const nextNumber = computed(() => numberOverride.value ?? Math.min(99999, objects.value.reduce((max, item) => Math.max(max, item.number ?? 0), 0) + 1))
const explicitlySelected = ref(false)
const drawingRect = ref(false)
const appearance = computed(() => props.appearance ?? props.initial?.appearance ?? defaultAppearance())
const decoration = computed(() => appearanceStyle(appearance.value, props.scale, props.crop.width, props.crop.height))
watch(() => props.appearance, () => { revision.value++; emit('changed') }, { deep: true })
const { textField, textEdit, finishText, layoutText, inputText, startText, fieldStyle } = useTextEditor({
  canvas, objects, selected, color, textStyle,
  cropWidth: () => props.crop.width,
  scale: () => props.scale,
  commit: before => commit(before),
  draw: () => draw(),
  schedule: () => drawing.schedule(),
})
let gesture: { start: Point; before: Annotation[]; item: Annotation; mode: 'draw' | 'move' | 'control'; x: number; y: number; textAnchor?: number; straightFrom?: number; adjustment?: { control: ShapeControl; original: Annotation } } | undefined
let polyline: Annotation | undefined, previewPoint: [number, number] | undefined
let firstPress: Point | undefined
let brushPreview: ReturnType<typeof startMosaicBrush> | undefined
function releaseBrush() { brushPreview?.dispose(); brushPreview = undefined }
const drawingPolyline = ref(false), polygonMode = ref(false)
const drawingShape = ref(false)
const selectedItem = computed(() => objects.value.find(item => item.id === selected.value))
const selectedBox = computed(() => selectedItem.value && bounds(selectedItem.value))
const styleTool = computed(() => tool.value ?? (selectedItem.value?.kind === 'mosaicBrush' ? null : selectedItem.value?.kind ?? null))
const hasShapeControls = computed(() => !drawingShape.value && !!selectedItem.value && ['rect','ellipse','polyline','mosaic','arrow','text'].includes(selectedItem.value.kind))
const maxRadius = computed(() => {
  const b = !drawingRect.value && hasCorners(selectedItem.value?.kind) ? selectedBox.value : undefined
  return Math.floor(Math.min(b?.w ?? props.crop.width, b?.h ?? props.crop.height) / 2)
})
const drawing = frameDraw(paint)
function draw() { drawing.flush() }
function paint() {
  if (!canvas.value) return
  if (canvas.value.width !== props.crop.width) canvas.value.width = props.crop.width
  if (canvas.value.height !== props.crop.height) canvas.value.height = props.crop.height
  // The same pixels are read for copying and recording; keep WebKit's editor
  // canvas on its readback-friendly path as well as the export canvas.
  if (isMac) canvas.value.getContext('2d', { willReadFrequently: true })
  if (brushPreview && gesture?.mode === 'draw') {
    drawMosaicBrush(canvas.value.getContext('2d')!, gesture.item, brushPreview)
    return
  }
  const items = [...objects.value]
  if (polyline) items.push(previewPoint ? { ...polyline, points: [...polyline.points, previewPoint] } : polyline)
  render(canvas.value, props.image, items, props.crop, props.recording)
  emit('painted', canvas.value)
}
function commit(before: Annotation[], merge = false) {
  if (!history.commit(before, objects.value, merge)) return
  revision.value++; emit('changed'); draw()
}
function choose(group: typeof toolButtons[number]['id']) {
  if (props.recording && group === 'mosaic') return
  if (props.busy) return
  finishWatermark()
  finishPolyline(); polygonMode.value = false; finishText(); cancelGesture(); selected.value = undefined
  if (toolGroup(tool.value) === group) tool.value = null
  else tool.value = hasVariants(group) ? variants.value[group] : group
  if (tool.value === 'watermark') activateWatermark()
}
function finishPolyline(cancel = false) {
  if (!polyline) return false
  const item = polyline
  polyline = undefined; previewPoint = undefined; firstPress = undefined; drawingPolyline.value = false
  if (!cancel && item.points.length >= (polygonMode.value || item.lineStyle === 'fill' ? 3 : 2)) {
    const before = beforeChange(objects.value)
    if (polygonMode.value && item.points.length >= 3) item.points.push([...item.points[0]!])
    objects.value.push(item); selected.value = item.id; commit(before)
  }
  draw()
  return true
}
let elementRequest = 0
async function contextMenu(event: MouseEvent) {
  if (finishPolyline()) { event.preventDefault(); event.stopPropagation(); return }
  if (!props.elementRect || tool.value !== 'mosaic' || selected.value || gesture || props.busy) return
  event.preventDefault(); event.stopPropagation()
  const request = ++elementRequest, currentRevision = revision.value
  const rect = await props.elementRect(event)
  if (request !== elementRequest || !canvas.value || revision.value !== currentRevision || tool.value !== 'mosaic' || selected.value || gesture || props.busy) return
  if (!rect || rect.width <= 0 || rect.height <= 0) { tool.value = null; return }
  if (objects.value.length >= 1000) return
  const before = beforeChange(objects.value)
  const item = newMosaic('mosaic',rect.x,rect.y)
  item.w = rect.width; item.h = rect.height
  objects.value.push(item); selected.value = item.id; explicitlySelected.value = false
  commit(before)
}
function changeVariant(kind: Tool) {
  if (props.recording && (toolGroup(kind) === 'mosaic' || kind === 'watermark')) return
  finishWatermark()
  const group = toolGroup(kind)
  if (!group || !hasVariants(group)) return
  finishPolyline(); polygonMode.value = false; finishText(); cancelGesture()
  const item = selectedItem.value
  if (explicitlySelected.value && item && ['rect', 'ellipse'].includes(kind) && ['rect','ellipse'].includes(item.kind)) {
    const before = beforeChange(objects.value, item.id)
    item.kind = kind
    if (kind === 'rect') item.cornerRadius = Math.min(cornerRadius.value, maxRadius.value)
    else delete item.cornerRadius
    commit(before)
  } else selected.value = undefined
  variants.value[group] = tool.value = kind
  if (kind === 'watermark') activateWatermark()
}
function undo() {
  if (polyline) {
    polyline.points.pop()
    if (!polyline.points.length) finishPolyline(true)
    else draw()
    return
  }
  finishWatermark(); finishText(); if (props.busy || gesture) return; const old = history.step(objects.value); if (!old) return; objects.value = old; syncWatermark(); selected.value = undefined; revision.value++; emit('changed'); draw()
}
function redo() { if (props.busy || gesture) return; finishWatermark(); finishText(); const next = history.step(objects.value, true); if (!next) return; objects.value = next; syncWatermark(); selected.value = undefined; revision.value++; emit('changed'); draw() }
function remove() { if (props.busy || gesture || textEdit.value || !selected.value) return; const before = beforeChange(objects.value); objects.value = objects.value.filter(item => item.id !== selected.value); selected.value = undefined; commit(before) }
function point(event: PointerEvent) { const b = canvas.value!.getBoundingClientRect(); return [Math.max(0, Math.min(props.crop.width, (event.clientX - b.left) / props.scale)), Math.max(0, Math.min(props.crop.height, (event.clientY - b.top) / props.scale))] as [number, number] }
function newMosaic(kind: 'mosaic' | 'mosaicBrush', x: number, y: number): Annotation {
  return { id: crypto.randomUUID(), kind, x, y, w: 0, h: 0, color: color.value, text: '',
    width: kind === 'mosaicBrush' ? mosaicBrushWidth.value : 1, points: kind === 'mosaicBrush' ? [[0,0]] : [],
    mosaicEffect: mosaicEffect.value, mosaicStrength: strengths.value[mosaicEffect.value], ...(kind === 'mosaicBrush' ? {mosaicGrid:'image'} : {}) }
}
function down(event: PointerEvent) {
  if (props.busy || event.button !== 0 || gesture || tool.value === 'watermark' || watermarkEditing.value) return
  elementRequest++
  event.preventDefault(); finishText(); canvas.value!.focus({ preventScroll: true })
  if (toolGroup(tool.value) === 'eraser' && !objects.value.length) return
  const [x, y] = point(event)
  if (polyline) {
    const p = polylinePoint(x, y, event.shiftKey), prev = polyline.points.at(-1)!
    if ((prev[0] !== p[0] || prev[1] !== p[1]) && polyline.points.length < 10000) polyline.points.push(p)
    previewPoint = undefined; draw(); return
  }
  const candidates = objects.value.filter(item => {
    if (!tool.value && !event.altKey) return true
    if (tool.value && item.kind !== tool.value) return false
    return item.kind !== 'mosaicBrush' && (event.altKey || !usesStroke(item.kind) && item.kind !== 'eraserRect')
  })
  let item = hit(canvas.value!.getContext('2d')!, candidates, x, y, 5 / props.scale)
  if (!item && !tool.value) { selected.value = undefined; emit('moveSelection', event); return }
  if (item?.kind === 'mosaicBrush') {
    selected.value = item.id; explicitlySelected.value = true; return
  }
  const before = beforeChange(objects.value, event.altKey ? undefined : item?.id)
  if (item) {
    if (event.altKey) {
      if (objects.value.length >= 1000) return
      objects.value.push({ ...item, points: item.points.map(p => [...p]), id: crypto.randomUUID() }); item = objects.value[objects.value.length - 1]!
      if (item.kind === 'serial') item.number = nextNumber.value
    }
    explicitlySelected.value = true
    selected.value = item.id
    if (item.kind === 'mosaic') {
      mosaicEffect.value = item.mosaicEffect ?? 'pixelate'
      strengths.value[mosaicEffect.value] = mosaicStrengthOf(item)
    } else if (item.kind === 'highlighter') { highlighterColor.value = item.color; highlighterWidth.value = item.width }
    else if (item.kind === 'text') { color.value = item.color; textStyle.value = { ...textStyleOf(item) } }
    else { color.value = item.color; width.value = item.width }
    if (item.kind === 'polyline') polylineStyle.value = item.lineStyle ?? 'solid'
    else if (supportsLine(item.kind)) lineStyle.value = item.lineStyle ?? 'solid'
    if (item.kind === 'arrow') arrowStyle.value = item.arrowStyle ?? 'filled'
    if (item.kind === 'rect') cornerRadius.value = item.cornerRadius ?? 0
    if (item.kind === 'rect' || item.kind === 'ellipse') filled.value = !!item.filled
    gesture = { start:[x,y], before, item, mode:'move', x:item.x, y:item.y }
    if (item.kind === 'text' && tool.value === 'text' && !event.altKey) {
      const [lx,ly] = textLocal(item,x,y)
      if (lx >= 0 && lx <= item.w && ly >= 0 && ly <= item.h) {
        gesture.textAnchor = caretAt(canvas.value!.getContext('2d')!,item,[x,y])
        void startText(item,before,[x,y])
      }
    }
  } else {
    explicitlySelected.value = false
    if (objects.value.length >= 1000) return
    const kind = tool.value!
    item = kind === 'mosaic' || kind === 'mosaicBrush' ? newMosaic(kind,x,y)
      : { id: crypto.randomUUID(), kind, x, y, w: 0, h: 0, color: kind === 'highlighter' ? highlighterColor.value : color.value, width: kind === 'highlighter' ? highlighterWidth.value : width.value, text: '', points: usesStroke(kind) || kind === 'polyline' ? [[0, 0]] : [] }
    if (kind === 'text') item.textStyle = { ...textStyle.value }
    if (supportsLine(kind)) item.lineStyle = kind === 'polyline' ? polylineStyle.value : lineStyle.value
    if (kind === 'arrow') item.arrowStyle = arrowStyle.value
    if (kind === 'rect') item.cornerRadius = cornerRadius.value
    if (kind === 'polyline') {
      polyline = item; firstPress = [x,y]; drawingPolyline.value = true; selected.value = undefined
      canvas.value!.setPointerCapture(event.pointerId); draw(); return
    }
    if (item.kind === 'serial') item.number = nextNumber.value
    if (kind === 'rect' || kind === 'ellipse') item.filled = filled.value
    objects.value.push(item); item = objects.value[objects.value.length - 1]!; selected.value = item.id
    if (tool.value === 'text') { void startText(item, before); return }
    drawingRect.value = hasCorners(kind)
    drawingShape.value = drawingRect.value || kind === 'ellipse' || kind === 'arrow'
    gesture = { start: [x, y], before, item, mode: 'draw', x, y }
    if (kind === 'mosaicBrush' && !watermarkItem()) brushPreview = startMosaicBrush(canvas.value!)
  }
  canvas.value!.setPointerCapture(event.pointerId); draw()
}
function polylinePoint(x: number, y: number, snap: boolean): [number, number] {
  const item = polyline!, [px,py] = item.points.at(-1)!
  const dx = x - item.x - px, dy = y - item.y - py
  if (!snap) return [px + dx, py + dy]
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI/4)) * Math.PI/4, length = Math.hypot(dx,dy)
  return [px + length * Math.cos(angle), py + length * Math.sin(angle)]
}
function startControl(event: PointerEvent, control: ShapeControl) {
  if (props.busy || event.button !== 0 || gesture) return
  event.preventDefault()
  finishText()
  const item = selectedItem.value
  if (!item) return
  canvas.value!.focus({preventScroll:true})
  const before = beforeChange(objects.value, item.id)
  if (control.kind === 'text' && control.handle === 'move') {
    gesture = { start:point(event), before, item, mode:'move', x:item.x, y:item.y }
  } else {
    gesture = { start:point(event), before, item, mode:'control', x:item.x, y:item.y, adjustment:{control,original:before.find(o=>o.id===item.id)!} }
  }
  canvas.value!.setPointerCapture(event.pointerId)
}
function adjustShape(item: Annotation, original: Annotation, control: ShapeControl, start: Point, end: Point, snap: boolean) {
  const dx=end[0]-start[0], dy=end[1]-start[1]
  if (control.kind === 'resize') Object.assign(item, resizeShape(original,control.handle,dx,dy,snap))
  else if (control.kind === 'rotate') item.rotation = rotationAt(original,start,end,snap)
  else if (control.kind === 'text') {
    if (control.handle === 'tip' || control.handle === 'pointer' && Math.hypot(dx,dy)*props.scale > 3) {
      item.textPointer = textLocal(item,...end)
    } else if (control.handle === 'scale' && (dx || dy || item.w !== original.w)) {
      const angle = original.rotation ?? 0, [lx,ly] = rotateVector(dx,dy,-angle)
      const factor = 1 + (lx*original.w + ly*original.h)/(original.w**2 + original.h**2 || 1)
      const style = textStyleOf(original), size = Math.max(4, Math.min(384,Math.round(style.size*factor*100)/100))
      const ratio = size/style.size
      item.textStyle = { ...style, size, padding:Math.min(128,style.padding*ratio), radius:Math.min(128,style.radius*ratio), outlineWidth:Math.max(.5,Math.min(32,style.outlineWidth*ratio)) }
      sizeText(canvas.value!.getContext('2d')!,item,Math.ceil(original.w*ratio)+1)
      const [sx,sy] = rotateVector((item.w-original.w)/2,(item.h-original.h)/2,angle)
      item.x = original.x + (original.w-item.w)/2 + sx
      item.y = original.y + (original.h-item.h)/2 + sy
      if (original.textPointer) item.textPointer = [original.textPointer[0]*ratio,original.textPointer[1]*ratio]
      textStyle.value = { ...item.textStyle }
    }
  } else if (control.kind === 'radius') {
    const [lx,ly] = rotateVector(dx,dy,-(original.rotation ?? 0)), [,hx,hy] = control.handle
    const delta = Math.abs(lx) >= Math.abs(ly) ? -hx*lx : -hy*ly
    item.cornerRadius = Math.round(Math.max(0,Math.min(maxRadius.value,(original.cornerRadius ?? 0)+delta)))
    if (item.kind === 'rect') cornerRadius.value = item.cornerRadius
  } else if (control.kind === 'arrow') {
    const [mx,my] = arrowMiddle(original)
    if (control.handle === 'bend') {
      if (dx || dy || original.arrowBend) item.arrowBend = [mx+dx-item.x,my+dy-item.y]
      return
    }
    const tail = control.handle === 'start'
    const anchorX = original.x + (tail ? original.w : 0), anchorY = original.y + (tail ? original.h : 0)
    let vx = (tail ? -original.w : original.w)+dx, vy = (tail ? -original.h : original.h)+dy
    if (snap) {
      const angle = Math.round(Math.atan2(vy,vx)/(Math.PI/4))*Math.PI/4, length = Math.hypot(vx,vy)
      vx = length*Math.cos(angle); vy = length*Math.sin(angle)
    }
    item.x = tail ? anchorX+vx : anchorX; item.y = tail ? anchorY+vy : anchorY
    item.w = tail ? -vx : vx; item.h = tail ? -vy : vy
    if (original.arrowBend) item.arrowBend = [mx-item.x,my-item.y]
  } else {
    const [px,py] = original.points[control.index]!
    let x=px+dx, y=py+dy
    if (snap) {
      const [ax,ay] = original.points[control.index ? control.index-1 : 1]!
      const angle=Math.round(Math.atan2(y-ay,x-ax)/(Math.PI/4))*Math.PI/4, length=Math.hypot(x-ax,y-ay)
      x=ax+Math.cos(angle)*length; y=ay+Math.sin(angle)*length
    }
    item.points[control.index]=[x,y]
  }
}
function straightenArrow() {
  const item = selectedItem.value
  if (props.busy || gesture || !item?.arrowBend) return
  const before = beforeChange(objects.value, item.id)
  delete item.arrowBend
  commit(before)
}
function move(event: PointerEvent) {
  if (tool.value === 'mosaicBrush') brushPosition.value = point(event)
  if (!gesture) {
    if (polyline) { const [x,y] = point(event); previewPoint = polylinePoint(x,y,event.shiftKey); drawing.schedule() }
    return
  }
  event.stopPropagation()
  const [x, y] = point(event), { item } = gesture
  let dx = x - gesture.start[0], dy = y - gesture.start[1]
  if (gesture.adjustment) {
    adjustShape(item,gesture.adjustment.original,gesture.adjustment.control,gesture.start,[x,y],event.shiftKey)
  } else if (gesture.mode === 'move') {
    if (gesture.textAnchor !== undefined) {
      const offset = caretAt(canvas.value!.getContext('2d')!,item,[x,y])
      textField.value?.setSelectionRange(Math.min(offset,gesture.textAnchor),Math.max(offset,gesture.textAnchor),offset < gesture.textAnchor ? 'backward' : 'forward')
      return
    }
    if (event.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0 }
    const rewrap = item.textStyle && item.x !== gesture.x + dx
    item.x = gesture.x + dx; item.y = gesture.y + dy
    if (rewrap) layoutText(item)
  } else if (usesStroke(item.kind)) {
    if ((item.kind === 'pen' || item.kind === 'mosaicBrush') && event.shiftKey) {
      gesture.straightFrom ??= item.points.length
      item.points.length = gesture.straightFrom
    } else gesture.straightFrom = undefined
    const last = item.points[item.points.length - 1]!
    if ((last[0] !== dx || last[1] !== dy) && item.points.length < 10000) item.points.push([dx, dy])
  }
  else {
    if (event.shiftKey) {
      if (item.kind === 'arrow' || item.kind === 'serial' || item.kind === 'highlighter') { const length = Math.hypot(dx, dy), angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4; dx = Math.cos(angle) * length; dy = Math.sin(angle) * length }
      else { const size = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), dx < 0 ? item.x : props.crop.width - item.x, dy < 0 ? item.y : props.crop.height - item.y); dx = Math.sign(dx || 1) * size; dy = Math.sign(dy || 1) * size }
    }
    item.w = dx; item.h = dy
  }
  drawing.schedule()
}
function up(event: PointerEvent) {
  if (polyline && firstPress && event.button === 0) {
    const [x,y] = point(event)
    if (!polygonMode.value && polyline.lineStyle !== 'fill' && Math.hypot(x-firstPress[0],y-firstPress[1])*props.scale > 3) {
      polyline.points.push(polylinePoint(x,y,event.shiftKey)); finishPolyline()
    }
    firstPress = undefined
    return
  }
  if (!gesture) return
  event.stopPropagation()
  move(event); const { item, before, mode, adjustment, start } = gesture
  if (adjustment?.control.kind === 'text') {
    const handle = adjustment.control.handle
    const [x,y] = point(event)
    if (handle === 'pointer' && Math.hypot(x-start[0],y-start[1])*props.scale <= 3) {
      if (adjustment.original.textPointer) delete item.textPointer
      else {
        const length = Math.max(28,textStyleOf(item).size*1.5)
        item.textPointer = [item.x > length ? -length : item.w+length,item.y+item.h+length < props.crop.height ? item.h+length : -length]
      }
    } else if (item.textPointer && (handle === 'tip' || handle === 'pointer')) {
      const [tx,ty] = item.textPointer
      if (tx >= 0 && tx <= item.w && ty >= 0 && ty <= item.h) delete item.textPointer
    }
  }
  drawingRect.value = false
  drawingShape.value = false
  const click = usesStroke(item.kind) ? item.points.length < 2 : Math.hypot(item.w, item.h) < 2
  const empty = click && item.kind !== 'pen' && item.kind !== 'serial'
  // Defer selection until release so a drag can still draw across an older stroke.
  const clickedStroke = mode === 'draw' && click && !event.altKey && (usesStroke(item.kind) || item.kind === 'eraserRect')
    ? hit(canvas.value!.getContext('2d')!, before.filter(o => o.kind === item.kind), ...gesture.start, 2 / props.scale) : undefined
  if (mode === 'draw' && (empty || clickedStroke)) {
    objects.value = before
    selected.value = clickedStroke?.id; explicitlySelected.value = !!clickedStroke
  }
  else {
    if (mode === 'draw' && item.kind === 'rect') item.cornerRadius = Math.min(item.cornerRadius ?? 0, maxRadius.value)
    if (gesture.adjustment?.control.kind === 'resize' && hasCorners(item.kind) && item.cornerRadius !== undefined) {
      item.cornerRadius = Math.min(item.cornerRadius,maxRadius.value)
      if (item.kind === 'rect') cornerRadius.value = item.cornerRadius
    }
    if (mode === 'draw' && (item.kind === 'pen' || item.kind === 'mosaicBrush')) selected.value = undefined
    if (mode === 'draw' && item.kind === 'serial' && numberOverride.value !== undefined) numberOverride.value = Math.min(99999, item.number! + 1)
    commit(before)
  }
  const finishedBrush = !!brushPreview
  gesture = undefined; releaseBrush()
  if (!finishedBrush) draw()
}
function cancelGesture() {
  releaseBrush()
  if (gesture?.textAnchor !== undefined) { gesture = undefined; return }
  if (gesture) { objects.value = gesture.before; gesture = undefined; selected.value = undefined; drawingRect.value = drawingShape.value = false; draw() }
}
function restyle(patch: Partial<Annotation>, merge = false) {
  if (polyline) { Object.assign(polyline,patch); draw(); return }
  const item = selectedItem.value
  if (!item || (item.kind === 'mosaicBrush' && !brushPreview)) return
  const before = textEdit.value?.before ?? beforeChange(objects.value, item.id)
  Object.assign(item, patch)
  if (patch.textStyle) layoutText(item)
  if (textEdit.value || gesture?.mode === 'draw') draw()
  else commit(before, merge)
}
function surfaceWheel(event: WheelEvent) {
  if (styleTool.value === 'text' && !props.busy && !gesture && event.deltaY && !event.shiftKey && !event.altKey && !event.metaKey) {
    if (!event.ctrlKey || selectedItem.value?.kind === 'text' && textStyle.value.background) {
      event.preventDefault(); event.stopPropagation()
      const delta = event.deltaY < 0 ? 1 : -1
      if (event.ctrlKey) setTextStyle('opacity',Math.max(0,Math.min(100,textStyle.value.opacity+5*delta)))
      else setTextStyle('size',Math.max(4,Math.min(384,textStyle.value.size+delta)))
      return
    }
  }
  if (props.busy || !event.deltaY || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || toolGroup(styleTool.value) !== 'mosaic') return
  event.preventDefault(); event.stopPropagation()
  const delta = event.deltaY < 0 ? 1 : -1
  if (styleTool.value === 'mosaicBrush') command({action:'mosaicBrushWidth', value:mosaicBrushWidth.value + delta})
  else command({action:'mosaicStrength', value:strengths.value[mosaicEffect.value] + delta})
}
function output(action: string) { if (props.recording || props.busy) return; finishWatermark(); finishText(); cancelGesture(); emit('output', action) }
function escape(): boolean {
  if (watermarkEditing.value) { finishWatermark(); return true }
  if (clearConfirm.value) { clearConfirm.value = false; return true }
  if (finishPolyline(true)) return true
  if (textEdit.value) { finishText(); return true }
  if (gesture) { cancelGesture(); return true }
  if (toolbar.value?.escape()) return true
  if (selected.value) { selected.value = undefined; return true }
  if (tool.value) { tool.value = null; return true }
  return false
}
function nudge(item: Annotation, key: string) {
  item.x += key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0
  item.y += key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0
  if (item.textStyle && (key === 'ArrowLeft' || key === 'ArrowRight')) layoutText(item)
}
const clearConfirm = ref(false)
function clearAnnotations() {
  finishWatermark()
  finishPolyline(true); finishText(); cancelGesture(); objects.value = []; selected.value = undefined
  history.undo = []; history.redo = []; revision.value++; clearConfirm.value = false; emit('changed'); draw()
  syncWatermark()
}
function key(event: KeyboardEvent): boolean {
  if (props.busy || event.isComposing) return false
  const cancel = shortcutMatches(props.shortcutScope === 'pin' ? 'pin.close' : 'capture.cancel', event)
  if (clearConfirm.value) { if (cancel) clearConfirm.value = false; event.preventDefault(); return true }
  if (watermarkEditing.value) { if (cancel) finishWatermark(); return true }
  const textDirection = shortcutDirection('annotation.text', event)
  const direction = shortcutDirection('annotation.move', event)
  const nextTool = toolButtons.find(button => shortcutMatches(`annotation.${button.id}`, event))
  if (textDirection && textEdit.value && (event.ctrlKey || event.altKey || event.metaKey || event.key.length > 1)) {
    nudge(textEdit.value.item,textDirection)
    draw()
    event.preventDefault(); event.stopPropagation()
    return true
  }
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) {
    if (cancel && textEdit.value && (event.ctrlKey || event.altKey || event.metaKey || event.key.length > 1)) { event.preventDefault(); event.stopPropagation(); finishText(); return true }
    return false
  }
  let handled = true
  if (cancel) handled = escape()
  else if (shortcutMatches('capture.finish', event) && polyline) finishPolyline()
  else if (shortcutMatches('annotation.variant', event) && (tool.value === 'rect' || tool.value === 'ellipse')) changeVariant(tool.value === 'rect' ? 'ellipse' : 'rect')
  else if (shortcutMatches('annotation.undo', event)) undo()
  else if (shortcutMatches('annotation.redo', event)) redo()
  else if (shortcutMatches('annotation.clear', event)) { finishText(); cancelGesture(); clearConfirm.value = true }
  else if (shortcutMatches('annotation.highlighter', event)) changeVariant('highlighter')
  else if (shortcutMatches('annotation.spotlight', event)) changeVariant('spotlight')
  else if (shortcutMatches('annotation.watermark', event)) changeVariant('watermark')
  else if (shortcutMatches('annotation.text', event)) { if (tool.value === 'text') choose('text'); else changeVariant('text') }
  else if (shortcutMatches(`${props.shortcutScope ?? 'capture'}.ocr`, event)) output('ocr-copy')
  else if (shortcutMatches(`${props.shortcutScope ?? 'capture'}.copy`, event)) output('copy')
  else if (shortcutMatches(`${props.shortcutScope ?? 'capture'}.save`, event)) output('png')
  else if (shortcutMatches('capture.pin', event)) output('pin')
  else if (shortcutMatches('annotation.delete', event) && selected.value) { finishText(); remove() }
  else if (shortcutMatches('capture.finish', event)) output(props.defaultAction ?? 'copy')
  else if (props.inline && shortcutMatches('capture.long', event)) { finishText(); emit('long', false) }
  else if (shortcutMatches('annotation.polyline', event)) changeVariant('polyline')
  else if (nextTool) choose(nextTool.id)
  else if (direction && selectedItem.value && selectedItem.value.kind !== 'mosaicBrush' && !gesture) {
    const before = beforeChange(objects.value, selected.value), item = objects.value.find(item => item.id === selected.value)!
    nudge(item,direction); commit(before)
  } else handled = false
  if (handled) event.preventDefault()
  return handled
}
async function encodePin(surface: HTMLCanvasElement): Promise<Blob | null> {
  const bitmap = await createImageBitmap(surface)
  let worker: Worker | undefined
  try {
    const encoder = worker = new Worker(new URL('./encode-pin.worker.ts', import.meta.url), { type: 'module' })
    return await new Promise<Blob | null>(resolve => {
      encoder.onmessage = event => resolve(event.data)
      encoder.onerror = () => resolve(null)
      encoder.postMessage(bitmap, [bitmap])
    })
  } catch {
    return null
  } finally {
    bitmap.close()
    worker?.terminate()
  }
}
async function payload(action: string, selection?: { id: string; rectangle: number[] }) {
  finishWatermark()
  finishPolyline(); finishText(); cancelGesture()
  let pixels: Uint8Array<ArrayBuffer> = new Uint8Array()
  if (objects.value.length) {
    // A lost WebKit backing store can become readable but empty. Export into
    // a fresh readable canvas from the original image and annotation document.
    let surface = isMac ? document.createElement('canvas') : canvas.value!
    let original: HTMLCanvasElement | undefined
    const restore = async () => {
      if (original) original.width = original.height = 0
      original = await props.restoreImage?.()
      if (!canvas.value) throw Error('图片编辑器已关闭')
      surface.width = surface.height = 0
      surface = document.createElement('canvas')
      surface.width = props.crop.width; surface.height = props.crop.height
      surface.getContext('2d', { willReadFrequently: true })
      render(surface, original ?? props.image, objects.value, props.crop, props.recording)
      return surface
    }
    try {
      if (isMac) await restore()
      else draw()
      const encoded = !isMac && action === 'pin' && selection ? await encodePin(surface).catch(() => null) : null
      const blob = encoded ?? await canvasPng(surface, restore, !!props.restoreImage)
      pixels = new Uint8Array(await blob.arrayBuffer())
    } finally {
      if (isMac) surface.width = surface.height = 0
      if (original) original.width = original.height = 0
    }
  }
  return outputPayload(action,{version:1,revision:revision.value,objects:objects.value,appearance:appearance.value},pixels,selection)
}
watch(() => props.crop, (next, old) => {
  // Focus/UI updates can replace the prop object without changing the crop.
  // Only an actual geometry change should cancel a stroke or commit text.
  if (old && next.x === old.x && next.y === old.y && next.width === old.width && next.height === old.height) return
  finishWatermark()
  finishPolyline(); finishText(); cancelGesture()
  if (old && (next.x !== old.x || next.y !== old.y)) {
    const translate = (items: Annotation[]) => items.forEach(item => { item.x += old.x - next.x; item.y += old.y - next.y })
    translate(objects.value); history.translate(old.x - next.x, old.y - next.y)
  }
  revision.value++; void nextTick(draw)
})
onMounted(()=>{
  if (props.inline && !props.recording && !props.initial && loadWatermarkPreferences().auto) activateWatermark()
  draw()
})
onBeforeUnmount(() => { drawing.cancel(); releaseBrush(); if (canvas.value) canvas.value.width = canvas.value.height = 0 })
const toolbarState = computed<ToolbarState>(() => ({
  supportsLongScreenshot: props.supportsLongScreenshot,
  watermark:{...watermark.value}, watermarkEditing:watermarkEditing.value,
  polygon: polygonMode.value, tool: tool.value, styleTool: styleTool.value, textStyle:{...textStyle.value}, variants: {...variants.value}, filled: filled.value,
  lineStyle: styleTool.value === 'polyline' ? polylineStyle.value : lineStyle.value, arrowStyle: arrowStyle.value, cornerRadius: Math.min(maxRadius.value,cornerRadius.value), maxRadius: maxRadius.value,
  nextNumber: nextNumber.value, color: styleTool.value === 'highlighter' ? highlighterColor.value : color.value,
  width: styleTool.value === 'highlighter' ? highlighterWidth.value : width.value,
  mosaicEffect: mosaicEffect.value, mosaicStrength: strengths.value[mosaicEffect.value], mosaicBrushWidth: mosaicBrushWidth.value,
  undo: drawingPolyline.value || !!history.undo.length, redo: !drawingPolyline.value && !!history.redo.length,
  annotated: drawingPolyline.value || !!objects.value.length, inline: !!props.inline, busy: props.busy || clearConfirm.value, defaultAction: props.defaultAction, shortcutScope: props.shortcutScope,
}))
watch(toolbarState, state=>emit('toolbar',state),{immediate:true})
watch(tool, () => { elementRequest++; brushPosition.value = undefined })
let strengthRevision = -1
let textSlider: { field: string; revision: number; id?: string } | undefined
function setTextStyle(key: string, value: ToolbarCommand['value'], preview = false) {
  if (styleTool.value !== 'text' || !Object.hasOwn(defaultTextStyle,key)) return
  const field = key as keyof TextStyle
  if (typeof value !== typeof defaultTextStyle[field]) return
  if (typeof value === 'number' && !Number.isFinite(value)) return
  if (key.endsWith('Color') && !/^#[0-9a-f]{6}$/i.test(String(value))) return
  const merge = preview && textSlider?.field === key && textSlider.revision === revision.value && textSlider.id === selected.value
  textSlider = undefined
  if (textStyle.value[field] === value) return
  textStyle.value = { ...textStyle.value, [key]:value }
  restyle({textStyle:{...textStyle.value}},merge)
  if (preview) textSlider = {field:key,revision:revision.value,id:selected.value}
}
function command({action,value}: ToolbarCommand) {
  if (clearConfirm.value) return
  if(props.busy)return
  if (action.startsWith('watermark.')) { watermarkCommand(action.slice(10),value); return }
  finishWatermark()
  if (action.startsWith('textPreview.')) { setTextStyle(action.slice(12),value,true); return }
  if (action.startsWith('text.')) { setTextStyle(action.slice(5),value); return }
  const mergeStrength = action === 'previewStrength' && strengthRevision === revision.value
  strengthRevision = -1
  switch(action) {
    case 'polygon': changeVariant('polyline'); polygonMode.value = true; break
    case 'interact': case 'select': refresh(); tool.value = null; selected.value = undefined; break
    case 'clear': clearAnnotations(); break
    case 'choose': {
      const button = toolButtons.find(item => item.id === value)
      if (button) choose(button.id)
      break
    }
    case 'variant': {
      const variant = Object.values(toolVariants).flat().find(option => option === value)
      if (variant) changeVariant(variant)
      break
    }
    case 'lineStyle':
      if (styleTool.value && supportsLine(styleTool.value) && typeof value === 'string' && Object.hasOwn(styleTool.value === 'polyline' ? polylineStyles : lineStyles,value)) {
        const target = styleTool.value === 'polyline' ? polylineStyle : lineStyle
        target.value = value as LineStyle
        if (value === 'fill' && selectedItem.value && selectedItem.value.points.length < 3) selected.value = undefined
        restyle({lineStyle: target.value})
      }
      break
    case 'arrowStyle':
      if (styleTool.value === 'arrow' && typeof value === 'string' && Object.hasOwn(arrowStyles,value)) {
        arrowStyle.value = value as ArrowStyle; restyle({arrowStyle: arrowStyle.value})
      }
      break
    case 'radius':
      if (styleTool.value === 'rect' && typeof value === 'number' && Number.isFinite(value)) {
        cornerRadius.value = Math.max(0,Math.min(Math.round(value),maxRadius.value)); restyle({cornerRadius: cornerRadius.value})
      }
      break
    case 'mosaicEffect':
      if (toolGroup(styleTool.value) === 'mosaic' && (value === 'pixelate' || value === 'blur') && value !== mosaicEffect.value) {
        mosaicEffect.value = value
        restyle({ mosaicEffect: value, mosaicStrength: strengths.value[value] })
      }
      break
    case 'previewStrength':
    case 'mosaicStrength':
      if (toolGroup(styleTool.value) === 'mosaic' && typeof value === 'number' && Number.isFinite(value)) {
        const strength = Math.max(1, Math.min(64, Math.round(value)))
        if (strength !== strengths.value[mosaicEffect.value]) {
          strengths.value[mosaicEffect.value] = strength
          restyle({ mosaicEffect: mosaicEffect.value, mosaicStrength: strength }, mergeStrength)
          if (action === 'previewStrength' && selectedItem.value) strengthRevision = revision.value
        }
      }
      break
    case 'mosaicBrushWidth':
      if (styleTool.value === 'mosaicBrush' && typeof value === 'number' && Number.isFinite(value)) {
        mosaicBrushWidth.value = Math.max(1, Math.min(128, Math.round(value)))
        restyle({ width: mosaicBrushWidth.value })
      }
      break
    case 'number': if (typeof value === 'number' && Number.isInteger(value)) numberOverride.value = Math.max(1, Math.min(99999, value)); break
    case 'fill': {
      if (styleTool.value !== 'rect' && styleTool.value !== 'ellipse') break
      filled.value = value === true
      restyle({filled: filled.value})
      break
    }
    case 'color':
      if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) {
        const target = styleTool.value === 'highlighter' ? highlighterColor : color
        target.value = value; restyle({ color: value })
      }
      break
    case 'width': {
      const target = styleTool.value === 'highlighter' ? highlighterWidth : width
      target.value = Math.max(1,Math.min(32,Number(value)||1)); restyle({width: target.value});break
    }
    case 'undo': undo();break
    case 'redo': redo();break
    case 'output': output(String(value));break
    case 'cancel': emit('cancel');break
    case 'long': finishText();emit('long',!!value);break
  }
}
function refresh() { finishWatermark(); finishPolyline(); finishText(); cancelGesture(); draw() }
const modalOpen = computed(()=>clearConfirm.value || watermarkEditing.value)
defineExpose({ command, toolbarState, payload, key, escape, tool, selected, objects, finishText, choose, toolbarSize, refresh, modalOpen })
</script>

<template>
  <div class="annotation-editor" :class="{ inline }" :style="!inline ? { padding: `${borderPadding(appearance) * scale}px` } : undefined">
    <div class="annotation-surface" :style="{ width: `${crop.width * scale}px`, height: `${crop.height * scale}px` }" @contextmenu="contextMenu" @wheel="surfaceWheel" @pointerleave="brushPosition=undefined">
      <canvas ref="canvas" tabindex="-1" :style="{ ...decoration, width: '100%', height: '100%', cursor: !tool || tool === 'watermark' ? 'default' : tool === 'text' ? 'text' : 'crosshair' }" @pointerdown.stop="down" @pointermove="move" @pointerup="up" @pointercancel="cancelGesture" @dblclick.stop="finishPolyline() || (!tool && !selected && output(defaultAction ?? 'copy'))" />
      <div v-if="hasShapeControls && selectedItem" class="shape-overlay"><ShapeControls :item="selectedItem" :scale="scale" @start="startControl" @straighten="straightenArrow" /></div>
      <div v-else-if="selectedBox && !textEdit && explicitlySelected" class="annotation-selected" :style="{ left: `${selectedBox.x * scale - 3}px`, top: `${selectedBox.y * scale - 3}px`, width: `${selectedBox.w * scale + 6}px`, height: `${selectedBox.h * scale + 6}px` }" />
      <div v-if="tool === 'mosaicBrush' && brushPosition" class="brush-overlay"><i :style="{left:brushPosition[0]*scale+'px',top:brushPosition[1]*scale+'px',width:mosaicBrushWidth*scale+'px',height:mosaicBrushWidth*scale+'px'}" /></div>
      <textarea v-if="textEdit" ref="textField" :value="textEdit.item.text" class="annotation-text" aria-label="标注文字" spellcheck="false" maxlength="1000" :style="fieldStyle" @input="inputText" @pointerdown.stop @keydown="key" />
    </div>
    <AnnotationToolbar v-if="!externalToolbar" ref="toolbar" :state="toolbarState" :toolbar-style="toolbarStyle" @command="command" @resize="toolbarSize=$event" />
    <div v-if="clearConfirm" class="clear-backdrop" @pointerdown.stop @pointermove.stop @pointerup.stop @contextmenu.prevent.stop><div class="clear-confirm" role="alertdialog" aria-label="清空全部标注"><p>清空全部标注和撤销记录？此操作无法撤销。</p><button @click="clearConfirm = false">取消</button><button @click="clearAnnotations">清空标注</button></div></div>
  </div>
</template>

<style scoped>
.clear-backdrop{position:fixed;inset:0;z-index:100;background:#0005;display:grid;place-items:center}.clear-confirm{padding:20px;background:#252a32;color:white;border:1px solid #ffffff40;border-radius:8px;font-size:13px}.clear-confirm button{margin:12px 8px 0 0;padding:7px 14px;background:#ffffff20;color:inherit;border:0;border-radius:4px}
.shape-overlay { position:absolute; z-index:5; inset:0; overflow:hidden; pointer-events:none; }
.brush-overlay { position:absolute; inset:0; overflow:hidden; pointer-events:none; }
.brush-overlay i { display:block; position:absolute; transform:translate(-50%,-50%); border:1px solid white; outline:1px solid #333; border-radius:50%; box-sizing:border-box; }
.annotation-editor { position: relative; }.annotation-surface { position: relative; }.annotation-surface canvas { display: block; touch-action: none; }.annotation-selected { position: absolute; pointer-events: none; border: 1px dashed #2586ff;  }
.annotation-text, .annotation-text:focus-visible { position:absolute; z-index:4; margin:0; box-sizing:border-box; border:0; outline:0; border-radius:0; background:transparent; color:transparent; resize:none; overflow:hidden; white-space:pre-wrap; overflow-wrap:break-word; tab-size:4; }
.annotation-text::selection { background:#408cff65; color:transparent; }
</style>
