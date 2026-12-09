import { invoke } from '../api/invoke'

type SharedEvent = { additionalData?: { kind?: string; id?: string }; getBuffer(): ArrayBuffer }
type SharedWebview = {
  addEventListener(name: 'sharedbufferreceived', listener: (event: SharedEvent) => void): void
  removeEventListener(name: 'sharedbufferreceived', listener: (event: SharedEvent) => void): void
  releaseBuffer(buffer: ArrayBuffer): void
}

export async function withFrozenPixels(id: string, paint: (buffer: ArrayBuffer) => void): Promise<void> {
  const webview = (window as unknown as { chrome?: { webview?: SharedWebview } }).chrome?.webview
  if (!webview?.releaseBuffer) return paint(await invoke<ArrayBuffer>('read_frozen_screen', { id }))
  let resolve!: () => void, reject!: (error: unknown) => void
  const received = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  void received.catch(() => {}) // The event may fail before the invoke response arrives.
  // Attach before requesting the mapping: the event can arrive before IPC returns.
  const listener = (event: SharedEvent) => {
    if (event.additionalData?.kind !== 'screenshot' || event.additionalData.id !== id) return
    const buffer = event.getBuffer()
    try {
      // putImageData consumes the mapping synchronously.
      paint(buffer)
      resolve()
    } catch (error) { reject(error) }
    finally { webview.releaseBuffer(buffer) }
  }
  webview.addEventListener('sharedbufferreceived', listener)
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await invoke<true | ArrayBuffer>('read_frozen_screen', { id, shared: true })
    if (result !== true) return paint(result)
    timeout = setTimeout(() => reject(new Error('截图像素传输超时')), 10000)
    return await received
  } finally {
    clearTimeout(timeout)
    webview.removeEventListener('sharedbufferreceived', listener)
  }
}
