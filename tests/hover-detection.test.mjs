import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { HoverDetection } from '../src/screenshot/hover-detection.ts'

const windowRect = { x: 0, y: 0, width: 800, height: 600 }
const panel = { x: 20, y: 20, width: 700, height: 400 }
const button = { x: 40, y: 40, width: 100, height: 40 }
const sibling = { x: 160, y: 40, width: 100, height: 40 }
const chain = [button, panel, windowRect]

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests = [], shown = []
  const hover = new HoverDetection(point => new Promise(resolve => requests.push({ point, resolve })), rect => shown.push(rect))
  t.after(() => hover.cancel())
  return {
    hover, requests, shown,
    get current() { return shown.at(-1) },
    move(x = 60, y = 60, target = 0, fallback = windowRect, elements = true, scale = 1) { hover.move({ x, y }, target, fallback, elements, scale) },
    async tick(ms = 130) { t.mock.timers.tick(ms); await setImmediate() },
    async reply(values = chain, index = requests.length - 1) { requests[index].resolve(values); await setImmediate() },
  }
}

test('控件内轻微移动不闪回窗口，较大移动等待检测时也保留控件', async t => {
  const f = fixture(t)
  f.move(); await f.tick(); await f.reply()
  f.shown.length = 0
  for (const x of [60, 61, 62, 60, 61]) { f.move(x); await f.tick() }
  assert.equal(f.requests.length, 1)
  f.move(80); await f.tick()
  assert.equal(f.requests.length, 2)
  assert.deepEqual(f.current, button)
  await f.reply()
  assert.ok(f.shown.every(rect => assert.deepEqual(rect, button) === undefined))
})

test('滚轮选择的父层级在移动及异步检测完成后保持，仍能向下切回', async t => {
  const f = fixture(t)
  f.move(); await f.tick(); await f.reply()
  f.move(80); await f.tick()
  assert.equal(f.hover.cycle(1), true)
  assert.deepEqual(f.current, panel)
  await f.reply()
  f.move(81); await f.tick()
  assert.deepEqual(f.current, panel)
  f.move(180); await f.tick(); await f.reply([sibling, panel, windowRect])
  assert.deepEqual(f.current, panel)
  f.hover.cycle(-1)
  assert.deepEqual(f.current, sibling)
})

test('慢检测期间仅保留最新位置，旧结果不能覆盖且请求不会并发', async t => {
  const f = fixture(t)
  f.move(); await f.tick()
  f.move(90); await f.tick()
  f.move(180); await f.tick()
  assert.equal(f.requests.length, 1)
  await f.reply(chain, 0)
  assert.equal(f.requests.length, 2)
  assert.deepEqual(f.requests[1].point, { x: 180, y: 60 })
  assert.deepEqual(f.current, windowRect)
  await f.reply([sibling, panel, windowRect])
  assert.deepEqual(f.current, sibling)
})

test('暂时只返回父层级或忙碌时保留有效控件，离开后正常切换', async t => {
  const f = fixture(t)
  f.move(); await f.tick(); await f.reply()
  f.move(80); await f.tick(); await f.reply([panel, windowRect])
  assert.deepEqual(f.current, button)
  f.move(90); await f.tick(); await f.reply([])
  assert.deepEqual(f.current, button)
  await f.tick(); await f.reply([])
  await f.tick(5000)
  assert.equal(f.requests.length, 4, 'empty responses retry only once')
  f.move(180)
  assert.deepEqual(f.current, panel)
  await f.tick(); await f.reply([sibling, panel, windowRect])
  assert.deepEqual(f.current, sibling)
})

test('Tab 模式切换及跨窗口移动立即清除旧控件，迟到结果不污染新目标', async t => {
  const f = fixture(t)
  f.move(); await f.tick(); await f.reply()
  f.move(80); await f.tick()
  f.move(80, 60, 0, windowRect, false)
  assert.deepEqual(f.current, windowRect)
  await f.reply()
  assert.deepEqual(f.current, windowRect)
  await f.tick(500)
  assert.equal(f.requests.length, 2)
  f.move(80, 60, 0, windowRect, true); await f.tick()
  // Two overlapping windows may have identical bounds; their identities differ.
  f.move(80, 60, 1); await f.tick(); await f.reply()
  assert.deepEqual(f.current, windowRect)
  assert.equal(f.requests.length, 4)
  await f.reply([panel, windowRect])
  assert.deepEqual(f.current, panel)
})

