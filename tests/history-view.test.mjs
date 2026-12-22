import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import { setupView } from './setup-view.mjs'

const entries = () => [{ id: 'first', note: '' }, { id: 'second', note: '' }]
async function history(t, invoke) {
  const observed = []
  const host = await setupView('ScreenshotHistory', {
    invoke, globals: {
      window: { setTimeout: () => 0 },
      IntersectionObserver: class {
        observe(card) { observed.push(card.id) }
        disconnect() { observed.length = 0 }
      },
    },
  })
  t.after(host.unmount)
  host.view.viewport.value = { querySelectorAll: () => host.view.filtered.value }
  await host.view.refresh()
  await nextTick()
  assert.deepEqual(observed, ['first', 'second'])
  return { ...host.view, observed }
}

test('index refresh does not unlock a pending export or allow concurrent deletion', async t => {
  const index = Promise.withResolvers(), exporting = Promise.withResolvers(), actions = []
  const view = await history(t, async (name, args) => {
    if (name === 'screenshot_history') return entries()
    actions.push(args.action)
    if (args.action === 'index') return index.promise
    if (args.action === 'export') return exporting.promise
  })
  view.select('first', true)
  const indexing = view.buildIndex()
  await view.action('delete', 'first')
  await view.action('clear')
  await view.batch('delete')
  const batch = view.batch('export')
  index.resolve()
  await indexing
  assert.equal(view.busy.value, true)
  assert.deepEqual(actions, ['index', 'export', 'index'])
  exporting.resolve({ cancelled: true })
  await batch
  assert.equal(view.busy.value, false)
})

test('search results are observed even when pinning finishes later', async t => {
  const pin = Promise.withResolvers(), result = Promise.withResolvers()
  const view = await history(t, async (name, args) => {
    if (name === 'screenshot_history') return args?.query ? result.promise : entries()
    return pin.promise
  })
  view.query.value = 'second'
  await nextTick()
  const search = view.search(), action = view.action('pin', 'first')
  result.resolve(entries().slice(1))
  await search
  await nextTick()
  assert.equal(view.busy.value, true)
  assert.deepEqual(view.observed, ['second'])
  pin.resolve()
  await action
  assert.deepEqual(view.observed, ['second'])
})
