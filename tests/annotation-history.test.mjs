import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import { AnnotationHistory, beforeChange } from '../src/screenshot/annotation-history.ts'

const item = id => ({ id, kind: 'pen', x: 10, y: 20, w: 0, h: 0, color: '#ff4545', width: 4, text: '', points: [[0, 0], [20, 30]] })
const copy = value => JSON.parse(JSON.stringify(value))

test('undo keeps insertion order, nested edits, deletion and independent restored objects', () => {
  const objects = ref([item('a'), item('b'), item('c')]), history = new AnnotationHistory()
  const initial = copy(objects.value)
  let before = beforeChange(objects.value, 'b')
  objects.value[1].points[1][0] = 99
  assert.equal(history.commit(before, objects.value), true)
  const edited = copy(objects.value)
  before = beforeChange(objects.value)
  objects.value.splice(1, 1)
  history.commit(before, objects.value)
  before = beforeChange(objects.value)
  objects.value.splice(1, 0, item('d'))
  history.commit(before, objects.value)
  const final = copy(objects.value)
  objects.value = history.step(objects.value)
  assert.deepEqual(objects.value.map(o => o.id), ['a', 'c'])
  objects.value = history.step(objects.value)
  assert.deepEqual(copy(objects.value), edited)
  objects.value = history.step(objects.value)
  assert.deepEqual(copy(objects.value), initial)
  for (let i = 0; i < 3; i++) objects.value = history.step(objects.value, true)
  assert.deepEqual(copy(objects.value), final)
})

test('merged changes undo to the original value, no-op preserves redo and a new edit drops redo', () => {
  const history = new AnnotationHistory(), objects = ref([item('a')])
  for (const width of [5, 6, 7]) {
    const before = beforeChange(objects.value, 'a')
    objects.value[0].width = width
    history.commit(before, objects.value, width > 5)
  }
  assert.equal(history.undo.length, 1)
  objects.value = history.step(objects.value)
  assert.equal(objects.value[0].width, 4)
  assert.equal(history.commit(beforeChange(objects.value, 'a'), objects.value), false)
  assert.equal(history.redo.length, 1)
  const before = beforeChange(objects.value, 'a')
  objects.value[0].color = '#112233'
  history.commit(before, objects.value)
  assert.equal(history.redo.length, 0)
  objects.value = history.step(objects.value)
  assert.equal(objects.value[0].color, '#ff4545')
})

test('crop translation updates undo and redo once and preserves nested style data', () => {
  const history = new AnnotationHistory(), objects = ref([item('a')])
  let before = beforeChange(objects.value, 'a')
  objects.value[0].x = 30
  objects.value[0].textStyle = { size: 20 }
  history.commit(before, objects.value)
  before = beforeChange(objects.value, 'a')
  objects.value[0].textStyle.size = 24
  history.commit(before, objects.value)
  objects.value = history.step(objects.value)
  objects.value.forEach(o => { o.x += 5; o.y -= 2 })
  history.translate(5, -2)
  objects.value = history.step(objects.value)
  assert.deepEqual([objects.value[0].x, objects.value[0].y], [15, 18])
  objects.value = history.step(objects.value, true)
  objects.value = history.step(objects.value, true)
  assert.equal(objects.value[0].x, 35)
  assert.equal(objects.value[0].textStyle.size, 24)
})

test('80-step limit stores only affected annotations and cancelled gestures need no history', () => {
  const history = new AnnotationHistory(), objects = ref(Array.from({ length: 80 }, (_, i) => item(String(i))))
  for (let i = 0; i < 85; i++) {
    const before = beforeChange(objects.value, '0')
    objects.value[0].x++
    history.commit(before, objects.value)
  }
  assert.equal(history.undo.length, 80)
  assert.ok(history.undo.every(changes => changes.length === 1))
  for (let i = 0; i < 80; i++) objects.value = history.step(objects.value)
  assert.equal(objects.value[0].x, 15)
  const before = beforeChange(objects.value, '0')
  objects.value[0].points.push([99, 99])
  objects.value = before
  assert.deepEqual(copy(objects.value[0].points), [[0, 0], [20, 30]])
  assert.equal(history.redo.length, 80)
})