test('取消后结果不再更新界面，同一位置重新进入可重新检测', async t => {
  const f = fixture(t)
  f.move(); await f.tick()
  const count = f.shown.length
  f.hover.cancel(); await f.reply()
  assert.equal(f.shown.length, count)
  assert.equal(f.hover.cycle(1), false)
  f.move(); await f.tick(); await f.reply()
  assert.deepEqual(f.current, button)
  f.move(80); f.hover.cancel(); await f.tick(500)
  assert.equal(f.requests.length, 2)
})

test('检测矩形按可见窗口裁剪而非平移，并过滤无效、不命中及重复层级', async t => {
  const f = fixture(t)
  f.move(10, 60); await f.tick()
  await f.reply([
    { x: 5, y: 40, width: 0, height: 40 },
    { x: NaN, y: 40, width: 50, height: 40 },
    sibling,
    { x: -40, y: 40, width: 100, height: 40 },
    { x: 0, y: 40, width: 60, height: 40 },
  ])
  assert.deepEqual(f.current, { x: 0, y: 40, width: 60, height: 40 })
  f.hover.cycle(1)
  assert.deepEqual(f.current, windowRect)
})

test('缩放下累计移动触发检测，跨过小控件边缘不被微动阈值阻挡', async t => {
  const f = fixture(t), tiny = { x: 58, y: 40, width: 5, height: 40 }
  f.move(60, 60, 0, windowRect, true, 2); await f.tick(); await f.reply([tiny, panel, windowRect])
  f.move(62, 60, 0, windowRect, true, 2); await f.tick()
  assert.equal(f.requests.length, 1)
  f.move(63, 60, 0, windowRect, true, 2); await f.tick()
  assert.equal(f.requests.length, 2)
  assert.deepEqual(f.current, panel)
  await f.reply()
  f.move(68, 60, 0, windowRect, true, 2); await f.tick()
  assert.equal(f.requests.length, 2)
  f.move(70, 60, 0, windowRect, true, 2); await f.tick()
  assert.equal(f.requests.length, 3)
})

test('桌面按屏幕切换，屏间空隙清空候选，均不调用控件检测', async t => {
  const f = fixture(t), other = { x: 900, y: 0, width: 800, height: 600 }
  f.move(60, 60, -1, windowRect, false)
  assert.deepEqual(f.current, windowRect)
  f.move(960, 60, -1, other, false)
  assert.deepEqual(f.current, other)
  f.hover.move({ x: 850, y: 60 }, -1, undefined, false)
  assert.equal(f.current, undefined)
  assert.equal(f.hover.cycle(1), false)
  await f.tick()
  assert.equal(f.requests.length, 0)
})

test('首次检测立即执行，显示截图前即可拿到控件和完整父级', async t => {
  const f = fixture(t)
  let ready = false
  const entry = f.hover.move({ x: 60, y: 60 }, 0, windowRect, true, 1, true).then(() => { ready = true })
  assert.equal(f.requests.length, 1, 'initial detection has no pointer debounce')
  await f.tick(40)
  assert.equal(ready, false)
  await f.reply(); await entry
  assert.deepEqual(f.current, button)
  f.hover.cycle(1)
  assert.deepEqual(f.current, panel)
  await f.tick(500)
  assert.equal(f.requests.length, 1)
})

test('首次检测的等待有上限，慢结果仍可更新；移动后的旧结果被丢弃', async t => {
  const f = fixture(t)
  let ready = false
  const entry = f.hover.move({ x: 60, y: 60 }, 0, windowRect, true, 1, true).then(() => { ready = true })
  await f.tick(119)
  assert.equal(ready, false)
  await f.tick(1); await entry
  assert.deepEqual(f.current, windowRect)
  f.move(180); await f.tick()
  assert.equal(f.requests.length, 1, 'timeout does not create concurrent native calls')
  await f.reply(chain, 0)
  assert.deepEqual(f.current, windowRect)
  assert.deepEqual(f.requests[1].point, { x: 180, y: 60 })
  await f.reply([sibling, panel, windowRect])
  assert.deepEqual(f.current, sibling)
})

test('首次检测失败或取消不会阻塞截图或重新显示过期选区', async t => {
  const f = fixture(t)
  const entry = f.hover.move({ x: 60, y: 60 }, 0, windowRect, true, 1, true)
  f.hover.cancel()
  const count = f.shown.length
  await f.reply(); await entry
  assert.equal(f.shown.length, count)
  const failed = new HoverDetection(async () => { throw Error('provider unavailable') }, () => {})
  await failed.move({ x: 60, y: 60 }, 0, windowRect, true, 1, true)
  failed.cancel()
})
