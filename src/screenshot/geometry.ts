export interface Rect { x: number; y: number; width: number; height: number }
export interface Point { x: number; y: number }
export function editorZoom(value: number) {
  return Number.isFinite(value) ? Math.max(.05, Math.min(5, value)) : 1
}
// Capture coordinates are physical pixels relative to the virtual desktop.
// Keep monitor hit testing in this space, including negative screen origins.
export function displayAt(point: Point, origin: [number, number], displays: [number, number, number, number][]): Rect | undefined {
  const x = point.x + origin[0], y = point.y + origin[1]
  const display = displays.find(([left, top, width, height]) => x >= left && x < left + width && y >= top && y < top + height)
  return display && { x: display[0] - origin[0], y: display[1] - origin[1], width: display[2], height: display[3] }
}
export function contain(rect: Rect, width: number, height: number): Rect {
  const w = Math.max(1, Math.min(width, Math.round(rect.width))), h = Math.max(1, Math.min(height, Math.round(rect.height)))
  return { x: Math.max(0, Math.min(width - w, Math.round(rect.x))), y: Math.max(0, Math.min(height - h, Math.round(rect.y))), width: w, height: h }
}
export function resize(original: Rect, handle: string, start: Point, point: Point, bounds: Point, shift = false, alt = false): Rect {
  let dx = point.x - start.x, dy = point.y - start.y
  if (handle === 'move') {
    if (shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0 }
    return contain({ ...original, x: original.x + dx, y: original.y + dy }, bounds.x, bounds.y)
  }
  let left = original.x, top = original.y, right = left + original.width, bottom = top + original.height
  if (handle.includes('w')) { left += dx; if (alt) right -= dx }
  if (handle.includes('e')) { right += dx; if (alt) left -= dx }
  if (handle.includes('n')) { top += dy; if (alt) bottom -= dy }
  if (handle.includes('s')) { bottom += dy; if (alt) top -= dy }
  if (shift) {
    let size = Math.max(Math.abs(right - left), Math.abs(bottom - top))
    if (alt) {
      const cx = original.x + original.width / 2, cy = original.y + original.height / 2
      size = Math.min(size, cx * 2, cy * 2, (bounds.x - cx) * 2, (bounds.y - cy) * 2)
      left = cx - size / 2; right = cx + size / 2; top = cy - size / 2; bottom = cy + size / 2
    } else {
      const ax = handle.includes('w') ? right : left, ay = handle.includes('n') ? bottom : top
      const sx = Math.sign(handle.includes('w') ? left - right : right - left) || (handle.includes('w') ? -1 : 1)
      const sy = Math.sign(handle.includes('n') ? top - bottom : bottom - top) || (handle.includes('n') ? -1 : 1)
      size = Math.min(size, sx < 0 ? ax : bounds.x - ax, sy < 0 ? ay : bounds.y - ay)
      left = Math.min(ax, ax + sx * size); right = Math.max(ax, ax + sx * size)
      top = Math.min(ay, ay + sy * size); bottom = Math.max(ay, ay + sy * size)
    }
  } else if (alt) {
    const cx = original.x + original.width / 2, cy = original.y + original.height / 2
    const rx = Math.min(Math.abs(right - left) / 2, cx, bounds.x - cx), ry = Math.min(Math.abs(bottom - top) / 2, cy, bounds.y - cy)
    left = cx - rx; right = cx + rx; top = cy - ry; bottom = cy + ry
  }
  const x = Math.max(0, Math.min(bounds.x - 1, Math.min(left, right))), y = Math.max(0, Math.min(bounds.y - 1, Math.min(top, bottom)))
  return contain({ x, y, width: Math.min(bounds.x, Math.max(left, right)) - x, height: Math.min(bounds.y, Math.max(top, bottom)) - y }, bounds.x, bounds.y)
}
export function nudge(rect: Rect, key: string, modifier: 'move' | 'shrink' | 'grow', width: number, height: number): Rect {
  const next = { ...rect }, amount = modifier === 'shrink' ? -1 : 1
  if (modifier === 'move') { next.x += key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0; next.y += key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0 }
  else if (key === 'ArrowLeft') { next.x -= amount; next.width += amount }
  else if (key === 'ArrowRight') next.width += amount
  else if (key === 'ArrowUp') { next.y -= amount; next.height += amount }
  else next.height += amount
  if (next.width < 1 || next.height < 1 || next.x < 0 || next.y < 0 || next.x + next.width > width || next.y + next.height > height) return rect
  return contain(next, width, height)
}
