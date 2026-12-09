// Sampling remains synchronous; only rendering is coalesced. flush() is used
// at gesture boundaries and before reading pixels, including in hidden views.
export function frameDraw(paint: () => void, request = requestAnimationFrame, cancel = cancelAnimationFrame) {
  let pending: number | undefined
  const discard = () => { if (pending !== undefined) cancel(pending); pending = undefined }
  return {
    schedule() {
      if (pending === undefined) pending = request(() => { pending = undefined; paint() })
    },
    flush() { discard(); paint() },
    cancel: discard,
  }
}
