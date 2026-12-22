import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createReviewSession } from './lib/review-harness.mjs'
import { until } from './lib/webview-test.mjs'

const session = await createReviewSession('shortcut-conflicts')
assert.equal(session.build.identifier, 'dev.baofm.bshot.review')
const reserved = 'Ctrl+Alt+Shift+F9'
await writeFile(join(session.data, 'settings.json'), JSON.stringify({
  captureShortcut: reserved, pinShortcut: '', clipboardShortcut: '', closeAllPinsShortcut: '', builtinNumpadMixed: true,
  builtinShortcuts: { 'capture.copy': ['F6'], 'scroll.auto': ['Enter'], 'capture.detect': ['Ctrl+Alt+Shift+F12'] },
}))
const blocker = spawn('powershell.exe', ['-NoProfile', '-File', resolve('scripts/reserve-test-shortcut.ps1')], { windowsHide: true })
try {
  let ready = ''
  blocker.stdout.on('data', chunk => ready += chunk)
  await until(() => ready.includes('READY'), 'reserved F9')
  const { main } = await session.launch()
  const info = () => main.invoke('get_app_info')
  const save = settings => main.invoke('save_settings', { settings })
  const initial = await info()
  assert.equal(initial.shortcutErrors.length, 1)
  assert.ok(initial.shortcutErrors[0].includes(reserved))
  await save({ ...initial.settings, theme: 'dark', historyShortcut: 'Ctrl+Alt+Shift+F11' })
  const changed = await info()
  assert.equal(changed.settings.theme, 'dark')
  assert.equal(changed.settings.historyShortcut, 'Ctrl+Alt+Shift+F11')
  assert.equal(changed.shortcutErrors.length, 1)
  await assert.rejects(save({ ...changed.settings, captureShortcut: '', historyShortcut: reserved }), /注册失败/)
  assert.deepEqual((await info()).settings, changed.settings)
  blocker.stdin.end('\n')
  await until(() => blocker.exitCode !== null, 'release F9')
  await save({ ...changed.settings, theme: 'light' })
  assert.deepEqual((await info()).shortcutErrors, [])
  session.check('已被占用的旧按键不阻断其他设置，新冲突仍回滚，释放后重试注册成功')

  const nav = label => main.evaluate(`Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.trim()===${JSON.stringify(label)}).click();true`)
  const click = selector => main.evaluate(`document.querySelector(${JSON.stringify(selector)}).click();true`)
  const saved = () => until(() => main.evaluate('!document.querySelector(".save-status .spin")'), 'settings saved')
  await main.invoke('app_action', { action: 'show-main' })
  await nav('内置快捷键')
  await click('[data-action="capture.copy"] .reset-shortcut')
  const message = await main.evaluate('document.querySelector(".shortcut-conflict").textContent')
  assert.match(message, /Enter.*切换自动滚动/)
  assert.doesNotMatch(message, /Ctrl/)
  await click('.shortcut-conflict .confirm')
  await saved()
  const restored = (await info()).settings.builtinShortcuts
  assert.equal(restored['capture.copy'], undefined)
  assert.deepEqual(restored['scroll.auto'], [])
  session.check('恢复复制键准确提示长截图的 Enter 冲突，确认后清除被占用的绑定')

  await nav('快捷键 / 动作')
  await main.evaluate("document.getElementById('pinShortcut').focus();true")
  await until(() => main.evaluate("document.getElementById('pinShortcut').placeholder.startsWith('请')"), 'shortcut ready')
  await main.evaluate("document.getElementById('pinShortcut').dispatchEvent(new KeyboardEvent('keydown',{key:'F12',code:'F12',ctrlKey:true,altKey:true,shiftKey:true,bubbles:true}));true")
  assert.match(await main.evaluate('document.querySelector("[aria-label=全局快捷键冲突]").textContent'), /切换窗口/)
  assert.deepEqual((await info()).settings.builtinShortcuts, restored)
  await click('[aria-label="全局快捷键冲突"] .confirm')
  await saved()
  const transferred = (await info()).settings
  assert.equal(transferred.pinShortcut, 'Ctrl+Alt+Shift+F12')
  assert.deepEqual(transferred.builtinShortcuts['capture.detect'], [])
  session.check('从内置动作转移到全局动作需确认，两处修改同时生效')
  session.report.passed = true
} catch (error) {
  session.report.passed = false
  session.report.error = error.stack
  throw error
} finally {
  if (!blocker.stdin.writableEnded) blocker.stdin.end('\n')
  await session.stop()
  console.log('Report: ' + await session.saveReport())
}
