import type { Point } from './geometry'

/**
 * Tracks primary-button state across overlay entry so a drag started while the
 * screenshot overlay was still opening seamlessly continues on the first move,
 * without restarting a cancelled drag while the button stays held.
 */
export class PointerEntryState {
  private entryAnchor: Point | undefined
  private cancelledUntilRelease = false

  arm(anchor: Point) {
    this.entryAnchor = { ...anchor }
    this.cancelledUntilRelease = false
  }

  onPointerDown() {
    this.entryAnchor = undefined
    this.cancelledUntilRelease = false
  }

  onCancelDrag() {
    this.entryAnchor = undefined
    this.cancelledUntilRelease = true
  }

  adoptDragOnMove(
    buttons: number,
    point: Point,
    canStartNewDrag: boolean,
  ): Point | undefined {
    if ((buttons & 1) === 0) {
      this.entryAnchor = undefined
      this.cancelledUntilRelease = false
      return undefined
    }
    if (!canStartNewDrag || this.cancelledUntilRelease) return undefined
    const start = this.entryAnchor ?? { ...point }
    this.entryAnchor = undefined
    return start
  }
}
