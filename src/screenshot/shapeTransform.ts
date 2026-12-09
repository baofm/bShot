import { bounds, type Annotation } from './canvas'

export type Point = [number, number]
export const resizeHandles = [
  ['nw', -1, -1], ['n', 0, -1], ['ne', 1, -1], ['e', 1, 0],
  ['se', 1, 1], ['s', 0, 1], ['sw', -1, 1], ['w', -1, 0],
] as const
export type ResizeHandle = typeof resizeHandles[number]
export type ShapeControl = { kind: 'resize'; handle: ResizeHandle } | { kind: 'radius'; handle: ResizeHandle } | { kind: 'rotate' } | { kind: 'vertex'; index: number } | { kind: 'arrow'; handle: 'start' | 'end' | 'bend' } | { kind: 'text'; handle: 'move' | 'scale' | 'tip' | 'pointer' }

export function rotateVector(x: number, y: number, degrees: number): Point {
  const radians = degrees * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians)
  return [cos*x - sin*y, sin*x + cos*y]
}

export function rotationAt(item: Annotation, start: Point, end: Point, snap: boolean) {
  const cx = item.x + item.w/2, cy = item.y + item.h/2
  const delta = Math.atan2(end[1]-cy,end[0]-cx) - Math.atan2(start[1]-cy,start[0]-cx)
  const angle = (item.rotation ?? 0) + delta * 180/Math.PI
  const step = item.kind === 'text' ? 45 : 15
  return ((snap ? Math.round(angle/step)*step : angle) + 540) % 360 - 180
}

// Mouse deltas are in image pixels. Resize along the object's axes and keep
// the opposite edge or corner fixed in image space, including after rotation.
export function resizeShape(original: Annotation, handle: ResizeHandle, dx: number, dy: number, square: boolean) {
  const b = bounds(original), angle = original.rotation ?? 0
  const [,hx,hy] = handle, [lx,ly] = rotateVector(dx,dy,-angle)
  let w = b.w + hx*lx, h = b.h + hy*ly
  if (square) {
    const size = !hx ? Math.abs(h) : !hy ? Math.abs(w) : Math.max(Math.abs(w),Math.abs(h))
    w = Math.sign(w || 1)*size; h = Math.sign(h || 1)*size
  }
  const [shiftX,shiftY] = rotateVector(hx*(w-b.w)/2, hy*(h-b.h)/2, angle)
  return { x: b.x + (b.w-Math.abs(w))/2 + shiftX, y: b.y + (b.h-Math.abs(h))/2 + shiftY, w: Math.abs(w), h: Math.abs(h) }
}
