import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import { useWatermark } from '../src/screenshot/useWatermark.ts'
import { AnnotationHistory } from '../src/screenshot/annotation-history.ts'

test('watermark edits cancel without history, apply as one undo and coalesce slider previews', t => {
  let stored = null
  globalThis.localStorage = { getItem: () => stored, setItem: (_, value) => { stored = value } }
  t.after(() => { delete globalThis.localStorage })
  const objects = ref([]), tool = ref('watermark'), revision = ref(0)
  const history = new AnnotationHistory()
  let recording = false
  const editor = useWatermark({
    objects, tool, revision, isRecording: () => recording, draw() {},
    commit(before, merge) { history.commit(before, objects.value, merge); revision.value++ },
  })
  editor.watermarkCommand('begin')
  editor.watermarkCommand('preview', 'first')
  assert.equal(objects.value[0].text, 'first')
  editor.watermarkCommand('cancel')
  assert.equal(objects.value.length, 0)
  assert.equal(revision.value, 0)
  editor.watermarkCommand('begin')
  editor.watermarkCommand('preview', 'kept')
  editor.watermarkCommand('apply')
  assert.equal(revision.value, 1)
  const original = objects.value[0].watermark.opacity
  editor.watermarkCommand('stylePreview.opacity', 40)
  editor.watermarkCommand('stylePreview.opacity', 50)
  objects.value = history.step(objects.value)
  assert.equal(objects.value[0].watermark.opacity, original)
  assert.equal(objects.value[0].text, 'kept')
  recording = true
  editor.watermarkCommand('clear')
  assert.equal(objects.value.length, 1)
  objects.value = history.step(objects.value)
  assert.equal(objects.value.length, 0)
})
