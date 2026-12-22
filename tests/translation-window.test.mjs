import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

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
