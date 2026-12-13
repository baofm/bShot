import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createReviewSession, createSolidPng, writeHistoryRecord } from './lib/review-harness.mjs'
import { until } from './lib/webview-test.mjs'

const session = await createReviewSession('pin-text-copy')
const { root, data, report, check, pageFor } = session
const plugin = join(data, 'ocr/plugins/fixture-selection'), clipboardDirectory = join(root, 'clipboard')
await mkdir(plugin, { recursive: true }); await mkdir(clipboardDirectory)
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut:'', pinShortcut:'', clipboardShortcut:'', closeAllPinsShortcut:'', confirmPinClose:false }))
await writeFile(join(data, 'ocr/settings.json'), JSON.stringify({ active:'fixture-selection' }))
const lines = ['ABCD', '测试文字'].map((text, row) => [...text].map((text, i) => ({ text, points:[[10+20*i,20+30*row],[30+20*i,20+30*row],[30+20*i,40+30*row],[10+20*i,40+30*row]] })))
const worker = join(root, 'worker.rs')
await writeFile(worker, 'fn main(){let args=std::env::args().collect::<Vec<_>>();std::fs::write(&args[4],r###"' + JSON.stringify({ protocolVersion:1, text:'ABCD\n测试文字', lines }) + '"###).unwrap();}')
const compiled = spawnSync('rustc', ['--edition=2024', worker, '-o', join(plugin, 'worker.exe')], { windowsHide:true, encoding:'utf8' })
assert.equal(compiled.status, 0, compiled.stderr)
await writeFile(join(plugin, 'plugin.json'), JSON.stringify({ protocolVersion:1, id:'fixture-selection', name:'划词复制测试', version:'1.0.0', platform:'windows-x86_64', executable:'worker.exe', files:['worker.exe'], capabilities:['text','characters'], offline:true }))
const id = 'e'.repeat(32), png = await createSolidPng(root, { width:240, height:120 })
await writeHistoryRecord(join(data, 'screenshots'), { id, width:240, height:120, png })
let receiver, serial = 0, pin, pinHandle, toolbar
const ps = (file, args) => {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts', file), ...args], { windowsHide:true, encoding:'utf8', timeout:15000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout
}
const windows = () => [JSON.parse(ps('window-test-native.ps1', ['-ProcessId', String(session.host.pid), '-Action', 'list']))].flat()
const native = (handle, action, extra = []) => ps('window-input-native.ps1', ['-ProcessId', String(session.host.pid), '-WindowHandle', String(handle), '-Action', action, ...extra])
async function clipboard(op) {
  const id = String(++serial)
  await writeFile(join(clipboardDirectory, 'command-' + id + '.json'), JSON.stringify({ id, op }))
  const result = await until(async () => { try { return JSON.parse(await readFile(join(clipboardDirectory, 'response-' + id + '.json'), 'utf8')) } catch (error) { if (error.code === 'ENOENT') return false; throw error } }, op)
  assert.ok(!result.error, result.error)
  return result.value
}
async function resetClipboard() {
  await pin.invoke('preview_image_action', { action:'copy' })
  assert.equal((await clipboard('checkClipboard')).imageWidth, 240)
}
async function copied(text) {
  await until(async () => (await clipboard('checkClipboard')).text.replaceAll('\r\n', '\n') === text, '剪贴板文字 ' + text)
  await until(() => pin.evaluate('!document.querySelector(".pin-text-selected")'), '复制后清除选区')
}
async function select({ nativeMouse = false, finish = true, crossLine = false } = {}) {
  await resetClipboard()
  native(pinHandle, 'focus')
  const bounds = await pin.evaluate('Array.from(document.querySelectorAll(".pin-text-line"),line=>{const r=line.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})')
  const first = bounds[0], last = crossLine ? bounds[1] : first
  const x = first.x+1, y = first.y+first.height/2
  const endX = last.x+(crossLine ? last.width-1 : last.width/2), endY = last.y+last.height/2
  if (nativeMouse) {
    const scale = await pin.evaluate('devicePixelRatio')
    native(pinHandle, 'drag', ['-X',String(x),'-Y',String(y),'-DeltaX',String(Math.round((endX-x)*scale)),'-DeltaY',String(Math.round((endY-y)*scale))])
  } else {
    await pin.send('Input.dispatchMouseEvent', { type:'mousePressed', x, y, button:'left', buttons:1, clickCount:1 })
    await pin.send('Input.dispatchMouseEvent', { type:'mouseMoved', x:endX, y:endY, button:'left', buttons:1 })
    if (finish) await pin.send('Input.dispatchMouseEvent', { type:'mouseReleased', x:endX, y:endY, button:'left', clickCount:1 })
  }
  await until(() => pin.evaluate('!!document.querySelector(".pin-text-selected")'), '文字选区')
  return { x:endX, y:endY }
}
try {
  receiver = spawn('powershell.exe', ['-NoProfile', '-File', resolve('scripts/desktop-test-receiver.ps1'), '-Directory', clipboardDirectory], { windowsHide:true, stdio:'ignore' })
  await until(async () => { try { return await readFile(join(clipboardDirectory, 'ready.json')) } catch (error) { if (error.code === 'ENOENT') return false; throw error } }, '剪贴板备份')
  const { main } = await session.launch()
  await main.invoke('app_action', { action:'history' })
  const history = await pageFor('screenshot-history')
  await history.invoke('screenshot_history_action', { action:'pin', id })
  pin = await pageFor('image')
  await until(() => pin.evaluate('document.querySelectorAll(".pin-text-line").length===2'), 'OCR 文字坐标')
  pinHandle = windows().find(w => w.Title === '图片悬浮预览 · bShot').Handle
  await select({ nativeMouse:true })
  toolbar = await pageFor('pin-toolbar')
  await until(() => toolbar.evaluate('!!document.querySelector("[aria-label=划词菜单]")'), '划词菜单')
  native(windows().find(w => w.Foreground).Handle, 'keys', ['-Keys','CTRL+C'])
  await copied('AB')
  check('Windows 原生鼠标划词后，Ctrl+C 只复制选中的部分文字')

  for (const target of ['pin', 'toolbar']) {
    await select({ crossLine:true })
    const page = target === 'pin' ? pin : toolbar
    const handle = target === 'pin' ? pinHandle : windows().find(w => w.Title === '贴图工具栏 · bShot').Handle
    native(handle, 'focus')
    await until(() => page.evaluate('document.hasFocus()'), '复制目标获得焦点')
    assert.equal(await page.evaluate('document.execCommand("copy")'), true)
    await copied('ABCD\n测试文字')
  }
  check('焦点位于贴图或独立划词菜单时，原生 copy 事件均复制跨行文字')

  const settings = (await main.invoke('get_app_info')).settings
  await main.invoke('save_settings', { settings:{ ...settings, builtinShortcuts:{ 'capture.copy':['F9'] } } })
  await select()
  native(windows().find(w => w.Foreground).Handle, 'keys', ['-Keys','CTRL+C'])
  await copied('AB')
  await select()
  native(windows().find(w => w.Foreground).Handle, 'keys', ['-Keys','F9'])
  await copied('AB')
  native(pinHandle, 'keys', ['-Keys','F9'])
  await until(async () => (await clipboard('checkClipboard')).imageWidth === 240, '自定义快捷键复制图片')
  check('修改图片复制快捷键后，Ctrl+C 仍复制划词；自定义按键也可复制文字和图片')

  const end = await select({ finish:false })
  try {
    native(pinHandle, 'keys', ['-Keys','CTRL+C'])
    await copied('AB')
  } finally { await pin.send('Input.dispatchMouseEvent', { type:'mouseReleased', ...end, button:'left', clickCount:1 }) }
  check('拖选尚未松开鼠标时按 Ctrl+C，也能复制当前文字选区')

  await main.invoke('save_settings', { settings:{ ...settings, builtinShortcuts:{} } })
  native(pinHandle, 'keys', ['-Keys','CTRL+C'])
  await until(async () => (await clipboard('checkClipboard')).imageWidth === 240, '默认快捷键复制图片')
  check('没有文字选区时，默认 Ctrl+C 继续复制整张图片')

  report.macos = '平台按键逻辑由 tests/platform-shortcuts.test.mjs 覆盖；此 Windows 验收未在 macOS 真机运行。'
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error)
  if (pin) report.diagnostics = await pin.evaluate('({platform:navigator.platform,focus:document.hasFocus(),selection:document.querySelectorAll(".pin-text-selected").length,busy:document.querySelector(".image-preview")?.getAttribute("aria-busy"),error:document.querySelector("[role=alert]")?.textContent,keys:window.__copyKeys})').catch(() => null)
  console.error(report.diagnostics)
}
finally {
  try { await session.stop() } finally {
    if (receiver?.exitCode === null) await clipboard('close')
    await session.saveReport()
    console.log('Report: ' + join(root, 'report.json'))
  }
}
