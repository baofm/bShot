import { createReviewSession, createSolidPng, writeHistoryRecord } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { until, pause } from './lib/webview-test.mjs'

const session = await createReviewSession('pin-close')
const { root, data, report, discover, check, pageFor, stop } = session
const records = join(data, 'screenshots')
await mkdir(records, { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: '', pinShortcut: '', clipboardShortcut: '', closeAllPinsShortcut: '', pinAutoOcr: false }))
const png = await createSolidPng(root, { width: 48, height: 32, color: 'CornflowerBlue' }), id = 'e'.repeat(32)
await writeHistoryRecord(records, { id, width: 48, height: 32, png })
let host, main, history
const key = (page, key) => page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},code:${JSON.stringify(key)}}));true`)
const click = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click();true`)
const closed = page => until(async () => !(await discover()).some(t => t.id === page.target.id), 'window closed')
const alive = async page => (await discover()).some(t => t.id === page.target.id)
const settings = async () => (await main.invoke('get_app_info')).settings
function native(file, args) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts', file), ...args], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr || result.stdout); return result.stdout
}
function nativeWindow(title) {
  const windows = [JSON.parse(native('window-test-native.ps1', ['-ProcessId', String(host.pid), '-Action', 'list']))].flat()
  const found = windows.filter(w => w.Title === title && w.Visible)
  assert.equal(found.length, 1, title + ': ' + JSON.stringify(found)); return found[0]
}
function nativeKey(title, keys) {
  const window = nativeWindow(title)
  native('window-input-native.ps1', ['-ProcessId', String(host.pid), '-WindowHandle', String(window.Handle), '-Action', 'keys', '-Keys', keys])
}
async function start() {
  ;({ host, main } = await session.launch())
  await main.evaluate("Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.trim()==='截图与贴图').click();true")
  await main.invoke('app_action', { action: 'history' }); history = await pageFor('screenshot-history')
}

