// Review diagnostics retain errors and dimensions, never screenshot pixels.
window.__reviewCanvasEvents = [];
for (const operation of ['getImageData', 'putImageData']) {
  const original = CanvasRenderingContext2D.prototype[operation];
  CanvasRenderingContext2D.prototype[operation] = function (...args) {
    try { return original.apply(this, args); }
    catch (error) {
      window.__reviewCanvasEvents.push({operation, at: performance.now(), error: String(error), stack: error.stack, size: [this.canvas.width, this.canvas.height]});
      throw error;
    }
  };
}
return true;
