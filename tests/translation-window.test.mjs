import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { setupView } from './setup-view.mjs'

const html = await readFile(new URL('../plugins/translation/translation.html', import.meta.url), 'utf8')
function openPage() {
  const elements = {}, sent = [], events = {}
  const parent = { postMessage: message => sent.push(message) }
  const document = { getElementById: id => elements[id] ??= { value: '', options: [], add() {}, setAttribute() {} } }
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    parent, document, Option: class {}, addEventListener: (name, callback) => { events[name] = callback },
  })
  const send = data => events.message({ source: parent, data: { channel: 'bshot-translation', ...data } })
  return { elements, sent, send }
}

test('OCR failure survives new settings, then manual text takes over and can retry a translation', async () => {
  const { elements, sent, send } = openPage()
  const failed = { type: 'init', loading: false, sourceError: '无法识别' }
  send(failed)
  send({ type: 'settings' })
  assert.equal(elements.status.textContent, '无法识别')
  assert.equal(elements.reload.hidden, false)
  elements.original.value = 'manual'
  elements.original.oninput()
  send(failed)
  assert.equal(elements.reload.hidden, true)
  const action = elements.translate.onclick()
  const { requestId, text } = sent.at(-1)
  assert.equal(text, 'manual')
  send({ type: 'response', requestId, error: '服务不可用' })
  await action
  assert.equal(elements.translate.textContent, '重试翻译')
  assert.equal(elements.status.textContent, '服务不可用')
  const retry = elements.translate.onclick()
  send({ type: 'settings' })
  send({ type: 'response', requestId: sent.at(-1).requestId, result: { text: 'late' } })
  await retry
  assert.equal(elements.translated.value, '')
  assert.equal(elements.translate.disabled, false)
})

test('reloading the plugin isolates reused request IDs and cancels old work before translating again', async t => {
  const events = {}, responses = [], requests = [], cancellations = []
  const frame = { postMessage: msg => { if (msg.type === 'response') responses.push(msg) } }
  const host = await setupView('plugins/TranslationWindow', {
    listen: async (name, fn) => { events[name] = fn; return () => {} },
    invoke: async name => {
      if (name === 'get_translation_page') return { urlPath: 'translation.html' }
      if (name === 'translation_source') return 'source'
      const task = Promise.withResolvers()
      if (name === 'translate_text') requests.push(task)
      else if (name === 'cancel_translation') cancellations.push(task)
      else throw Error(name)
      return task.promise
    },
    globals: {
      document: { documentElement: { dataset: {} } },
      MutationObserver: class { observe() {} disconnect() {} },
      window: { addEventListener(name, fn) { events[name] = fn }, removeEventListener() {} },
    },
  })
  t.after(host.unmount)
  await host.mount()
  host.view.frame.value = { contentWindow: frame }
  const send = type => events.message({ source: host.view.frame.value.contentWindow,
    data: { channel: 'bshot-translation', type, requestId: '1', text: 'hello', source: 'auto', target: 'en' } })
  await send('ready')
  const first = send('translate')
  await send('ready')
  const second = send('translate')
  assert.equal(requests.length, 1)
  requests[0].reject('已取消')
  await first
  assert.equal(responses.length, 0)
  cancellations[0].resolve()
  await new Promise(resolve => setImmediate(resolve))
  requests[1].resolve({ text: 'new' })
  await second
  assert.equal(responses[0].result.text, 'new')
  const third = send('translate')
  await events['translation-settings-changed']()
  assert.equal(cancellations.length, 2)
  cancellations[1].resolve()
  requests[2].reject('已取消')
  await third
})
