// WebKit may return transparent pixels instead of throwing after its GPU
// process restarts. Frozen desktop captures are opaque, so validate that
// invariant before allowing the image to reach the clipboard or a file.
export async function readCanvasPixels(
  source: HTMLCanvasElement,
  restore?: () => Promise<HTMLCanvasElement>,
  opaque = false,
  nextFrame: () => Promise<void> = () => new Promise(resolve => requestAnimationFrame(() => resolve())),
): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const { width, height } = source
  for (let attempt = 0; ; attempt++) {
    if (source.width !== width || source.height !== height) throw Error('图片画布已变化，请重新尝试')
    try {
      const context = source.getContext('2d')
      if (!context) throw Error('无法读取图片画布')
      const pixels = context.getImageData(0, 0, width, height).data
      if (opaque) for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] !== 255) throw new DOMException('截图画布内容已丢失，请重新尝试', 'InvalidStateError')
      }
      return pixels
    } catch (error) {
      if (!restore || attempt >= 2 || !(error instanceof DOMException) || error.name !== 'InvalidStateError') throw error
      await nextFrame()
      source = await restore()
    }
  }
}
