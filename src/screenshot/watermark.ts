import { defaultFontFamily } from '../platform.ts'
export const watermarkPositions = {
  tile: '平铺', bottomRight: '右下角', bottomLeft: '左下角', topRight: '右上角',
  topLeft: '左上角', topCenter: '顶部居中', bottomCenter: '底部居中', center: '居中',
} as const
export interface WatermarkStyle {
  content: string
  position: keyof typeof watermarkPositions
  opacity: number
  size: number
  spacing: number
  color: string
  outline: boolean
  family: string
}
export const defaultWatermark: WatermarkStyle = {
  content: '', position: 'tile', opacity: 30, size: 18, spacing: 20,
  color: '#ffffff', outline: false, family: defaultFontFamily,
}
export const watermarkTimeFormats = {
  date: { label: '日期', value: '$yyyy-MM-dd$' },
  time: { label: '时间', value: '$HH:mm:ss$' },
  iso: { label: 'ISO 24h', value: '$yyyy-MM-dd HH:mm:ss$' },
} as const
export type WatermarkTimeFormat = keyof typeof watermarkTimeFormats
export const watermarkStorageKey = 'annotation.watermark'
const number = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback
export function normalizeWatermark(value: Partial<WatermarkStyle> = {}): WatermarkStyle {
  if (!value || typeof value !== 'object') value={}
  return {
    content: typeof value.content === 'string' ? [...value.content.replace(/\r\n?/g, '\n')].slice(0, 1024).join('') : '',
    position: value.position && Object.hasOwn(watermarkPositions, value.position) ? value.position : 'tile',
    opacity: number(value.opacity, 30, 10, 100), size: number(value.size, 18, 8, 80), spacing: number(value.spacing, 20, 0, 100),
    color: typeof value.color === 'string' && /^#[\da-f]{6}$/i.test(value.color) ? value.color : defaultWatermark.color,
    outline: value.outline === true,
    family: typeof value.family === 'string' && value.family.trim() && new TextEncoder().encode(value.family).length <= 256 && !/[\x00-\x1f\x7f-\x9f]/.test(value.family) ? value.family : defaultWatermark.family,
  }
}
export function loadWatermarkPreferences() {
  let value: { style?: Partial<WatermarkStyle>; auto?: boolean; timeFormat?: WatermarkTimeFormat } = {}
  try { value = JSON.parse(localStorage.getItem(watermarkStorageKey) ?? '{}') ?? {} } catch { /* Use defaults for older or unavailable storage. */ }
  return { style: normalizeWatermark(value.style ?? {}), auto: value.auto === true,
    timeFormat: value.timeFormat && Object.hasOwn(watermarkTimeFormats, value.timeFormat) ? value.timeFormat : 'iso' as WatermarkTimeFormat }
}
export function saveWatermarkPreferences(patch: Partial<ReturnType<typeof loadWatermarkPreferences>>) {
  const value = { ...loadWatermarkPreferences(), ...patch }
  try { localStorage.setItem(watermarkStorageKey, JSON.stringify(value)) }
  catch { /* Saving preferences is optional. Keep the document and undo history usable. */ }
}
// Resolve on creation/edit, never while painting or reopening a saved image.
export function resolveWatermark(content: string, date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const tokens: Record<string, string> = { yyyy: String(date.getFullYear()), MM: pad(date.getMonth()+1), dd: pad(date.getDate()),
    HH: pad(date.getHours()), hh: pad(date.getHours()%12 || 12), mm: pad(date.getMinutes()), ss: pad(date.getSeconds()), AP: date.getHours()<12 ? 'AM' : 'PM' }
  return content.replace(/\$([^$\n]+)\$/g, (whole, format: string) =>
    /yyyy|MM|dd|HH|hh|mm|ss|AP/.test(format) ? format.replace(/yyyy|MM|dd|HH|hh|mm|ss|AP/g, token => tokens[token]!) : whole)
}
export function watermarkAnchor(position: WatermarkStyle['position'], width: number, height: number, textWidth: number, textHeight: number, margin: number) {
  const left = Math.min(margin, Math.max(0, (width-textWidth)/2)), top = Math.min(margin, Math.max(0, (height-textHeight)/2))
  const x = ['topLeft','bottomLeft'].includes(position) ? left : ['topRight','bottomRight'].includes(position) ? Math.max(left, width-margin-textWidth) : Math.max(0, (width-textWidth)/2)
  const y = ['topLeft','topRight','topCenter'].includes(position) ? top : ['bottomLeft','bottomRight','bottomCenter'].includes(position) ? Math.max(top, height-margin-textHeight) : Math.max(0, (height-textHeight)/2)
  return { x, y }
}
let tileCache: { key: string; canvas: HTMLCanvasElement; scale: number } | undefined
export function drawWatermark(ctx: CanvasRenderingContext2D, text: string, style: WatermarkStyle) {
  if (!text.trim()) return
  ctx.save()
  const width = ctx.canvas.width, height = ctx.canvas.height, lines = text.split('\n'), lineHeight = style.size*1.3
  ctx.font = `${style.size}px ${JSON.stringify(style.family)}, sans-serif`
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left'
  ctx.fillStyle = style.color
  const rgb = parseInt(style.color.slice(1), 16)
  ctx.strokeStyle = ((rgb>>16)*.299 + ((rgb>>8)&255)*.587 + (rgb&255)*.114) > 150 ? '#161616' : '#ffffff'
  ctx.lineWidth = Math.max(1, style.size/12); ctx.lineJoin = 'round'
  ctx.globalAlpha = style.opacity/100
  const measured = Math.max(1, ...lines.map(line => ctx.measureText(line).width)), margin = style.size
  function label(target: CanvasRenderingContext2D, x: number, y: number, maxWidth: number, maxHeight: number) {
    for (let i=0; i<lines.length && i*lineHeight<maxHeight; i++) {
      const baseline = y + (i+.5)*lineHeight
      if (style.outline) target.strokeText(lines[i]!, x, baseline, maxWidth)
      target.fillText(lines[i]!, x, baseline, maxWidth)
    }
  }
  if (style.position === 'tile') {
    // A bounded repeating surface keeps large screenshots and dense spacing cheap.
    const key = JSON.stringify([text, style])
    if (tileCache?.key !== key) {
      const tile = document.createElement('canvas'), gap = style.spacing*2 + style.size/2
      const tw = measured, th = lines.length*lineHeight
      const scale = Math.min(1, 2048/(tw+gap), 2048/(th+gap))
      tile.width = Math.ceil((tw+gap)*scale); tile.height = Math.ceil((th+gap)*scale)
      const target = tile.getContext('2d')!
      target.scale(scale,scale)
      target.font = ctx.font; target.textBaseline = ctx.textBaseline; target.fillStyle = ctx.fillStyle
      target.strokeStyle = ctx.strokeStyle; target.lineWidth = ctx.lineWidth; target.lineJoin = ctx.lineJoin
      label(target, gap/2, gap/2, tw, th)
      tileCache = {key, canvas:tile, scale}
    }
    const pattern = ctx.createPattern(tileCache.canvas, 'repeat')
    if (pattern) {
      pattern.setTransform(new DOMMatrix().scale(1/tileCache.scale))
      const radius = Math.hypot(width,height)
      ctx.translate(width/2,height/2); ctx.rotate(-Math.PI/4)
      ctx.fillStyle = pattern; ctx.fillRect(-radius,-radius,2*radius,2*radius)
    }
  } else {
    const tw = Math.min(measured, Math.max(1,width-2*Math.min(margin,width/4))), th = Math.min(height,lines.length*lineHeight)
    const {x,y} = watermarkAnchor(style.position,width,height,tw,th,margin)
    label(ctx,x,y,tw,height-y)
  }
  ctx.restore()
}
