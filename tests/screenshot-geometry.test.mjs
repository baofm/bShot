import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resize, nudge, contain, displayAt, editorZoom } from '../src/screenshot/geometry.ts'
import { intersects, scrollToolbar, scrollPreview, scrollPopup } from '../src/screenshot/scroll-layout.ts'

const screen = { x: 2560, y: 1440 }
test('editor zoom stays usable during hidden and narrow window layout', () => {
  for (const width of [0, 64, 65]) assert.equal(editorZoom((width - 64) / 1920), .05)
  assert.equal(editorZoom(NaN), 1)
  assert.equal(editorZoom(6), 5)
  assert.equal(editorZoom(.75), .75)
})
test('桌面自动选区只使用光标所在屏幕，兼容负坐标、纵向排列和屏间空隙', () => {
  const displays = [[-1920, 0, 1920, 1080], [0, 0, 2560, 1440], [0, -1200, 1920, 1200]]
  const origin = [-1920, -1200]
  assert.deepEqual(displayAt({ x: 0, y: 1200 }, origin, displays), { x: 0, y: 1200, width: 1920, height: 1080 })
  assert.deepEqual(displayAt({ x: 1919, y: 1500 }, origin, displays), { x: 0, y: 1200, width: 1920, height: 1080 })
  assert.deepEqual(displayAt({ x: 1920, y: 1500 }, origin, displays), { x: 1920, y: 1200, width: 2560, height: 1440 })
  assert.deepEqual(displayAt({ x: 2000, y: 0 }, origin, displays), { x: 1920, y: 0, width: 1920, height: 1200 })
  assert.equal(displayAt({ x: 100, y: 100 }, origin, displays), undefined)
  assert.equal(displayAt({ x: 4480, y: 1500 }, origin, displays), undefined)
})
test('长截图工具栏优先在下方，底部不足改到上方，菜单保持屏幕内', () => {
  const monitor = { x: 0, y: 0, width: 1920, height: 1080 }
  for (const y of [100, 650]) {
    const selection = { x: 200, y, width: 600, height: 400 }
    const toolbar = scrollToolbar(selection, monitor, 580, 42)
    assert.equal(intersects(selection, toolbar), false)
    assert.equal(y === 100 ? toolbar.y > selection.y + selection.height : toolbar.y + toolbar.height < selection.y, true)
    const popup = scrollPopup(toolbar, monitor, 240, 146)
    assert.equal(intersects(popup, toolbar), false)
    assert.ok(popup.x >= 8 && popup.y >= 8 && popup.x + popup.width <= 1912 && popup.y + popup.height <= 1072)
  }
})
test('长截图预览避开选区和工具栏，必要时使用另一块屏幕', () => {
  const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1280, height: 720 }]
  const selection = { x: 0, y: 0, width: 1920, height: 1080 }
  const toolbar = scrollToolbar(selection, displays[0], 580, 42)
  const preview = scrollPreview(selection, displays, toolbar, 204, 900, false)
  assert.equal(intersects(preview, selection), false)
  assert.equal(intersects(preview, toolbar), false)
  assert.ok(preview.x >= 1928 && preview.y >= 8 && preview.y + preview.height <= 712)
})
test('单屏全屏选区仍保留可见预览，超长图不会覆盖底部工具栏', () => {
  const monitor = { x: 0, y: 0, width: 1280, height: 720 }
  const toolbar = scrollToolbar(monitor, monitor, 580, 42)
  for (const horizontal of [true, false]) {
    const preview = scrollPreview(monitor, [monitor], toolbar, horizontal ? 5000 : 204, horizontal ? 184 : 5000, horizontal)
    assert.equal(intersects(preview, toolbar), false)
    assert.ok(preview.x >= 8 && preview.y >= 8 && preview.width > 0 && preview.height > 0)
    assert.ok(preview.x + preview.width <= 1272 && preview.y + preview.height <= 712)
  }
})
test('反向框选及四个方向的 Shift 正方形保持固定起点', () => {
  const start = { x: 200, y: 200 }, original = { ...start, width: 0, height: 0 }
  assert.deepEqual(resize(original, 'se', start, { x: 100, y: 150 }, screen), { x: 100, y: 150, width: 100, height: 50 })
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    assert.deepEqual(resize(original, 'se', start, { x: 200 + sx * 100, y: 200 + sy * 50 }, screen, true), { x: sx < 0 ? 100 : 200, y: sy < 0 ? 100 : 200, width: 100, height: 100 })
  }
})
test('八个控制点调整正确的边，越过对边后仍产生正尺寸', () => {
  const original = { x: 100, y: 100, width: 80, height: 60 }
  for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    const result = resize(original, handle, { x: 0, y: 0 }, { x: 10, y: 20 }, screen)
    assert.equal(result.x, 100 + (handle.includes('w') ? 10 : 0))
    assert.equal(result.y, 100 + (handle.includes('n') ? 20 : 0))
    assert.equal(result.width, 80 + (handle.includes('e') ? 10 : handle.includes('w') ? -10 : 0))
    assert.equal(result.height, 60 + (handle.includes('s') ? 20 : handle.includes('n') ? -20 : 0))
  }
  assert.deepEqual(resize(original, 'nw', { x: 0, y: 0 }, { x: 100, y: 100 }, screen), { x: 180, y: 160, width: 20, height: 40 })
})
test('Alt 对称调整固定中心，Shift 正方形在屏幕边界仍保持正方形', () => {
  const original = { x: 20, y: 30, width: 80, height: 60 }
  const result = resize(original, 'e', { x: 0, y: 0 }, { x: 100, y: 0 }, screen, false, true)
  assert.deepEqual(result, { x: 0, y: 30, width: 120, height: 60 })
  const square = resize(original, 'se', { x: 0, y: 0 }, { x: 100, y: 200 }, screen, true, true)
  assert.deepEqual(square, { x: 0, y: 0, width: 120, height: 120 })
  const reverse = resize({ x: 20, y: 30, width: 0, height: 0 }, 'se', { x: 20, y: 30 }, { x: -100, y: -100 }, screen, true)
  assert.deepEqual(reverse, { x: 0, y: 10, width: 20, height: 20 })
})
test('移动保持尺寸，Shift 限制轴向，屏幕边界限制最终位置', () => {
  const original = { x: 10, y: 10, width: 90, height: 70 }
  assert.deepEqual(resize(original, 'move', { x: 0, y: 0 }, { x: 200, y: 50 }, screen, true), { ...original, x: 210 })
  assert.deepEqual(contain({ ...original, x: 3000, y: -10 }, screen.x, screen.y), { ...original, x: 2470, y: 0 })
})
test('方向键以一个物理像素移动、收缩或扩展对应边，拒绝越界及零尺寸', () => {
  const original = { x: 100, y: 100, width: 90, height: 70 }
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
    const moved = nudge(original, key, 'move', screen.x, screen.y)
    assert.equal(Math.abs(moved.x - original.x) + Math.abs(moved.y - original.y), 1)
    const smaller = nudge(original, key, 'shrink', screen.x, screen.y)
    assert.equal(smaller.width + smaller.height, 159)
    assert.deepEqual(nudge(smaller, key, 'grow', screen.x, screen.y), original)
  }
  const corner = { x: 0, y: 0, width: 1, height: 1 }
  assert.deepEqual(nudge(corner, 'ArrowLeft', 'grow', screen.x, screen.y), corner)
  assert.deepEqual(nudge(corner, 'ArrowRight', 'shrink', screen.x, screen.y), corner)
})
