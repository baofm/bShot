import type { Annotation } from './canvas'

export type Point = [number, number]
export type Quad = [Point, Point, Point, Point]
export interface Glyph { text: string; points: Quad }
export const markLabels = { highlight: '荧光笔', wave: '波浪线', underline: '直线', strike: '删除线' } as const
export type Mark = keyof typeof markLabels
export interface SelectionMenu { mark?: Mark; color: string }
export const colors = ['#ff8897', '#b49aff', '#76b4ff', '#52d7a0', '#ffd23f', '#383838']

export function lineQuad(line: Glyph[]): Quad {
  const first = line[0]!.points, last = line.at(-1)!.points
  return [first[0], last[1], last[2], first[3]]
}

export function makeMark(points: Quad, mark: Mark, color: string, id: string): Annotation {
  const [a, b, c, d] = points
  const height = (Math.hypot(a[0] - d[0], a[1] - d[1]) + Math.hypot(b[0] - c[0], b[1] - c[1])) / 2
  const centered = mark === 'highlight' || mark === 'strike'
  const x = centered ? (a[0] + d[0]) / 2 : d[0], y = centered ? (a[1] + d[1]) / 2 : d[1]
  const w = (centered ? (b[0] + c[0]) / 2 : c[0]) - x
  const h = (centered ? (b[1] + c[1]) / 2 : c[1]) - y
  const common = { id, color, text: '', x, y, w, h }
  if (mark === 'highlight') {
    const width = Math.min(64, Math.max(1, height * .85))
    // Keep the round brush caps inside the ends of the selected run.
    const inset = Math.min(.49, width / (2 * Math.max(1, Math.hypot(w, h))))
    return { ...common, kind: 'highlighter', width, x: x + w * inset, y: y + h * inset,
      w: w * (1 - 2 * inset), h: h * (1 - 2 * inset), points: [] }
  }
  return { ...common, kind: 'polyline', width: Math.min(64, Math.max(1, height * .08)),
    lineStyle: mark === 'wave' ? 'wave' : 'solid', points: [[0, 0], [w, h]] }
}
