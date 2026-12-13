<script setup lang="ts">
import { shortcutMatches, gestureMatches } from '../builtin-shortcut-runtime'
import { isCopyShortcut } from '../platform'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { invoke } from '../api/invoke'
import { colors, lineQuad, markLabels, type Glyph, type Mark, type Point, type Quad, type SelectionMenu } from './pinText'
import type { ToolbarCommand } from './toolbar'

const props = defineProps<{
  lines: Glyph[][]
  width: number
  height: number
  busy: boolean
  applyMark: (quads: Quad[], mark: Mark, color: string, ids: string[]) => Promise<void>
}>()
const emit = defineEmits<{ drag: [event: PointerEvent]; error: [reason: unknown] }>()
const svg = ref<SVGSVGElement>()
const anchor = ref<number>(), focus = ref<number>()
const open = ref(false), style = ref<Mark>(), color = ref(colors[0]!)
let ids: string[] = []
let dragging: number | undefined
let moved = false
let translating = false
let start: Point = [0, 0]
let menuQueue = Promise.resolve(), markQueue = Promise.resolve()

const rows = computed(() => {
  let first = 0
  return props.lines.filter(line => line.length).map(line => {
    const row = { line, first, points: lineQuad(line) }
    first += line.length
    return row
  })
})

const selection = computed(() => {
  if (anchor.value === undefined || focus.value === undefined) return []
  const lo = Math.min(anchor.value, focus.value), hi = Math.max(anchor.value, focus.value)
  return rows.value.flatMap(({ line, first }) => {
    const begin = Math.max(0, lo - first), end = Math.min(line.length, hi - first)
    return begin < end ? [line.slice(begin, end)] : []
  })
})
const quads = computed(() => selection.value.map(lineQuad))

function point(event: PointerEvent): Point {
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.value!.getScreenCTM()!.inverse())
  return [p.x, p.y]
}

type Row = typeof rows.value[number]

function insertion(row: Row, [x, y]: Point) {
  const [a, b, c, d] = row.points
  const dx = (b[0] + c[0] - a[0] - d[0]) / 2, dy = (b[1] + c[1] - a[1] - d[1]) / 2
  const next = row.line.findIndex(({ points: q }) => {
    const cx = (q[0][0] + q[2][0]) / 2, cy = (q[0][1] + q[2][1]) / 2
    return (x - cx) * dx + (y - cy) * dy < 0
  })
  return row.first + (next < 0 ? row.line.length : next)
}

function nearest(p: Point) {
  let best = rows.value[0]!, min = Infinity
  for (const row of rows.value) {
    const [a, b, c, d] = row.points
    const x = (a[0] + d[0]) / 2, y = (a[1] + d[1]) / 2
    const dx = (b[0] + c[0]) / 2 - x, dy = (b[1] + c[1]) / 2 - y
    const t = Math.max(0, Math.min(1, ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy || 1)))
    const distance = Math.hypot(p[0] - x - t * dx, p[1] - y - t * dy)
    if (distance < min) {
      best = row
      min = distance
    }
  }
  return insertion(best, p)
}

function menu(anchor: number[] | null, state: SelectionMenu | null) {
  menuQueue = menuQueue.then(() => invoke<void>('pin_selection_menu', { anchor, state })).catch(reason => emit('error', reason))
}

function showMenu() {
  if (!quads.value.length) return
  const points = quads.value.flat(), xs = points.map(p => p[0]), ys = points.map(p => p[1])
  const normalized = [
    (Math.min(...xs) + Math.max(...xs)) / (2 * props.width),
    Math.min(...ys) / props.height,
    Math.max(...ys) / props.height,
  ]
  open.value = true
  menu(normalized.map(n => Math.min(1, Math.max(0, n))), { mark: style.value, color: color.value })
}

function clear() {
  if (open.value) menu(null, null)
  open.value = false
  anchor.value = focus.value = dragging = undefined
  style.value = undefined
  ids = []
}

function down(event: PointerEvent, index: number) {
  if (event.button !== 0 || props.busy) return
  clear()
  if (gestureMatches('pin.move', event)) {
    emit('drag', event)
    return
  }
  event.preventDefault()
  dragging = event.pointerId
  start = [event.clientX, event.clientY]
  moved = false
  anchor.value = focus.value = insertion(rows.value[index]!, point(event))
  svg.value!.setPointerCapture(event.pointerId)
}

