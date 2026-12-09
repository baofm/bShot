import type { PictureDocument } from './canvas'
export function outputPayload(action: string, document: PictureDocument, pixels: Uint8Array, selection?: { id: string; rectangle: number[] }) {
  const metadata = new TextEncoder().encode(JSON.stringify({ action, document, selection }))
  const bytes = new Uint8Array(4 + metadata.length + pixels.length)
  new DataView(bytes.buffer).setUint32(0, metadata.length, true)
  bytes.set(metadata, 4)
  bytes.set(pixels, 4 + metadata.length)
  return bytes
}
