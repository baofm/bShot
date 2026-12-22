import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setupView } from './setup-view.mjs'

for (const name of ['ScreenshotHistory', 'recording/Recorder', 'recording/RecordingBorder']) {
  test(name + ' unregisters listeners that finish registering after unmount', async () => {
    const late = Promise.withResolvers()
    let registered = 0, released = 0
    const host = await setupView(name, {
      listen: () => { registered++; return late.promise },
      invoke: () => assert.fail('unexpected IPC after disposal'),
      globals: { devicePixelRatio: 1 },
    })
    const started = host.mount()
    host.unmount()
    late.resolve(() => released++)
    await started
    assert.equal(registered, 1)
    assert.equal(released, 1)
  })
}

for (const [name, last] of [['recording/Recorder', 'recording_action'], ['recording/RecordingBorder', 'recording_wait']]) {
  test(name + ' cannot install timers or keyboard handlers after late IPC', async () => {
    const entered = Promise.withResolvers(), result = Promise.withResolvers()
    let registered = 0, released = 0, observers = 0
    class Observer { constructor() { observers++ } disconnect() { observers-- } }
    const host = await setupView(name, {
      listen: async () => { registered++; return () => released++ },
      invoke: async command => {
        if (command === last) { entered.resolve(); return result.promise }
        return { phase: 'ready', duration: 0 }
      },
      globals: {
        devicePixelRatio: 1, ResizeObserver: Observer, MutationObserver: Observer,
        window: { addEventListener: () => assert.fail('late listener'), removeEventListener() {} },
        setInterval: () => assert.fail('late timer'),
      },
    })
    const started = host.mount()
    await entered.promise
    host.unmount()
    result.resolve({ phase: 'ready', duration: 0, width: 800, height: 600 })
    await started
    assert.ok(registered > 0)
    assert.equal(released, registered)
    assert.equal(observers, 0)
  })
}