function move(event: PointerEvent) {
  if (event.pointerId !== dragging) return
  if (!moved && Math.hypot(event.clientX - start[0], event.clientY - start[1]) < 2) return
  moved = true
  focus.value = nearest(point(event))
}

function up(event: PointerEvent) {
  if (event.pointerId !== dragging) return
  move(event)
  dragging = undefined
  if (moved && selection.value.length) showMenu()
  else clear()
}

async function copy() {
  const text = selection.value.map(line => line.map(glyph => glyph.text).join('')).join('\n')
  // A copy gesture may arrive before pointerup has opened the selection menu.
  if (!open.value) showMenu()
  try {
    await menuQueue
    await invoke('image_preview_toolbar', { action: 'copy-selection', value: text })
    clear()
  } catch (reason) { emit('error', reason) }
}

function copySelection() {
  if (props.busy || !selection.value.length) return false
  void copy()
  return true
}

async function translate() {
  if (translating || props.busy) return
  const text = selection.value.map(line => line.map(glyph => glyph.text).join('')).join('\n')
  if (!text.trim()) return
  translating = true
  try {
    await menuQueue
    await invoke('image_preview_toolbar', { action: 'translate-selection', value: text })
    clear()
  } catch (reason) { emit('error', reason) }
  finally { translating = false }
}

function command({ action, value }: ToolbarCommand) {
  if (!open.value) return
  if (action === 'selectionCopy') { void copy(); return }
  if (action === 'selectionTranslate') { void translate(); return }
  if (action === 'selectionClose') { clear(); return }
  const geometry = quads.value
  if (!ids.length) ids = geometry.map(() => crypto.randomUUID())
  const group = ids
  // Color and style changes for this selection replace the same annotations.
  markQueue = markQueue.then(async () => {
    if (group !== ids) return
    let mark = style.value, nextColor = color.value
    if (action === 'selectionMark' && typeof value === 'string' && Object.hasOwn(markLabels, value)) {
      mark = value as Mark
      nextColor = mark === 'highlight' ? colors[4]! : colors[0]!
    } else if (action === 'selectionColor' && typeof value === 'string' && colors.includes(value)) {
      nextColor = value
    } else return
    if (!mark) return
    await props.applyMark(geometry, mark, nextColor, group)
    if (group !== ids) return
    style.value = mark
    color.value = nextColor
    showMenu()
  }).catch(reason => emit('error', reason))
}

function key(event: KeyboardEvent) {
  if (shortcutMatches('pin.selectAll', event) && rows.value.length) {
    clear()
    anchor.value = 0
    const last = rows.value.at(-1)!
    focus.value = last.first + last.line.length
    showMenu()
  } else if ((isCopyShortcut(event) || shortcutMatches('pin.copy', event)) && copySelection()) {
  } else if (shortcutMatches('pin.close', event) && open.value) {
    clear()
  } else return false
  event.preventDefault()
  return true
}

watch(() => props.lines, clear)
onBeforeUnmount(clear)
defineExpose({ clear, command, key, copy: copySelection })
</script>
<template>
  <svg ref="svg" class="pin-text-layer" :viewBox="`0 0 ${width} ${height}`" @pointermove="move" @pointerup="up" @pointercancel="clear">
    <polygon v-for="(row, index) in rows" :key="row.first" class="pin-text-line" :points="row.points.join(' ')" @pointerdown.stop="down($event, index)" />
    <polygon v-if="!style" v-for="(quad, i) in quads" :key="'s' + i" :points="quad.join(' ')" class="pin-text-selected" />
  </svg>
</template>
<style scoped>
.pin-text-layer { position: absolute; inset: var(--pin-margin); width: calc(100% - 2 * var(--pin-margin)); height: calc(100% - 2 * var(--pin-margin)); pointer-events: none; overflow: hidden; }
.pin-text-line { fill: transparent; pointer-events: all; cursor: text; touch-action: none; }
.pin-text-selected { fill: #338bff65; pointer-events: none; }
</style>
