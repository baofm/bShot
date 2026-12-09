import { invoke } from '../api/invoke'
import { isMac } from '../platform'
import { readCanvasPixels } from './canvas-readback'

// Snapshot RGBA before asynchronous native encoding. A failed read can be
// rebuilt by the caller; PNG encoding runs outside the UI thread.
export async function canvasPng(source: HTMLCanvasElement, restore?: () => Promise<HTMLCanvasElement>, opaque = false): Promise<Blob> {
  const { width, height } = source
  if (!width || !height) throw Error('图片画布为空，请重新尝试')
  if (!isMac) return await new Promise<Blob>((resolve, reject) => source.toBlob(blob => blob ? resolve(blob) : reject(Error('无法合成图片')), 'image/png'))
  const pixels = await readCanvasPixels(source, restore, opaque)
  const payload = new Uint8Array(8 + pixels.byteLength)
  const header = new DataView(payload.buffer)
  header.setUint32(0, width, true); header.setUint32(4, height, true)
  payload.set(pixels, 8)
  const png = await invoke<ArrayBuffer>('encode_canvas_png', payload)
  return new Blob([png], { type: 'image/png' })
}