async function newPin() {
  const existing = (await discover()).map(t => t.id)
  await history.invoke('screenshot_history_action', { action: 'pin', id })
  const pin = await pageFor('image', existing)
  await until(() => pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'), 'pin ready')
  return pin
}
async function dialogFor(pin, shortcut = 'Escape') {
  await key(pin, shortcut)
  const dialog = await pageFor('pin-close')
  await until(() => dialog.evaluate('!!document.querySelector("button.confirm:not(:disabled)")'), 'dialog ready')
  assert.ok(await alive(pin), 'pin is retained before confirmation')
  return dialog
}
try {
  await start()
  assert.equal((await settings()).confirmPinClose, true, 'legacy settings default to confirmation')
  let pin = await newPin()
  await assert.rejects(pin.invoke('pin_close_confirmation', { action: 'confirm', skip: true }))
  await assert.rejects(main.invoke('pin_close_confirmation', { action: 'confirm', skip: true }))
  nativeKey('图片悬浮预览 · bShot', 'ESC')
  let dialog = await pageFor('pin-close')
  await until(() => dialog.evaluate('!!document.querySelector(".pin-close")'), 'dialog mounted')
  report.initialDialog = await dialog.evaluate('({text:document.body.innerText,active:document.activeElement?.outerHTML})')
  await until(() => dialog.evaluate('document.activeElement?.textContent==="取消"'), 'safe initial focus')
  assert.ok(await alive(pin))
  await key(pin, 'Escape'); await key(pin, 'Escape')
  assert.equal((await discover()).filter(t => t.url.includes('window=pin-close')).length, 1)
  const layout = await dialog.evaluate(`(() => {const items=[...document.querySelectorAll('button,label')];return {size:[innerWidth,innerHeight],fits:items.every(e=>{const r=e.getBoundingClientRect();return r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})}})()`)
  assert.ok(layout.fits); assert.ok(layout.size[0] > 48 && layout.size[1] > 32)
  await writeFile(join(root, 'confirmation.png'), Buffer.from((await dialog.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  nativeKey('关闭贴图 · bShot', 'ESC'); await closed(dialog)
  assert.ok(await alive(pin))
  check('真实 Esc 打开确认；小贴图完整显示弹窗，取消默认聚焦，重复按键不叠加，Esc 取消保留贴图')

  dialog = await dialogFor(pin)
  await click(dialog, 'input[type=checkbox]'); await click(dialog, 'footer button:first-child'); await closed(dialog)
  assert.equal((await settings()).confirmPinClose, true)
  dialog = await dialogFor(pin)
  assert.equal(await dialog.evaluate('document.querySelector("input").checked'), false)
  await click(dialog, '.confirm'); await closed(pin); await closed(dialog)
  assert.equal((await settings()).confirmPinClose, true)
  check('勾选后取消不会保存；未勾选确认仅关闭当前贴图，下次继续提示')

  pin = await newPin(); dialog = await dialogFor(pin)
  const nativeDialog = nativeWindow('关闭贴图 · bShot')
  native('close-test-window.ps1', ['-ProcessId', String(host.pid), '-WindowHandle', String(nativeDialog.Handle)])
  await closed(dialog); assert.ok(await alive(pin))
  nativeKey('图片悬浮预览 · bShot', 'ESC')
  dialog = await pageFor('pin-close')
  await until(() => dialog.evaluate('!!document.querySelector("button.confirm:not(:disabled)")'), 'native close restores input')
  await main.invoke('app_action', { action: 'toggle-pins' }); await closed(dialog)
  await main.invoke('app_action', { action: 'toggle-pins' })
  check('关闭弹窗标题栏保留贴图并恢复输入；隐藏贴图会清理确认弹窗')

  await pin.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:' ',code:'Space'}));true")
  await until(() => pin.evaluate('!!document.querySelector(".annotation-surface")'), 'editing')
  await key(pin, 'Escape')
  await until(() => pin.evaluate('!document.querySelector(".annotation-surface")'), 'editing cancelled')
  assert.equal((await discover()).filter(t => t.url.includes('window=pin-close')).length, 0)
  check('编辑状态下 Esc 先退出编辑，不触发关闭确认')

  const other = await newPin()
  dialog = await dialogFor(pin)
  await click(dialog, 'input[type=checkbox]'); await click(dialog, '.confirm'); await closed(pin); await closed(dialog)
  assert.equal((await settings()).confirmPinClose, false)
  assert.equal((JSON.parse(await readFile(join(data, 'settings.json'), 'utf8'))).confirmPinClose, false)
  await until(() => main.evaluate('document.querySelector("[aria-label=关闭贴图前确认]").getAttribute("aria-checked")==="false"'), 'settings UI synchronized')
  await key(other, 'Escape'); await closed(other)
  pin = await newPin(); await key(pin, 'Escape'); await closed(pin)
  assert.equal((await discover()).filter(t => t.url.includes('window=pin-close')).length, 0)
  check('勾选并确认后保存偏好，已有及新贴图都直接关闭，设置页实时同步')

  await stop(); await start()
  assert.equal((await settings()).confirmPinClose, false)
  pin = await newPin(); await key(pin, 'Escape'); await closed(pin)
  await click(main, '[aria-label=关闭贴图前确认]')
  await until(async () => (await settings()).confirmPinClose === true, 'confirmation re-enabled')
  await until(() => main.evaluate('!document.querySelector("[aria-label=关闭贴图前确认]").disabled'), 'save finished')
  const current = await settings()
  await main.invoke('save_settings', { settings: { ...current, builtinShortcuts: { ...current.builtinShortcuts, 'pin.close': ['F7'] } } })
  pin = await newPin(); await key(pin, 'Escape'); await pause(80)
  assert.ok(await alive(pin)); assert.equal((await discover()).filter(t => t.url.includes('window=pin-close')).length, 0)
  dialog = await dialogFor(pin, 'F7')
  await main.invoke('app_action', { action: 'close-all-pins' }); await closed(pin); await closed(dialog)
  check('重启后记住不再提示；可在设置重新开启，自定义关闭快捷键同样确认，关闭全部清理弹窗')
  report.passed = true
} catch (error) { report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error) }
finally {
  try { await stop() } finally { await session.saveReport() }
  console.log('Report: ' + join(root, 'report.json'))
}
