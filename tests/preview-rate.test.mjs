import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PreviewRate } from '../src/screenshot/preview-rate.ts'

test('preview bursts skip intermediate versions while forced final refresh is immediate', () => {
  const rate = new PreviewRate(), sent = []
  for (const time of [0,90,180,270,360,450,540]) {
    if (!rate.remaining(time)) { sent.push(time); rate.sent(time) }
  }
  assert.deepEqual(sent, [0,270,540])
  assert.equal(rate.remaining(600),180)
  assert.equal(rate.remaining(600,true),0)
  rate.sent(600)
  assert.equal(rate.remaining(840),0)
})
