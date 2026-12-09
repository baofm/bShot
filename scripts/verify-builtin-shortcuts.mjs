import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { connect, targets, until, pause } from './lib/webview-test.mjs'
import { prepareTestOcr } from './lib/ocr-test-plugin.mjs'

const build = await loadVerifiedBuild()
assert.equal(build.identifier, 'dev.baofm.bshot.review')
const root = resolve(`artifacts/builtin-shortcuts/run-${Date.now()}`), data = join(root, 'data')
const fixtureDirectory = join(root, 'fixture'), clipboardDirectory = join(root, 'clipboard')
await mkdir(data, { recursive: true }); await mkdir(clipboardDirectory)
await prepareTestOcr(data)
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: 'Ctrl+Alt+A', pinShortcut: '', clipboardShortcut: '', builtinNumpadMixed: true, builtinShortcuts: { 'capture.finish': ['F6', 'F7'] }, screenshot: { windowSnapping: false } }))
const report = { build, checks: [] }, pages = []
let host, main, fixture, fixtureInfo, receiver, serial = 0, fixtureSerial = 0, launches = 0, log = ''
const discover = () => targets([data])
const check = text => { report.checks.push(text); console.log('PASS ' + text) }
const powershell = (file, args) => spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts', file), ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
function native(process, handle, keys) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts/window-input-native.ps1'), '-ProcessId', String(process.pid), '-WindowHandle', String(handle), '-Action', 'keys', '-Keys', keys], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
}
function windows() {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts/window-test-native.ps1'), '-ProcessId', String(host.pid), '-Action', 'list'], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return [JSON.parse(result.stdout)].flat()
}
async function fixtureCommand(op, args = {}) {
  const id = ++fixtureSerial
  await writeFile(join(fixtureDirectory, 'command.json'), JSON.stringify({ id, op, ...args }))
  await until(async () => { try { return JSON.parse(await readFile(join(fixtureDirectory, 'response.json'), 'utf8')).id === id } catch { return false } }, op)
}
async function focusScrollTarget() {
  await fixtureCommand('activate')
  const args = ['-NoProfile', '-File', resolve('scripts/window-input-native.ps1'), '-ProcessId', String(fixture.pid), '-WindowHandle', String(fixtureInfo.handle)]
  const geometry = spawnSync('powershell.exe', [...args, '-Action', 'geometry'], { windowsHide: true, encoding: 'utf8' })
  const { x, y, scale } = JSON.parse(geometry.stdout)
  const click = spawnSync('powershell.exe', [...args, '-Action', 'activate-click', '-X', String((fixtureInfo.viewport[0]+100-x)/scale), '-Y', String((fixtureInfo.viewport[1]+100-y)/scale)], { windowsHide: true, encoding: 'utf8' })
  assert.equal(click.status, 0, click.stderr)
  const result = spawnSync('powershell.exe', [...args, '-Action', 'focus'], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  if (result.status !== 0) {
    console.error('Fixture geometry', geometry.stdout, fixtureInfo, 'Status', spawnSync('powershell.exe', [...args, '-Action', 'status'], {windowsHide:true,encoding:'utf8'}).stdout)
    const overlay=windows().find(w=>w.Title==='bShot 屏幕选择'&&w.Visible)
    spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-input-native.ps1'),'-ProcessId',String(host.pid),'-WindowHandle',String(overlay.Handle),'-Action','screenshot','-OutputPath',join(root,'scroll-desktop.png')],{windowsHide:true,encoding:'utf8'})
  }
  assert.equal(result.status, 0, result.stderr || result.stdout)
}
async function clipboard(op) {
  const id = String(++serial)
  await writeFile(join(clipboardDirectory, `command-${id}.json`), JSON.stringify({ id, op }))
  const response = await until(async () => { try { return JSON.parse(await readFile(join(clipboardDirectory, `response-${id}.json`), 'utf8')) } catch (error) { if (error.code === 'ENOENT') return false; throw error } }, op)
  if (response.error) throw Error(response.error)
  return response.value
}
async function pageFor(kind) {
  const target = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === kind), kind)
  const page = await connect(target); page.target = target; pages.push(page); return page
}
async function launch() {
  host = spawn(build.executable, [], { windowsHide: true, env: reviewEnvironment(data, join(data, `webview-${++launches}`)), stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', b => log += b); host.stderr.on('data', b => log += b)
  main = await connect(await until(async () => (await discover()).find(t => t.url === 'http://tauri.localhost/'), 'main')); pages.push(main)
  await until(() => main.evaluate('!!document.querySelector(".dashboard")'), 'home')
}
async function stop() {
  await main.evaluate("void window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'});true")
  await until(() => host.exitCode !== null, 'exit'); assert.equal(host.exitCode, 0)
}
const key = (page, key, options = {}) => page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key, ...options })}));true`)
const click = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click();true`)
async function saved() { await until(() => main.evaluate('!document.querySelector(".save-status .spin") && !document.querySelector(".builtin-row input:disabled")'), 'saved') }
async function navigate() {
  await main.invoke('app_action', { action: 'show-main' })
  await until(() => main.evaluate('document.hasFocus()'), 'settings focused')
  await main.evaluate("Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.trim()==='内置快捷键').click();true")
  await until(() => main.evaluate('!!document.querySelector(".builtin-row input")'), 'builtin page')
}
async function focus(id) {
  await saved()
  await click(main, '#tab-' + id.split('.')[0])
  await main.evaluate(`document.getElementById(${JSON.stringify(`builtin-${id}`)}).focus();true`)
  await until(() => main.evaluate(`document.getElementById(${JSON.stringify(`builtin-${id}`)}).placeholder.startsWith('请')`), 'recorder ready').catch(async error => {
    console.error(await main.evaluate(`({active:document.activeElement?.outerHTML,inputs:Array.from(document.querySelectorAll('.builtin-row input')).slice(0,3).map(e=>e.outerHTML),error:document.querySelector('.inline-error')?.textContent,focus:document.hasFocus()})`)); throw error
  })
}
async function record(id, event, type = 'keydown') {
  await focus(id)
  await main.evaluate(`document.getElementById(${JSON.stringify(`builtin-${id}`)}).dispatchEvent(new ${type === 'wheel' ? 'WheelEvent' : 'KeyboardEvent'}(${JSON.stringify(type)},${JSON.stringify({ bubbles: true, cancelable: true, ...event })}));true`)
  await saved()
}
const settings = async () => (await main.invoke('get_app_info')).settings
async function update(builtinShortcuts) { await main.invoke('save_settings', { settings: { ...await settings(), builtinShortcuts } }) }
async function closed(page) { await until(async () => !(await discover()).some(t => t.id === page.target.id), 'window closed') }
async function begin() {
  await until(() => main.evaluate('!window.__capturePending'), 'previous capture returned')
  if (fixtureInfo) await focusScrollTarget()
  await main.evaluate("window.__capturePending=true;window.__captureError=null;window.__TAURI_INTERNALS__.invoke('app_action',{action:'screenshot'}).catch(e=>window.__captureError=String(e?.message ?? e)).finally(()=>window.__capturePending=false);true")
  const page = await pageFor('frozen-screen')
  await until(() => page.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready === "true"'), 'capture ready')
  page.info = await page.invoke('get_frozen_screen_info', { id: new URL(page.target.url).searchParams.get('request') })
  return page
}
async function drag(page, selector, from, to) {
  const base = await page.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.x,r.y]})()`)
  for (const [type, point] of [['mousePressed', from], ['mouseMoved', to], ['mouseReleased', to]]) await page.send('Input.dispatchMouseEvent', { type, x: base[0] + point[0], y: base[1] + point[1], button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 })
}
async function select(page, physical = [150, 180, 320, 200]) {
  const [x,y,w,h] = physical, { origin, scale } = page.info
  await drag(page, '.frozen-overlay', [(x-origin[0])/scale,(y-origin[1])/scale], [(x+w-origin[0])/scale,(y+h-origin[1])/scale])
  await until(() => page.evaluate('!!document.querySelector(".annotation-done")&&!document.querySelector(".annotation-done").disabled'), 'annotation ready')
}
const pixels = async page => createHash('sha256').update(await page.evaluate('document.querySelector(".annotation-surface canvas").toDataURL()')).digest('hex')
const overrides = {
  'capture.finish': ['F6'], 'capture.cancel': ['F7'], 'capture.copy': ['F8'], 'capture.selectAll': ['F2'], 'capture.moveRight': ['F3'], 'capture.pan': ['P'], 'capture.long': ['G'], 'capture.record': [],
  'annotation.geometry': ['R'], 'annotation.undo': ['U'], 'annotation.redo': ['Y'], 'annotation.delete': ['X'], 'annotation.text': ['B'], 'annotation.textRight': ['Alt+H'], 'annotation.pan': ['H'],
  'pin.close': ['F7'], 'pin.edit': ['F4'], 'pin.copy': ['F8'], 'pin.reset': ['F9'], 'pin.zoom': ['Alt+Wheel'], 'pin.opacity': ['Shift+Wheel'], 'pin.shadow': [],
  'scroll.copy': ['F6'], 'scroll.cancel': ['F7'], 'scroll.save': ['Ctrl+F9'], 'scroll.edit': ['F8'], 'scroll.auto': ['Shift+A'], 'scroll.pause': ['Ctrl+L'],
}
try {
  receiver = powershell('desktop-test-receiver.ps1', ['-Directory', clipboardDirectory]); receiver.stderr.on('data', b => log += b)
  await until(async () => { try { return await readFile(join(clipboardDirectory, 'ready.json')) } catch { return false } }, 'clipboard backup')
  await launch(); await navigate()
  assert.deepEqual((await settings()).builtinShortcuts['capture.finish'], ['F6'])
  for (const tab of ['capture', 'annotation', 'pin', 'scroll', 'recording']) {
    await click(main, '#tab-' + tab)
    assert.ok(await main.evaluate('Array.from(document.querySelectorAll(".builtin-row")).every(row=>row.querySelectorAll("input").length===1)'))
    assert.ok(!await main.evaluate('document.querySelector(".shortcut-page").textContent.includes("备用")'))
  }
  check('旧双按键配置保留第一组，所有分组每项操作仅显示一个按键框')
  await record('capture.finish', { key: 'F6', code: 'F6' })
  await record('capture.finish', { key: 'F7', code: 'F7' })
  assert.deepEqual((await settings()).builtinShortcuts['capture.finish'], ['F7'])
  await record('capture.finish', { key: 'F6', code: 'F6' })
  await record('capture.copy', { key: 'F6', code: 'F6' })
  assert.ok(await main.evaluate('!!document.querySelector(".shortcut-conflict")'))
  assert.equal((await settings()).builtinShortcuts['capture.copy'], undefined)
  await click(main, '.shortcut-conflict button')
  await click(main, '[aria-label="清除完成截图快捷键"]'); await saved()
  assert.deepEqual((await settings()).builtinShortcuts['capture.finish'], [])
  await click(main, '[aria-label="恢复完成截图默认快捷键"]'); await saved()
  assert.equal((await settings()).builtinShortcuts['capture.finish'], undefined)
  await record('capture.detect', { key: 'Escape', code: 'Escape' }) // Conflict, Escape is recorded rather than canceling.
  assert.ok(await main.evaluate('!!document.querySelector(".shortcut-conflict")'))
  await click(main, '.shortcut-conflict button')
  await record('capture.copy', {key:'F6',code:'F6'})
  await record('annotation.undo', {key:'F6',code:'F6'})
  await click(main, '.shortcut-conflict .confirm'); await saved()
  assert.deepEqual((await settings()).builtinShortcuts['capture.copy'], [])
  assert.deepEqual((await settings()).builtinShortcuts['annotation.undo'], ['F6'])
  await focus('capture.finish')
  native(host, windows().find(w => w.Title === 'bShot · 截图与贴图').Handle, 'CTRL+ALT+A')
  await until(() => main.evaluate('document.querySelector(".inline-error")?.textContent.includes("全局")'), 'global conflict')
  assert.ok(!(await discover()).some(t => t.url.includes('window=frozen-screen')))
  await focus('capture.pan')
  await main.evaluate("(()=>{const input=document.getElementById('builtin-capture.pan');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Alt',code:'AltLeft',ctrlKey:true,altKey:true,bubbles:true}));input.dispatchEvent(new KeyboardEvent('keyup',{key:'Alt',code:'AltLeft',ctrlKey:true,bubbles:true}));return true})()")
  await until(async () => (await settings()).builtinShortcuts['capture.pan']?.[0] === 'Ctrl+Alt', 'modifier recorded')
  await record('pin.opacity', { deltaY: 120, shiftKey: true }, 'wheel')
  assert.deepEqual((await settings()).builtinShortcuts['pin.opacity'], ['Shift+Wheel'])
  await focus('pin.close'); await click(main, '[aria-label="取消录入"]')
  assert.equal((await settings()).builtinShortcuts['pin.close'], undefined)
  await main.evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('恢复全部默认')).click();true")
  await click(main, '.reset-confirm .confirm'); await saved()
  assert.deepEqual((await settings()).builtinShortcuts, {})
  check('内置按键录入、替换、清除、恢复、冲突回退、全局冲突、取消录入、拖动与滚轮录入通过')

  const defaultPage = await begin(); await select(defaultPage)
  await key(defaultPage, 'w', { code: 'KeyW', ctrlKey: true })
  assert.ok((await discover()).some(t => t.id === defaultPage.target.id))
  await key(defaultPage, 'Escape'); await closed(defaultPage)
  check('恢复默认后旧备用 Ctrl+W 不再取消截图，主按键 Esc 正常生效')

  await update(overrides)
  await assert.rejects(update({ ...overrides, 'capture.finish': ['F6', 'F12'] }), /只能设置一组按键/)
  await assert.rejects(update({ ...overrides, 'annotation.undo': ['F6'] }))
  await assert.rejects(update({ ...overrides, 'pin.zoom': ['Ctrl+A'] }))
  await assert.rejects(update({ ...overrides, unknown: ['A'] }))
  assert.deepEqual((await settings()).builtinShortcuts, overrides)
  await stop(); await launch()
  assert.deepEqual((await settings()).builtinShortcuts, overrides)
  check('后端拒绝冲突和无效配置，重启恢复全部自定义按键')

  let page = await begin()
  const start = [(150-page.info.origin[0])/page.info.scale,(180-page.info.origin[1])/page.info.scale]
  await page.send('Input.dispatchMouseEvent', { type:'mousePressed', x:start[0], y:start[1], button:'left', buttons:1, clickCount:1 })
  await page.send('Input.dispatchMouseEvent', { type:'mouseMoved', x:start[0]+80, y:start[1]+40, button:'left', buttons:1 })
  await key(page, 'p', { code:'KeyP' })
  await page.send('Input.dispatchMouseEvent', { type:'mouseMoved', x:start[0]+100, y:start[1]+60, button:'left', buttons:1 })
  await page.evaluate("window.dispatchEvent(new KeyboardEvent('keyup',{key:'p',code:'KeyP'}));true")
  await page.send('Input.dispatchMouseEvent', { type:'mouseReleased', x:start[0]+100, y:start[1]+60, button:'left', buttons:0, clickCount:1 })
  await until(() => page.evaluate('!!document.querySelector(".annotation-done")'), 'panned selection')
  const panRect = await page.evaluate('(()=>{const r=document.querySelector(".frozen-rect").getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()')
  assert.ok(panRect.every((value,i)=>Math.abs(value-[start[0]+20,start[1]+20,80,40][i])<.01), JSON.stringify(panRect))
  await key(page, 'F7'); await closed(page)
  check('框选中按自定义拖动键平移选区，松键后正常完成选择')

  page = await begin(); await select(page)
  assert.equal(await page.evaluate('document.querySelector(".annotation-done").title'), '完成并复制 (F6)')
  const position = () => page.evaluate('document.querySelector(".frozen-rect").getBoundingClientRect().x')
  const x = await position()
  await key(page, 'F3'); assert.ok(Math.abs(await position() - x - 1/page.info.scale) < .01)
  await key(page, 'ArrowRight'); assert.ok(Math.abs(await position() - x - 1/page.info.scale) < .01)
  const original = await pixels(page)
  await key(page, 'r', { code: 'KeyR' })
  assert.equal(await page.evaluate('document.querySelector("[aria-label=几何图形]").getAttribute("aria-pressed")'), 'true')
  await drag(page, '.annotation-surface', [35,35], [150,100])
  const drawn = await pixels(page); assert.notEqual(drawn, original)
  await key(page, 'z', { ctrlKey: true }); assert.equal(await pixels(page), drawn)
  await key(page, 'u'); assert.equal(await pixels(page), original)
  await key(page, 'y'); assert.equal(await pixels(page), drawn)
  await key(page, 'F7') // Leave the geometry tool, then select the restored shape.
  await drag(page, '.annotation-surface', [35,60], [35,60])
  await key(page, 'Delete'); assert.equal(await pixels(page), drawn)
  await key(page, 'x'); assert.equal(await pixels(page), original)
  await key(page, 'Enter'); await key(page, 'c', { ctrlKey: true })
  assert.ok((await discover()).some(t => t.id === page.target.id))
  await update({ ...overrides, 'capture.finish': [] })
  await until(() => page.evaluate('document.querySelector(".annotation-done").title==="完成并复制"'), 'disabled live binding')
  await key(page, 'F6'); assert.ok((await discover()).some(t => t.id === page.target.id))
  await update(overrides)
  await until(() => page.evaluate('document.querySelector(".annotation-done").title.includes("F6")'), 'restored live binding')
  await key(page, '^', { code:'Digit6', shiftKey:true })
  assert.equal(await page.evaluate('document.querySelector("[aria-label=铅笔]").getAttribute("aria-pressed")'), 'true')
  await drag(page, '.annotation-surface', [25,30], [180,65])
  assert.notEqual(await pixels(page), original)
  await key(page, ')', { code:'Digit0', shiftKey:true })
  assert.equal(await page.evaluate('document.querySelector("[aria-label=几何图形]").getAttribute("aria-pressed")'), 'true')
  await key(page, 'Z', { code:'KeyZ', ctrlKey:true, shiftKey:true })
  assert.ok(await page.evaluate('!!document.querySelector("[aria-label=清空全部标注]")'))
  await click(page, '.clear-confirm button:last-child')
  assert.equal(await pixels(page), original)
  await key(page, 'u'); await key(page, 'y'); assert.equal(await pixels(page), original)
  check('Shift+6 荧光笔、Shift+0 聚光灯、Ctrl+Shift+Z 确认清空且清除撤销记录')
  await key(page, 'F6'); await closed(page)
  const clip = await clipboard('checkClipboard'); assert.deepEqual([clip.imageWidth,clip.imageHeight], [320+2*page.info.borderWidth,200+2*page.info.borderWidth])
  check('截图的新完成键输出正确图片，旧键失效；移动选区、选工具、撤销、重做和删除使用自定义键')

  page = await begin(); await select(page)
  await key(page, 'b')
  await drag(page, '.annotation-surface', [35,35], [35,35])
  await until(() => page.evaluate('!!document.querySelector(".annotation-text")'), 'text entry')
  await page.send('Input.insertText', { text: 'buy' })
  assert.equal(await page.evaluate('document.querySelector(".annotation-text").value'), 'buy')
  await page.evaluate("document.querySelector('.annotation-text').dispatchEvent(new KeyboardEvent('keydown',{key:'F7',code:'F7',bubbles:true}));true")
  await until(() => page.evaluate('!document.querySelector(".annotation-text")'), 'finish text')
  await click(page, '[aria-label="贴图"]'); await closed(page)
  let pin = await pageFor('image')
  await until(() => pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'), 'pin ready')
  const pinWidth = await pin.evaluate('innerWidth')
  const dimensions = await pin.invoke('get_image_preview')
  await key(pin, '1', {code:'Numpad1'})
  await until(async () => (await pin.invoke('get_image_preview')).width === dimensions.height, 'mixed keypad rotates pin')
  await until(() => pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'), 'rotation ready')
  await key(pin, '2', {code:'Digit2'})
  await until(async () => (await pin.invoke('get_image_preview')).width === dimensions.width, 'rotate back')
  await until(() => pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'), 'rotation ready')
  await pin.evaluate("document.querySelector('.image-preview').dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true,cancelable:true}));true")
  assert.equal(await pin.evaluate('innerWidth'), pinWidth)
  await pin.evaluate("document.querySelector('.image-preview').dispatchEvent(new WheelEvent('wheel',{deltaY:-120,altKey:true,bubbles:true,cancelable:true}));true")
  await until(() => pin.evaluate(`innerWidth>${pinWidth}`), 'custom zoom')
  await key(pin, 'F9'); await until(() => pin.evaluate(`innerWidth===${pinWidth}`), 'custom zoom reset')
  await key(pin, ' ', { code: 'Space' }); assert.equal(await pin.evaluate('!!document.querySelector(".annotation-surface")'), false)
  await key(pin, 'F4'); await until(() => pin.evaluate('!!document.querySelector(".annotation-surface")'), 'custom pin edit')
  const toolbar = await pageFor('pin-toolbar')
  await until(() => toolbar.evaluate('!!document.querySelector(".annotation-toolbar")'), 'pin toolbar')
  assert.equal(await toolbar.evaluate('document.querySelector("[aria-label=撤销]").title'), '撤销 (U)')
  await update({ ...overrides, 'annotation.highlighter':['Ctrl+Alt'] })
  await pause(150)
  await toolbar.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Control',code:'ControlLeft',ctrlKey:true}));window.dispatchEvent(new KeyboardEvent('keydown',{key:'Alt',code:'AltLeft',ctrlKey:true,altKey:true}));window.dispatchEvent(new KeyboardEvent('keyup',{key:'Alt',code:'AltLeft',ctrlKey:true}));window.dispatchEvent(new KeyboardEvent('keyup',{key:'Control',code:'ControlLeft'}));true")
  await until(() => toolbar.evaluate('document.querySelector("[aria-label=铅笔]")?.getAttribute("aria-pressed")==="true"'), 'modifier tap forwarded to pin')
  await update(overrides)
  await key(toolbar, 'F7') // Leave highlighter before cancelling editing.
  await key(toolbar, 'F7'); await until(() => pin.evaluate('!document.querySelector(".annotation-surface")'), 'cancel edit via toolbar')
  await pin.evaluate("document.querySelector('.image-preview').dispatchEvent(new WheelEvent('wheel',{deltaY:120,shiftKey:true,bubbles:true,cancelable:true}));true")
  await until(() => pin.evaluate('Number(document.querySelector(".image-preview-content").style.opacity)<1'), 'custom opacity')
  await key(pin, '0'); assert.ok(await pin.evaluate('Number(document.querySelector(".image-preview-content").style.opacity)<1'))
  await key(pin, 'F9'); await until(() => pin.evaluate('Number(document.querySelector(".image-preview-content").style.opacity)===1'), 'custom reset')
  await update({ ...overrides, 'pin.close': ['F10'], 'pin.edit': ['F5'] })
  await until(() => pin.evaluate('document.querySelector(".image-preview-content").title.includes("F5")'), 'live bindings and hints')
  await key(pin, 'F7'); await key(pin, 'Escape'); assert.ok((await discover()).some(t => t.id === pin.target.id))
  await key(pin, 'F10')
  const closeDialog = await pageFor('pin-close')
  await until(() => closeDialog.evaluate('!!document.querySelector("button.confirm:not(:disabled)")'), 'pin close confirmation ready')
  await click(closeDialog, 'button.confirm'); await closed(pin)
  check('文本输入优先；贴图和独立工具栏识别新按键，透明度与重置有效，已打开窗口实时同步')

  fixture = powershell('screenshot-advanced-native.ps1', ['-Directory', fixtureDirectory]); fixture.stderr.on('data', b => log += b)
  fixtureInfo = await until(async () => { try { return JSON.parse(await readFile(join(fixtureDirectory, 'ready.json'), 'utf8')) } catch { return false } }, 'scroll fixture')
  await fixtureCommand('reset', {horizontal:false,document:true})
  page = await begin(); await select(page, fixtureInfo.viewport)
  await key(page, 'C', {code:'KeyC',shiftKey:true}); await closed(page)
  assert.match((await clipboard('checkClipboard')).text, /capture row/i)
  page = await begin(); await select(page, fixtureInfo.viewport); await click(page, '[aria-label="贴图"]'); await closed(page)
  const textPin = await pageFor('image')
  await until(() => textPin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'), 'OCR pin ready')
  await key(textPin, 'C', {code:'KeyC',shiftKey:true})
  await until(() => textPin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'), 'pin OCR copy complete')
  assert.match((await clipboard('checkClipboard')).text, /capture row/i)
  await key(textPin, 'F10')
  const textPinCloseDialog = await pageFor('pin-close')
  await until(() => textPinCloseDialog.evaluate('!!document.querySelector("button.confirm:not(:disabled)")'), 'OCR pin close confirmation ready')
  await click(textPinCloseDialog, 'button.confirm'); await closed(textPin); await closed(textPinCloseDialog)
  check('Shift+C 在截图和贴图中识别文字并写入剪贴板')
  page = await begin(); await select(page, fixtureInfo.viewport)
  await key(page, 'l'); assert.equal(await page.evaluate('!!document.querySelector(".scroll-panel")'), false)
  await key(page, 'g'); await until(() => page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'), 'custom start scroll')
  await focusScrollTarget()
  native(fixture, fixtureInfo.handle, 'SHIFT+C')
  await until(() => page.evaluate('document.querySelector(".scroll-status").textContent.includes("已复制")'), 'scroll OCR copied')
  assert.match((await clipboard('checkClipboard')).text, /capture row/i)
  native(fixture, fixtureInfo.handle, 'CTRL+L')
  await until(() => page.evaluate('document.querySelector(".scroll-panel").dataset.paused==="true"'), 'native custom pause')
  native(fixture, fixtureInfo.handle, 'L'); await pause(200)
  assert.equal(await page.evaluate('document.querySelector(".scroll-panel").dataset.paused'), 'true')
  await until(() => page.evaluate('!!document.querySelector("[aria-label=停止长截图确认]")'), 'stop confirmation')
  await click(page, '.scroll-restart button:last-child')
  native(fixture, fixtureInfo.handle, 'CTRL+L')
  await until(() => page.evaluate('document.querySelector(".scroll-panel").dataset.paused==="false"'), 'native custom resume')
  native(fixture, fixtureInfo.handle, 'SHIFT+A')
  await until(() => page.evaluate('document.querySelector(".scroll-panel").dataset.automatic==="true"'), 'native custom auto')
  native(fixture, fixtureInfo.handle, 'SHIFT+A')
  await until(() => page.evaluate('document.querySelector(".scroll-panel").dataset.automatic==="false"'), 'native custom auto stop')
  await update({...overrides,'scroll.pause':['Ctrl+Alt']})
  native(fixture, fixtureInfo.handle, 'CTRL+ALT')
  await until(() => page.evaluate('document.querySelector(".scroll-panel").dataset.paused==="true"'), 'native modifier pause')
  native(fixture, fixtureInfo.handle, 'CTRL+ALT')
  await until(() => page.evaluate('document.querySelector(".scroll-panel").dataset.paused==="false"'), 'native modifier resume')
  await update(overrides)
  native(fixture, fixtureInfo.handle, 'ESC'); assert.ok((await discover()).some(t => t.id === page.target.id))
  native(fixture, fixtureInfo.handle, 'CTRL+F9')
  const dialog = await until(() => windows().find(w => w.Title === '保存截图' && w.Visible), 'save dialog')
  const dialogFocus = spawnSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts/window-input-native.ps1'), '-ProcessId', String(host.pid), '-WindowHandle', String(dialog.Handle), '-Action', 'activate-click', '-X', '20', '-Y', '20'], {windowsHide:true,encoding:'utf8'})
  assert.equal(dialogFocus.status, 0, dialogFocus.stderr)
  native(host, dialog.Handle, 'ESC')
  await until(() => page.evaluate('!document.querySelector(".scroll-finish").disabled'), 'save dialog cancellation')
  await focusScrollTarget()
  native(fixture, fixtureInfo.handle, 'F8'); await closed(page)
  const editor = await pageFor('screenshot-editor')
  await until(() => editor.evaluate('!!document.querySelector(".annotation-surface")'), 'scroll editor')
  await key(editor, 'h'); assert.equal(await editor.evaluate('document.querySelector(".shot-workspace").dataset.pan'), 'true')
  await key(editor, ' ', { code: 'Space' }); assert.equal(await editor.evaluate('document.querySelector(".shot-workspace").dataset.pan'), 'true')
  await key(editor, 'F7'); await closed(editor)
  page = await begin(); await select(page, fixtureInfo.viewport); await key(page, 'g')
  await until(() => page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'), 'second scroll')
  await key(page, 'l')
  await until(() => page.evaluate('!!document.querySelector("[aria-label=停止长截图确认]")'), 'stop confirmation')
  await click(page, '.scroll-restart button:first-child')
  await until(() => page.evaluate('!document.querySelector(".scroll-panel") && !!document.querySelector(".annotation-surface") && !document.querySelector(".annotation-done").disabled'), 'stopped and adjustable')
  assert.equal(await page.evaluate('document.querySelectorAll(".frozen-handle").length'), 8)
  await key(page, 'g')
  await until(() => page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'), 'restart after stop')
  await focusScrollTarget()
  native(fixture, fixtureInfo.handle, 'F7'); await closed(page)
  check('长截图在目标应用焦点下响应自定义组合键、编辑和取消，旧键失效，保存对话框仍能正常使用 Esc')
  await navigate()
  const shot = await main.send('Page.captureScreenshot', { format: 'png' }); await writeFile(join(root, 'builtin-settings.png'), Buffer.from(shot.data, 'base64'))
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error)
} finally {
  if (host?.exitCode === null) await stop().catch(() => host.kill())
  if (fixture?.exitCode === null) { await writeFile(join(fixtureDirectory, 'stop'), ''); await until(() => fixture.exitCode !== null, 'fixture exit', 5000).catch(() => fixture.kill()) }
  if (receiver?.exitCode === null) await clipboard('close').catch(() => receiver.kill())
  pages.forEach(page => page.socket.close())
  await writeReviewReport(root, report); await writeFile(join(root, 'app.log'), log)
  console.log('Report: ' + join(root, 'report.json'))
}
