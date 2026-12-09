export class PreviewRate {
  private next = 0
  private readonly interval: number
  constructor(interval = 240) { this.interval = interval }
  remaining(now: number, force = false) { return force ? 0 : Math.max(0, this.next - now) }
  sent(now: number) { this.next = now + this.interval }
}
