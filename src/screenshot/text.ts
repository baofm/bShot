import { defaultFontFamily } from '../platform.ts'
import type { Annotation } from './canvas'
import { arrowPaths } from './arrow'
import { rotateVector, type Point } from './shapeTransform'

export const defaultTextStyle = {
  family: defaultFontFamily, size: 24, bold: false, italic: false, outline: false,
  outlineColor: '#ffffff', outlineWidth: 2, background: false,
  backgroundColor: '#ffffff', opacity: 100, radius: 5, padding: 10,
}
export type TextStyle = typeof defaultTextStyle
export const textStyleOf = (item: Annotation) => item.textStyle ?? { ...defaultTextStyle, size: Math.max(16, item.width * 6) }
export const textInset = (style: TextStyle) => (style.background ? style.padding : 0) + (style.outline ? style.outlineWidth : 0)
export function textFont(style: TextStyle) {
  return [style.italic ? 'italic' : 'normal', style.bold ? 'bold' : 'normal', style.size + 'px', JSON.stringify(style.family) + ', sans-serif'].join(' ')
}

// Use the WebView's line breaking rules so punctuation, long words and emoji
// wrap at the same positions as in the native textarea.
let probe: HTMLDivElement | undefined
const wrapCache = new Map<string, string[]>()
function wrapParagraph(paragraph: string, font: string, width: number) {
  const key = JSON.stringify([paragraph, font, width])
  const cached = wrapCache.get(key)
  if (cached) return cached
  if (!probe) {
    probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;white-space:pre-wrap;overflow-wrap:break-word;tab-size:4;contain:layout style paint'
    document.body.appendChild(probe)
  }
  probe.style.font = font
  probe.style.width = width + 'px'
  const node = document.createTextNode(paragraph)
  probe.replaceChildren(node)
  const range = document.createRange(), lines: string[] = []
  let start = 0
  while (start < paragraph.length) {
    range.setStart(node, start)
    range.setEnd(node, start + 1)
    const top = range.getBoundingClientRect().top
    let lo = start + 1, hi = paragraph.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      range.setStart(node, mid - 1)
      range.setEnd(node, mid)
      if (range.getBoundingClientRect().top < top + parseFloat(probe.style.fontSize) * .6) lo = mid
      else hi = mid - 1
    }
    lines.push(paragraph.slice(start, lo))
    start = lo
  }
  if (wrapCache.size >= 128) wrapCache.delete(wrapCache.keys().next().value!)
  wrapCache.set(key, lines)
  return lines
}

function linesFor(ctx: CanvasRenderingContext2D, text: string, width: number) {
  return text.split('\n').flatMap(line => ctx.measureText(line).width <= width ? [line] : wrapParagraph(line, ctx.font, width))
}
export function sizeText(ctx: CanvasRenderingContext2D, item: Annotation, maxWidth: number) {
  const style = textStyleOf(item), inset = textInset(style)
  ctx.font = textFont(style)
  const natural = Math.max(style.size * .6, ...item.text.split('\n').map(line => ctx.measureText(line).width))
  const width = Math.max(1, Math.min(Math.ceil(natural) + 1, Math.floor(maxWidth - inset * 2)))
  item.w = width + 2 * inset
  item.h = linesFor(ctx, item.text, width).length * style.size * 1.3 + 2 * inset
}
export function textLocal(item: Annotation, x: number, y: number): Point {
  const [dx,dy] = rotateVector(x - item.x - item.w/2, y - item.y - item.h/2, -(item.rotation ?? 0))
  return [item.w/2 + dx, item.h/2 + dy]
}
export function caretAt(ctx: CanvasRenderingContext2D, item: Annotation, point: Point) {
  const [x,y] = textLocal(item, ...point), style = textStyleOf(item), inset = textInset(style)
  ctx.font = textFont(style)
  const row = Math.max(0, Math.floor((y - inset) / (style.size * 1.3)))
  let offset = 0, index = 0
  for (const paragraph of item.text.split('\n')) {
    for (const line of linesFor(ctx, paragraph, Math.max(1,item.w - inset*2))) {
      if (index++ === row) {
        let prefix = '', previous = 0
        for (const letter of line) {
          const next = ctx.measureText(prefix + letter).width
          if (x - inset <= (previous + next)/2) break
          prefix += letter
          previous = next
        }
        return offset + prefix.length
      }
      offset += line.length
    }
    offset++
  }
  return item.text.length
}
function pointerShape(item: Annotation) {
  if (!item.textPointer) return
  const [tx,ty] = item.textPointer
  const dx = tx - item.w/2, dy = ty - item.h/2
  const ratio = Math.max(Math.abs(dx)/(item.w/2 || 1), Math.abs(dy)/(item.h/2 || 1))
  if (ratio <= 1) return
  const x = item.w/2 + dx/ratio, y = item.h/2 + dy/ratio
  return arrowPaths({ x, y, w: tx-x, h: ty-y, width: Math.max(1,textStyleOf(item).size/9), arrowStyle:'tapered' }).filled
}
export function hitText(ctx: CanvasRenderingContext2D, item: Annotation, x: number, y: number, tolerance: number) {
  const [lx,ly] = textLocal(item,x,y)
  if (lx >= -tolerance && ly >= -tolerance && lx <= item.w+tolerance && ly <= item.h+tolerance) return true
  const pointer = pointerShape(item)
  if (!pointer) return false
  const path = new Path2D(pointer)
  return ctx.isPointInPath(path,lx,ly) || ctx.isPointInStroke(path,lx,ly)
}
export function drawText(ctx: CanvasRenderingContext2D, item: Annotation) {
  const style = textStyleOf(item), inset = textInset(style)
  ctx.translate(item.x + item.w/2, item.y + item.h/2)
  ctx.rotate((item.rotation ?? 0)*Math.PI/180)
  ctx.translate(-item.w/2, -item.h/2)
  const pointer = pointerShape(item)
  if (pointer) ctx.fill(new Path2D(pointer))
  ctx.font = textFont(style)
  if (!item.textStyle) {
    ctx.textBaseline = 'top'
    item.text.split('\n').forEach((line,i) => ctx.fillText(line,0,i*style.size*1.3))
    return
  }
  if (style.background) {
    ctx.fillStyle = style.backgroundColor
    ctx.globalAlpha = style.opacity/100
    ctx.beginPath()
    ctx.roundRect(0,0,item.w,item.h,Math.min(style.radius,item.w/2,item.h/2))
    ctx.fill()
    ctx.globalAlpha = 1
  }
  ctx.fillStyle = item.color
  ctx.strokeStyle = style.outlineColor
  ctx.lineWidth = style.outlineWidth*2
  ctx.textBaseline = 'alphabetic'
  const metrics = ctx.measureText('Mg'), height = style.size*1.3
  const baseline = (height + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent)/2
  const lines = linesFor(ctx,item.text,Math.max(1,item.w - inset*2))
  lines.forEach((line,index) => {
    const y = inset + baseline + index*height
    if (style.outline) ctx.strokeText(line,inset,y)
    ctx.fillText(line,inset,y)
  })
}
