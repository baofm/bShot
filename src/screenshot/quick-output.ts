import type { Point, Rect } from './geometry.ts'

export interface QuickOutputTarget {
  rect?: Rect
  hover?: Rect
  gesture?: { kind: string; start: Point; last: Point }
}

/**
 * Determine which capture output action a keyboard event requests when the
 * inline annotation editor is not yet mounted (e.g. while finishing a drag,
 * before Vue flushes the editor mount, or while hovering a detected target).
 */
export function captureOutputAction(
  matches: (id: string) => boolean,
  defaultAction: string,
  options: { pinOnRelease?: boolean; recordOnRelease?: boolean } = {},
): string | undefined {
  if (options.pinOnRelease) {
    if (matches('capture.finish') || (!options.recordOnRelease && matches('capture.pin'))) return 'pin'
    return undefined
  }
  if (matches('capture.ocr')) return 'ocr-copy'
  if (matches('capture.copy')) return 'copy'
  if (matches('capture.save')) return 'png'
  if (matches('capture.pin')) return 'pin'
  if (matches('capture.finish')) return defaultAction
  return undefined
}

/**
 * Resolve the effective selection rectangle for an immediate keyboard output.
 * Mirrors pointer-release click semantics when a new drag has not moved 3px yet.
 */
export function resolveQuickSelection({ rect, hover, gesture }: QuickOutputTarget): Rect | undefined {
  const click = gesture?.kind === 'new' && Math.hypot(gesture.last.x - gesture.start.x, gesture.last.y - gesture.start.y) < 3
  const candidate = click ? hover : (rect ?? hover)
  return candidate && candidate.width > 0 && candidate.height > 0 ? { ...candidate } : undefined
}
