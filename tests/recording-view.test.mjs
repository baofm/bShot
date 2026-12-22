import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setupView } from './setup-view.mjs'

test('restart preserves stop, restart and drawing errors', async t => {
  const calls = []
  const host = await setupView('recording/Recorder', {
    invoke: async (name, args) => {
      const action = args.action ?? args.command.action
      calls.push(action)
      throw Error(action + ' failed')
    },
  })
  t.after(host.unmount)
  const { accept, confirm, confirmed, error } = host.view
  for (const [phase, action] of [['recording', 'stop'], ['playback', 'restart'], ['ready', 'clear']]) {
    accept({ phase, duration: 1 })
    confirm.value = 'restart'
    await confirmed()
    assert.ok(error.value.includes(action + ' failed'))
  }
  assert.deepEqual(calls, ['stop', 'restart', 'clear'])
})

test('short and empty recordings reset the previous trim range and keep valid bounds', async t => {
  const host = await setupView('recording/Recorder', {})
  t.after(host.unmount)
  const { accept, edit, trim, trimBounds, trimStyle, position, play, playing } = host.view
  for (const duration of [5, 1 / 60, .005, 0]) {
    accept({ phase: 'ready', duration: 0 })
    accept({ phase: 'playback', duration })
    assert.equal(edit.start, 0)
    assert.equal(edit.end, duration)
    assert.equal(position.value, 0)
    assert.equal(trimStyle.value.width, duration ? '100%' : '0%')
    trim('start', 4)
    trim('end', -1)
    assert.ok(edit.start >= 0 && edit.start <= trimBounds.value.startMax + 1e-10)
    assert.ok(edit.end >= trimBounds.value.endMin && edit.end <= duration)
  }
  play()
  assert.equal(playing.value, false)
})

test('hidden recording borders use the device scale until layout is available', async t => {
  for (const [innerWidth, width, expected] of [[0, 800, .5], [100, 0, .5], [602, 800, .75]]) {
    const host = await setupView('recording/RecordingBorder', { globals: { innerWidth, devicePixelRatio: 2 } })
    t.after(host.unmount)
    const { base, resized, scale } = host.view
    base.value = { width }
    resized()
    assert.equal(scale.value, expected)
  }
})
