// Simulate readback failure and loss of every existing canvas, including the
// frozen source. Retrying without reloading the original would produce blanks.
const { width, height } = document.querySelector('.annotation-surface canvas');
const read = CanvasRenderingContext2D.prototype.getImageData;
let notify;
window.__reviewCanvasLoss = new Promise(resolve => { notify = resolve; });
CanvasRenderingContext2D.prototype.getImageData = function (...args) {
  if (this.canvas.width === width && this.canvas.height === height && args[2] === width && args[3] === height) {
    // Also exercise WebKit's silent transparent readback on the first retry.
    CanvasRenderingContext2D.prototype.getImageData = function (...retry) {
      if (this.canvas.width === width && this.canvas.height === height && retry[2] === width && retry[3] === height) {
        CanvasRenderingContext2D.prototype.getImageData = read;
        return new ImageData(width, height);
      }
      return read.apply(this, retry);
    };
    for (const canvas of document.querySelectorAll('canvas')) canvas.width = canvas.width;
    this.canvas.width = this.canvas.width;
    notify(true);
    throw new DOMException('Review: canvas backing store lost', 'InvalidStateError');
  }
  return read.apply(this, args);
};
return true;
