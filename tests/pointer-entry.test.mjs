import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PointerEntryState } from '../src/screenshot/pointer-entry.ts'

test('进入截图时左键已按下，首次移动沿用进入锚点无缝开始框选', () => {
  const state = new PointerEntryState()
  state.arm({ x: 100, y: 120 })
  assert.deepEqual(state.adoptDragOnMove(1, { x: 140, y: 160 }, true), { x: 100, y: 120 })
  // Anchor is consumed once adopted; subsequent moves during active drag do not re-adopt.
  assert.equal(state.adoptDragOnMove(1, { x: 180, y: 200 }, false), undefined)
})

test('进入截图后未按左键移动会清除初始锚点，不误触框选', () => {
  const state = new PointerEntryState()
  state.arm({ x: 100, y: 120 })
  assert.equal(state.adoptDragOnMove(0, { x: 200, y: 220 }, true), undefined)
  // If a drag is later adopted without pointerdown, it anchors at the current move point.
  assert.deepEqual(state.adoptDragOnMove(1, { x: 240, y: 260 }, true), { x: 240, y: 260 })
})

test('取消拖动后在左键松开前不会自动重启框选，松开或重新按下后恢复', () => {
  const state = new PointerEntryState()
  state.arm({ x: 50, y: 60 })
  state.onCancelDrag()
  assert.equal(state.adoptDragOnMove(1, { x: 80, y: 90 }, true), undefined)
  assert.equal(state.adoptDragOnMove(0, { x: 85, y: 95 }, true), undefined)
  assert.deepEqual(state.adoptDragOnMove(1, { x: 90, y: 100 }, true), { x: 90, y: 100 })

  state.onCancelDrag()
  state.onPointerDown()
  assert.deepEqual(state.adoptDragOnMove(1, { x: 120, y: 130 }, true), { x: 120, y: 130 })
})

test('已有选区或锁定状态时不接管拖动', () => {
  const state = new PointerEntryState()
  state.arm({ x: 10, y: 20 })
  assert.equal(state.adoptDragOnMove(1, { x: 40, y: 50 }, false), undefined)
})
