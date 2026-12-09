self.onmessage = async ({ data: bitmap }: MessageEvent<ImageBitmap>) => {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(bitmap)
    self.postMessage(await canvas.convertToBlob({ type: 'image/png' }))
  } catch {
    self.postMessage(null)
  } finally {
    bitmap.close()
  }
}
