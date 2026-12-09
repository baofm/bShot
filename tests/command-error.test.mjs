import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandError, CommandError } from '../src/api/error.ts'

test('IPC errors retain their code and readable message through existing UI rendering', () => {
  const error = commandError({ code: 'SESSION_CLOSED', message: '截图窗口已关闭' })
  assert.ok(error instanceof CommandError)
  assert.equal(error.code, 'SESSION_CLOSED')
  assert.equal(error.message, '截图窗口已关闭')
  assert.equal(String(error), '截图窗口已关闭')
  const original = new Error('network')
  assert.equal(commandError(original), original)
  assert.equal(String(commandError('legacy message')), 'legacy message')
  assert.equal(String(commandError(null)), 'null')
})
