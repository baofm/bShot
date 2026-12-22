import type { bounds } from './canvas'

export function startMosaicBrush(canvas: HTMLCanvasElement) {
  const base = document.createElement('canvas')
  base.width = canvas.width; base.height = canvas.height
  base.getContext('2d')!.drawImage(canvas, 0, 0)
  const tiles = new Map<number, HTMLCanvasElement>()
  function clearTiles() {
    for (const tile of tiles.values()) tile.width = tile.height = 0
    tiles.clear()
  }
  function dispose() {
    clearTiles()
    base.width = base.height = 0
  }
  return { base, tiles, clearTiles, dispose, effect: '', strength: 0, previousBox: undefined as ReturnType<typeof bounds> | undefined }
}
