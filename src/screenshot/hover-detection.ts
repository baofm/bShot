import type { Point, Rect } from './geometry'

const delay = 130
const initialBudget = 120
const contains = (rect: Rect, point: Point) => point.x >= rect.x && point.y >= rect.y && point.x < rect.x + rect.width && point.y < rect.y + rect.height
const same = (a: Rect | undefined, b: Rect | undefined) => a === b || !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
const encloses = (outer: Rect, inner: Rect) => outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height

/** Keep a valid hover while the native provider resolves the latest pointer. */
export class HoverDetection {
  private timer: ReturnType<typeof setTimeout> | undefined
  private revision = 0
  private running = false
  private pending: { point: Point; revision: number; retry: boolean } | undefined
  private point: Point | undefined
  private anchor: Point | undefined
  private target = -1
  private elements = false
  private fallback: Rect | undefined
  private candidates: Rect[] = []
  private index = 0
  private manual = false
  private readonly detect: (point: Point) => Promise<Rect[]>
  private readonly show: (rect: Rect | undefined) => void

  constructor(detect: (point: Point) => Promise<Rect[]>, show: (rect: Rect | undefined) => void) {
    this.detect = detect
    this.show = show
  }

  // In-flight native calls cannot be cancelled. Invalidate their results and
  // let them finish before issuing another, so the host's busy guard drops none.
  cancel() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending = undefined
    this.revision++
    this.point = this.anchor = undefined
    this.fallback = undefined
    this.candidates = []
    this.index = 0
    this.manual = false
  }

  move(point: Point, target: number, fallback: Rect | undefined, elements: boolean, scale = 1, initial = false): Promise<void> | undefined {
    const unchanged = this.target === target && this.elements === elements && same(this.fallback, fallback)
    if (unchanged && this.point?.x === point.x && this.point.y === point.y) return
    const selected = unchanged ? this.candidates[this.index] : undefined
    const leaf = unchanged ? this.candidates[0] : undefined
    const keep = selected && contains(selected, point)
    this.target = target
    this.elements = elements
    this.fallback = fallback
    this.point = { ...point }
    this.candidates = unchanged ? this.candidates.filter(rect => contains(rect, point)) : []
    if (!this.candidates.length && fallback) this.candidates = [fallback]
    this.index = keep ? Math.max(0, this.candidates.indexOf(selected)) : 0
    this.manual = !!keep && this.manual
    this.show(this.candidates[this.index])

    // Physical-pixel duplicate events and tiny motion within a resolved leaf
    // should neither flash the window nor restart native traversal.
    if (unchanged && this.anchor && leaf && !same(leaf, fallback) && contains(leaf, point)
      && Math.hypot(point.x - this.anchor.x, point.y - this.anchor.y) < 3 * scale) return
    clearTimeout(this.timer)
    this.pending = undefined
    this.revision++
    this.anchor = { ...point }
    if (elements && target >= 0 && fallback) {
      if (initial) {
        // Resolve the first control while the hidden view loads its pixels.
        // Do not debounce a stationary entry point or let a slow provider hold
        // up screenshot entry. A late reply can still refine the fallback.
        this.pending = { point: { ...point }, revision: this.revision, retry: false }
        const detection = this.run()
        return new Promise(resolve => {
          const timeout = setTimeout(resolve, initialBudget)
          const done = () => { clearTimeout(timeout); resolve() }
          void detection.then(done, done)
        })
      }
      this.schedule(point, this.revision, false)
    }
  }

  cycle(step: number) {
    if (!this.candidates.length) return false
    this.index = Math.max(0, Math.min(this.candidates.length - 1, this.index + step))
    this.manual = this.index > 0
    this.show(this.candidates[this.index])
    return true
  }

  private schedule(point: Point, revision: number, retry: boolean) {
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.pending = { point: { ...point }, revision, retry }
      void this.run()
    }, delay)
  }

  private async run() {
    if (this.running || !this.pending) return
    const request = this.pending
    this.pending = undefined
    this.running = true
    try {
      const values = await this.detect(request.point).catch(() => [])
      if (request.revision !== this.revision || !this.point || !this.fallback) return
      if (!values.length) {
        // The host can still be busy after its timeout. Retry once without
        // replacing an already useful hover or continuously polling a provider.
        if (!request.retry) this.schedule(this.point, this.revision, true)
        return
      }
      const found: Rect[] = []
      for (const value of values) {
        const x = Math.max(value.x, this.fallback.x), y = Math.max(value.y, this.fallback.y)
        const right = Math.min(value.x + value.width, this.fallback.x + this.fallback.width)
        const bottom = Math.min(value.y + value.height, this.fallback.y + this.fallback.height)
        const rect = { x, y, width: right - x, height: bottom - y }
        if (Object.values(rect).every(Number.isFinite) && rect.width > 0 && rect.height > 0
          && contains(rect, this.point) && !found.some(other => same(other, rect))) found.push(rect)
      }
      if (!found.length) return
      if (!found.some(rect => same(rect, this.fallback))) found.push(this.fallback)
      const selected = this.candidates[this.index]
      // A timed-out traversal may return only an ancestor. The frozen image
      // has not changed, so keep the known child while the cursor is inside it.
      if (selected && contains(selected, this.point) && !same(found[0], selected) && encloses(found[0]!, selected)) return
      const chosen = this.manual ? found.findIndex(rect => same(rect, selected)) : -1
      this.candidates = found
      this.index = Math.max(0, chosen)
      this.manual = chosen > 0
      this.show(this.candidates[this.index])
    } finally {
      this.running = false
      void this.run()
    }
  }
}
