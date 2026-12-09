import { arrowPaths, type ArrowStyle } from './arrow'
import { drawText, hitText, type TextStyle } from './text'
import { drawWatermark, type WatermarkStyle } from './watermark'
export { arrowStyles, type ArrowStyle } from './arrow'
export type Tool = 'rect' | 'ellipse' | 'spotlight' | 'arrow' | 'polyline' | 'pen' | 'highlighter' | 'text' | 'watermark' | 'serial' | 'mosaic' | 'mosaicBrush' | 'eraser' | 'eraserRect'
export const lineStyles = { solid: '实线', dashed: '虚线', dotted: '点线', dashDot: '点划线', dashDotDot: '双点划线' } as const
export const polylineStyles = { ...lineStyles, wave: '波浪线', fill: '填充' } as const
export const dashPatterns = { solid: [], dashed: [4, 2.5], dotted: [0, 2.5], dashDot: [4, 2.5, 0, 2.5], dashDotDot: [4, 2.5, 0, 2.5, 0, 2.5] } satisfies Record<keyof typeof lineStyles, number[]>
export type LineStyle = keyof typeof polylineStyles
export type MosaicEffect = 'pixelate' | 'blur'
export const hasCorners = (kind?: Tool) => kind === 'rect' || kind === 'mosaic'
export const supportsLine = (kind: Tool) => ['rect', 'ellipse', 'arrow', 'pen', 'polyline'].includes(kind)
export interface Annotation {
  id: string; kind: Tool; x: number; y: number; w: number; h: number
  color: string; width: number; text: string; points: [number, number][]
  number?: number; filled?: boolean
  lineStyle?: LineStyle; cornerRadius?: number; arrowStyle?: ArrowStyle; rotation?: number
  arrowBend?: [number, number]
  textStyle?: TextStyle; textPointer?: [number, number]
  watermark?: WatermarkStyle
  mosaicEffect?: MosaicEffect; mosaicStrength?: number
  mosaicGrid?: 'image'
}
export interface PictureDocument { version: number; revision: number; objects: Annotation[]; appearance?: import('./appearance').Appearance }
export const cloneObjects = (objects: Annotation[]): Annotation[] => JSON.parse(JSON.stringify(objects))
export const usesStroke = (kind: Tool) => kind === 'pen' || kind === 'eraser' || kind === 'mosaicBrush'
// Older mosaic documents stored both the brush diameter and block size as width * 4.
const brushRadius = (item: Annotation) => item.kind === 'mosaicBrush' && item.mosaicStrength !== undefined ? item.width / 2 : item.width * 2
export const mosaicStrengthOf = (item: Annotation) => item.mosaicStrength ?? Math.max(2, item.width)
const serialRadius = (item: Annotation) => Math.max(9, item.width * 3)
export function bounds(item: Annotation) {
  if ((usesStroke(item.kind) || item.kind === 'polyline') && item.points.length) {
    const xs = item.points.map(p => p[0] + item.x), ys = item.points.map(p => p[1] + item.y)
    const r = item.kind === 'pen' || item.kind === 'polyline' ? item.width / 2 : brushRadius(item)
    return { x: Math.min(...xs) - r, y: Math.min(...ys) - r, w: Math.max(...xs) - Math.min(...xs) + 2*r, h: Math.max(...ys) - Math.min(...ys) + 2*r }
  }
  if (item.kind === 'serial') {
    const r = serialRadius(item)
    const left = Math.min(-r, item.w), top = Math.min(-r, item.h)
    return { x: item.x + left, y: item.y + top, w: Math.max(r, item.w) - left, h: Math.max(r, item.h) - top }
  }
  return { x: Math.min(item.x, item.x + item.w), y: Math.min(item.y, item.y + item.h), w: Math.abs(item.w), h: Math.abs(item.h) }
}
// A union of round-ended segments works as a clip for both painting operations,
// including when a stroke doubles back or crosses itself.
function brushPath(item: Annotation) {
  const path = new Path2D(), radius = brushRadius(item)
  let x = item.x, y = item.y
  for (const [dx, dy] of item.points) {
    const nx = item.x + dx, ny = item.y + dy
    if (x === nx && y === ny) continue
    const a = Math.atan2(ny - y, nx - x) - Math.PI / 2
    path.moveTo(x + radius * Math.cos(a), y + radius * Math.sin(a))
    path.arc(nx, ny, radius, a, a + Math.PI)
    path.arc(x, y, radius, a + Math.PI, a + 2 * Math.PI)
    path.closePath()
    x = nx; y = ny
  }
  return path
}
function geometryPath(item: Annotation) {
  const b = bounds(item), path = new Path2D()
  if (item.kind === 'ellipse') path.ellipse(b.x + b.w/2, b.y + b.h/2, b.w/2, b.h/2, 0, 0, 2*Math.PI)
  else path.roundRect(b.x, b.y, b.w, b.h, Math.min(item.cornerRadius ?? 0, b.w/2, b.h/2))
  if (item.rotation) {
    const cx = b.x + b.w/2, cy = b.y + b.h/2, rotated = new Path2D()
    rotated.addPath(path, new DOMMatrix().translate(cx,cy).rotate(item.rotation).translate(-cx,-cy))
    return rotated
  }
  return path
}
function strokePath(item: Annotation) {
  const path = new Path2D()
  if (item.points.length) {
    const [firstX,firstY] = item.points[0]!
    path.moveTo(item.x + firstX, item.y + firstY)
    for (let i = 1; i < item.points.length; i++) {
      const [x,y] = item.points[i]!
      if (item.lineStyle === 'wave') {
        const [prevX,prevY] = item.points[i-1]!
        const dx = x-prevX, dy = y-prevY, length = Math.hypot(dx,dy)
        const halves = Math.min(2048, Math.max(1, Math.round(length / Math.max(6,item.width*2.5))))
        for (let j = 0; j < halves; j++) {
          const t = (j+.5)/halves, offset = (j%2 ? -1 : 1) * Math.min(length/halves, Math.max(3,item.width*1.5)) / (length || 1)
          path.quadraticCurveTo(item.x+prevX+dx*t-dy*offset, item.y+prevY+dy*t+dx*offset,
            item.x+prevX+dx*(j+1)/halves, item.y+prevY+dy*(j+1)/halves)
        }
      } else path.lineTo(item.x+x, item.y+y)
    }
    if (item.lineStyle === 'fill' && item.points.length >= 3) path.closePath()
  } else { path.moveTo(item.x,item.y); path.lineTo(item.x + item.w, item.y + item.h) }
  return path
}
function drawArrow(ctx: CanvasRenderingContext2D, item: Annotation) {
  const {shaft,outline,solid,filled,strokeWidth} = arrowPaths(item)
  ctx.lineWidth = strokeWidth
  if (shaft) ctx.stroke(new Path2D(shaft))
  if (outline) {
    ctx.lineWidth = Math.max(1,item.width/3)
    ctx.stroke(new Path2D(outline))
  }
  ctx.setLineDash([])
  if (solid) ctx.stroke(new Path2D(solid))
  if (filled) ctx.fill(new Path2D(filled))
}
// Hit-test continuous paths even when the visible outline has dash gaps.
export function hit(ctx: CanvasRenderingContext2D, objects: Annotation[], x: number, y: number, tolerance: number) {
  ctx.save()
  ctx.lineCap = ctx.lineJoin = 'round'
  try {
    return [...objects].reverse().find(item => {
      if (item.kind === 'watermark') return false
      ctx.lineWidth = item.width + 2 * tolerance
      if (item.kind === 'mosaic') {
        ctx.lineWidth = 2 * tolerance
      }
      if (hasCorners(item.kind) || item.kind === 'ellipse' || item.kind === 'spotlight') {
        const path = geometryPath(item)
        return ctx.isPointInPath(path,x,y) || ctx.isPointInStroke(path,x,y)
      }
      if (item.kind === 'serial' && Math.hypot(x - item.x,y - item.y) <= serialRadius(item) + tolerance) return true
      if (item.kind === 'arrow' || item.kind === 'serial') {
        const {shaft,outline,solid,filled} = arrowPaths(item)
        const body = new Path2D(filled + outline)
        return ctx.isPointInPath(body,x,y) || ctx.isPointInStroke(body,x,y) || ctx.isPointInStroke(new Path2D(shaft + solid),x,y)
      }
      if (item.kind === 'text') return hitText(ctx,item,x,y,tolerance)
      if (item.kind === 'eraserRect') {
        const b = bounds(item)
        return x >= b.x - tolerance && x <= b.x + b.w + tolerance && y >= b.y - tolerance && y <= b.y + b.h + tolerance
      }
      if (item.kind === 'eraser' || item.kind === 'mosaicBrush') ctx.lineWidth = 2 * (brushRadius(item) + tolerance)
      const path = strokePath(item)
      if (item.kind === 'polyline') return ctx.isPointInStroke(path,x,y) || (item.lineStyle === 'fill' && ctx.isPointInPath(path,x,y))
      return ctx.isPointInStroke(path,x,y) || Math.hypot(x-item.x,y-item.y) <= ctx.lineWidth/2
    })
  } finally { ctx.restore() }
}
function drawMosaic(ctx: CanvasRenderingContext2D, item: Annotation, box: ReturnType<typeof bounds>) {
  const angle = (item.rotation ?? 0) * Math.PI / 180
  const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle))
  const extraX = (cos * box.w + sin * box.h - box.w) / 2
  const extraY = (sin * box.w + cos * box.h - box.h) / 2
  const x = Math.max(0, Math.floor(box.x - extraX)), y = Math.max(0, Math.floor(box.y - extraY))
  const w = Math.min(ctx.canvas.width, Math.ceil(box.x + box.w + extraX)) - x
  const h = Math.min(ctx.canvas.height, Math.ceil(box.y + box.h + extraY)) - y
  if (w <= 0 || h <= 0) return

  if (item.kind === 'mosaicBrush') ctx.clip(brushPath(item))
  else if (item.mosaicStrength !== undefined || item.cornerRadius || item.rotation) ctx.clip(geometryPath(item))
  else { ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip() }
  paintMosaicRegion(ctx, ctx.canvas, item, x, y, w, h)
}
function paintMosaicRegion(ctx: CanvasRenderingContext2D, source: HTMLCanvasElement, item: Annotation, x: number, y: number, w: number, h: number) {
  const strength = mosaicStrengthOf(item), tile = document.createElement('canvas')
  if (item.mosaicEffect === 'blur') {
    // Sample the surrounding composited pixels and extend the image edges so the
    // blur kernel has an opaque input wherever the screenshot itself is opaque.
    const pad = Math.ceil(strength * 3)
    const left = x - pad, top = y - pad, right = x + w + pad, bottom = y + h + pad
    const sx = Math.max(0, left), sy = Math.max(0, top)
    const sw = Math.min(source.width, right) - sx, sh = Math.min(source.height, bottom) - sy
    // At high strengths, a reduced sampling surface keeps large blurred areas interactive.
    const step = Math.max(1, Math.floor(strength / 3))
    tile.width = Math.ceil((w + 2 * pad) / step); tile.height = Math.ceil((h + 2 * pad) / step)
    const input = tile.getContext('2d')!
    const scaleX = tile.width / (w + 2 * pad), scaleY = tile.height / (h + 2 * pad)
    const tx = Math.min(tile.width - 1, Math.round((sx - left) * scaleX))
    const ty = Math.min(tile.height - 1, Math.round((sy - top) * scaleY))
    const ex = Math.max(tx + 1, Math.round((sx + sw - left) * scaleX))
    const ey = Math.max(ty + 1, Math.round((sy + sh - top) * scaleY))
    input.imageSmoothingQuality = 'high'
    input.drawImage(source, sx, sy, sw, sh, tx, ty, ex - tx, ey - ty)
    input.imageSmoothingEnabled = false
    if (tx) input.drawImage(tile, tx, ty, 1, ey - ty, 0, ty, tx, ey - ty)
    if (ex < tile.width) input.drawImage(tile, ex - 1, ty, 1, ey - ty, ex, ty, tile.width - ex, ey - ty)
    if (ty) input.drawImage(tile, 0, ty, tile.width, 1, 0, 0, tile.width, ty)
    if (ey < tile.height) input.drawImage(tile, 0, ey - 1, tile.width, 1, 0, ey, tile.width, tile.height - ey)
    ctx.filter = `blur(${strength}px)`
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(tile, left, top, w + 2 * pad, h + 2 * pad)
  } else {
    const block = strength * 4
    tile.width = Math.max(1, Math.ceil(w / block)); tile.height = Math.max(1, Math.ceil(h / block))
    const input = tile.getContext('2d')!
    if (item.mosaicStrength !== undefined) {
      input.imageSmoothingQuality = 'high'
      ctx.globalCompositeOperation = 'copy'
    }
    input.drawImage(source, x, y, w, h, 0, 0, tile.width, tile.height)
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(tile, x, y, w, h)
  }
  tile.width = tile.height = 0
}
export function startMosaicBrush(canvas: HTMLCanvasElement) {
  const base = document.createElement('canvas')
  base.width = canvas.width; base.height = canvas.height
  base.getContext('2d')!.drawImage(canvas, 0, 0)
  return { base, tiles: new Map<number, HTMLCanvasElement>(), effect: '', strength: 0, previousBox: undefined as ReturnType<typeof bounds> | undefined }
}
export function drawMosaicBrush(ctx: CanvasRenderingContext2D, item: Annotation, preview?: ReturnType<typeof startMosaicBrush>) {
  const box = bounds(item)
  if (preview) {
    // Restore only the previous mark. Shift can replace its last segment, and
    // narrowing the brush mid-stroke can expose pixels along its whole length.
    const old = preview.previousBox
    if (old) {
      const x = Math.floor(old.x)-1, y = Math.floor(old.y)-1
      ctx.save(); ctx.beginPath(); ctx.rect(x, y, Math.ceil(old.x+old.w)+1-x, Math.ceil(old.y+old.h)+1-y); ctx.clip()
      ctx.globalCompositeOperation = 'copy'; ctx.drawImage(preview.base, 0, 0); ctx.restore()
    }
    preview.previousBox = item.points.length < 2 ? undefined : box
  }
  if (item.points.length < 2) return
  const source = preview?.base ?? ctx.canvas
  const strength = mosaicStrengthOf(item), effect = item.mosaicEffect ?? 'pixelate'
  if (preview && (preview.effect !== effect || preview.strength !== strength)) {
    preview.tiles.clear(); preview.effect = effect; preview.strength = strength
  }
  // Sample fixed image tiles. Growing the stroke only reveals more of the same
  // effect, including when the pointer reverses direction or reaches an image edge.
  const block = strength * 4
  const size = effect === 'blur' ? 256 : block * Math.ceil(256 / block)
  const right = Math.min(source.width, box.x + box.w), bottom = Math.min(source.height, box.y + box.h)
  const left = Math.max(0, Math.floor(box.x / size) * size), top = Math.max(0, Math.floor(box.y / size) * size)
  const patches: { tile: HTMLCanvasElement; x: number; y: number }[] = []
  // Finish sampling the underlying annotations before painting over the source.
  for (let y = top; y < bottom; y += size) {
    for (let x = left; x < right; x += size) {
      const key = y * source.width + x
      let tile = preview?.tiles.get(key)
      if (!tile) {
        tile = document.createElement('canvas')
        tile.width = Math.min(size, source.width - x); tile.height = Math.min(size, source.height - y)
        const input = tile.getContext('2d')!
        input.translate(-x, -y)
        paintMosaicRegion(input, source, item, x, y, tile.width, tile.height)
        preview?.tiles.set(key, tile)
      }
      patches.push({tile, x, y})
    }
  }
  ctx.save()
  ctx.clip(brushPath(item))
  ctx.globalCompositeOperation = 'copy'
  for (const { tile, x, y } of patches) {
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, tile.width, tile.height); ctx.clip()
    ctx.drawImage(tile, x, y); ctx.restore()
  }
  ctx.restore()
}
export function render(canvas: HTMLCanvasElement, image: CanvasImageSource, objects: Annotation[], crop?: { x: number; y: number; width: number; height: number }, transparent = false) {
  const ctx = canvas.getContext('2d')!
  function drawOriginal() {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (crop) ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height)
    else ctx.drawImage(image, 0, 0)
  }
  drawOriginal()
  const firstSpotlight = objects.find(item => item.kind === 'spotlight')
  for (const item of objects) {
    if (item.kind === 'watermark') continue
    ctx.save()
    ctx.strokeStyle = item.color; ctx.fillStyle = item.color; ctx.lineWidth = item.width; ctx.lineCap = 'round'; ctx.lineJoin = 'round'
    const b = bounds(item)
    ctx.beginPath()
    if (item.lineStyle && item.lineStyle !== 'wave' && item.lineStyle !== 'fill') ctx.setLineDash(dashPatterns[item.lineStyle].map(n => n * item.width))
    if (item.kind === 'rect' || item.kind === 'ellipse') {
      const path = geometryPath(item)
      if (item.filled) ctx.fill(path)
      else ctx.stroke(path)
    }
    if (item === firstSpotlight) {
      for (const spot of objects.filter(obj => obj.kind === 'spotlight')) {
        const mask = geometryPath(spot)
        mask.rect(0, 0, canvas.width, canvas.height)
        ctx.clip(mask, 'evenodd')
      }
      ctx.fillStyle = 'rgba(0,0,0,.55)'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    if (item.kind === 'highlighter') {
      if (transparent) ctx.globalAlpha = .4
      else ctx.globalCompositeOperation = 'multiply'
      ctx.stroke(strokePath(item))
    }
    if (item.kind === 'arrow') drawArrow(ctx, item)
    if (item.kind === 'serial') {
      const radius = serialRadius(item)
      if (Math.hypot(item.w, item.h) > radius) drawArrow(ctx, item)
      ctx.beginPath(); ctx.arc(item.x, item.y, radius, 0, 2 * Math.PI); ctx.fill()
      const rgb = Number.parseInt(item.color.slice(1), 16)
      ctx.fillStyle = ((rgb >> 16) * .299 + ((rgb >> 8) & 255) * .587 + (rgb & 255) * .114) > 150 ? '#151515' : '#fff'
      ctx.font = `bold ${radius * 1.3}px "Segoe UI", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.fillText(String(item.number), item.x, item.y, radius * 1.7)
    }
    if (item.kind === 'pen' || item.kind === 'polyline') {
      if (item.points.length === 1) {
        ctx.arc(item.x, item.y, item.width / 2, 0, 2 * Math.PI); ctx.fill()
      } else if (item.lineStyle === 'fill' && item.points.length >= 3) {
        ctx.fill(strokePath(item))
      } else {
        ctx.stroke(strokePath(item))
      }
    }
    if (item.kind === 'eraser' || item.kind === 'eraserRect') {
      if (item.kind === 'eraser') ctx.clip(brushPath(item))
      else { ctx.rect(b.x, b.y, b.w, b.h); ctx.clip() }
      drawOriginal()
    }
    if (item.kind === 'text') drawText(ctx,item)
    if (item.mosaicGrid === 'image') drawMosaicBrush(ctx, item)
    else if (item.kind === 'mosaic' || item.kind === 'mosaicBrush') drawMosaic(ctx, item, b)
    ctx.restore()
  }
  for (const item of objects) if (item.kind === 'watermark' && item.watermark) drawWatermark(ctx,item.text,item.watermark)
}
