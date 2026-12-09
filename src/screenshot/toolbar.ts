import type { ArrowStyle, LineStyle, MosaicEffect, Tool } from './canvas'

export const toolButtons = [
  { id: 'geometry', title: '几何图形', digit: 1 },
  { id: 'pen', title: '铅笔', digit: 5 },
  { id: 'arrow', title: '箭头', digit: 3 },
  { id: 'text', title: '文本', digit: 8 },
  { id: 'serial', title: '序号', digit: 4 },
  { id: 'mosaic', title: '马赛克', digit: 7 },
  { id: 'eraser', title: '橡皮', digit: 9 },
] as const

export const toolVariants = {
  geometry: ['rect', 'ellipse', 'spotlight'],
  pen: ['pen', 'highlighter'],
  arrow: ['arrow', 'polyline'],
  text: ['text', 'watermark'],
  mosaic: ['mosaic', 'mosaicBrush'],
  eraser: ['eraser', 'eraserRect'],
} as const satisfies Record<string, readonly Tool[]>

export type ToolGroup = typeof toolButtons[number]['id']
export type VariantGroup = keyof typeof toolVariants
export function hasVariants(group: ToolGroup): group is VariantGroup { return group in toolVariants }
export function toolGroup(tool: Tool | null): ToolGroup | null {
  if (tool === 'rect' || tool === 'ellipse' || tool === 'spotlight') return 'geometry'
  if (tool === 'highlighter') return 'pen'
  if (tool === 'polyline') return 'arrow'
  if (tool === 'watermark') return 'text'
  if (tool === 'mosaicBrush') return 'mosaic'
  if (tool === 'eraserRect') return 'eraser'
  return tool
}

export interface ToolbarState {
  supportsLongScreenshot?: boolean
  polygon?: boolean
  textStyle: import('./text').TextStyle
  watermark: import('./watermark').WatermarkStyle
  watermarkEditing: boolean
  tool: Tool | null
  styleTool: Tool | null
  variants: Record<VariantGroup, Tool>
  lineStyle: LineStyle
  arrowStyle: ArrowStyle
  cornerRadius: number
  maxRadius: number
  filled: boolean
  nextNumber: number
  color: string
  width: number
  mosaicBrushWidth: number
  mosaicEffect: MosaicEffect
  mosaicStrength: number
  undo: boolean
  redo: boolean
  annotated: boolean
  inline: boolean
  busy: boolean
  defaultAction?: string
  shortcutScope?: 'capture' | 'pin'
}
export interface ToolbarCommand { action: string; value?: string | number | boolean }
