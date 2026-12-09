import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until } from './lib/webview-test.mjs'

const build = await loadVerifiedBuild()
assert.match(build.identifier, /^dev\.baofm\.bshot\.review$/)
const root = resolve(`artifacts/lifecycle/run-${Date.now()}`), data = join(root, 'data'), clip = join(root, 'clipboard')
await mkdir(data, { recursive: true }); await mkdir(clip)
const initial = { captureShortcut: 'Ctrl+Alt+Shift+F10', pinShortcut: 'Ctrl+Alt+Shift+F11', clipboardShortcut: 'Ctrl+Alt+Shift+F12' }
await writeFile(join(data, 'settings.json'), JSON.stringify(initial))
const env = reviewEnvironment(data, join(data, 'webview'))
const report = { build, checks: [] }, pages = [], children = []
let host, main, receiver, blocker, serial = 0, log = ''
const dirs = [data]
const discover = () => targets(dirs)
const check = message => { report.checks.push(message); console.log('PASS ' + message) }
const ps = (file, args) => {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts', file), ...args], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout
}
const windows = () => [JSON.parse(ps('window-test-native.ps1', ['-ProcessId', String(host.pid), '-Action', 'list']))].flat()
const mainWindow = () => windows().find(window => window.Title === 'bShot · 截图与贴图')
const input = (window, action, args = []) => ps('window-input-native.ps1', ['-ProcessId', String(host.pid), '-WindowHandle', String(window.Handle), '-Action', action, ...args])
const hotkey = number => ps('global-shortcut-test.ps1', ['-ProcessId',String(host.pid),'-WindowHandle',String(mainWindow().Handle),'-FunctionKey',String(number)])
async function pageFor(kind) {
  const target = await until(async () => (await discover()).find(item => new URL(item.url).searchParams.get('window') === kind), kind)
  const page = await connect(target); page.target = target; pages.push(page); return page
}
async function clipboard(op) {
  const id = String(++serial)
  await writeFile(join(clip, `command-${id}.json`), JSON.stringify({ id, op }))
  return until(async () => { try { const result = JSON.parse(await readFile(join(clip, `response-${id}.json`), 'utf8')); if (result.error) throw Error(result.error); return result.value } catch (e) { if (e.code === 'ENOENT') return false; throw e } }, op)
}
async function start() {
  host = spawn(build.executable, [], { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(host)
  host.stdout.on('data', value => log += value); host.stderr.on('data', value => log += value)
  const target = await until(async () => {
    if (host.exitCode !== null) throw Error(`Application exited during startup: ${host.exitCode}`)
    return (await discover()).find(item => item.url.startsWith('http://tauri.localhost/') && !new URL(item.url).searchParams.has('window'))
  }, 'main')
  main = await connect(target); pages.push(main)
  await until(() => main.evaluate('!!document.querySelector(".home")'), 'home mounted')
}
async function exitApp() {
  await main.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true")
  await until(() => host.exitCode !== null, 'app exit')
  assert.equal(host.exitCode, 0)
}
try {
  receiver = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/desktop-test-receiver.ps1'), '-Directory', clip], { windowsHide: true, stdio: 'ignore' })
  await until(async () => { try { return await readFile(join(clip, 'ready.json')) } catch { return false } }, 'clipboard backup')
  await start()
  const settings = (await main.invoke('get_app_info')).settings
  assert.deepEqual((await main.invoke('get_app_info')).shortcutErrors, [])
  blocker = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/reserve-test-shortcut.ps1')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let ready = ''; blocker.stdout.on('data', value => ready += value)
  await until(() => ready.includes('READY'), 'reserved conflicting shortcut')
  await assert.rejects(main.invoke('save_settings', { settings: { ...settings, captureShortcut: 'Ctrl+Alt+Shift+F9' } }))
  assert.deepEqual((await main.invoke('get_app_info')).settings, settings)
  blocker.stdin.end('\n')
  await until(() => blocker.exitCode !== null, 'release conflicting shortcut')
  check('系统快捷键冲突会拒绝保存，并恢复原设置与原快捷键')

  hotkey(10)
  let capture = await pageFor('frozen-screen')
  await until(() => capture.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'), 'native hotkey capture')
  assert.equal(mainWindow().Visible, false)
  await capture.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true")
  await until(() => mainWindow().Visible, 'restore main after cancellation')
  check('真实全局快捷键唤起截图、隐藏主窗口；Esc 取消恢复主窗口')

  const owner = mainWindow()
  ps('close-test-window.ps1', ['-ProcessId', String(host.pid), '-WindowHandle', String(owner.Handle)])
  await until(() => !mainWindow().Visible, 'close to tray')
  assert.equal(host.exitCode, null)
  const second = spawn(build.executable, [], { windowsHide: true, env, stdio: 'ignore' }); children.push(second)
  await until(() => second.exitCode !== null && mainWindow().Visible, 'single instance activation')
  assert.equal(second.exitCode, 0)
  check('原生关闭主窗口后继续驻留；再次启动激活已有实例')

  hotkey(11)
  capture = await pageFor('frozen-screen')
  await until(() => capture.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'), 'pin hotkey capture')
  for (const [type,x,y] of [['mousePressed',100,100],['mouseMoved',400,260],['mouseReleased',400,260]]) {
    await capture.send('Input.dispatchMouseEvent', { type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1 })
  }
  let pin = await pageFor('image')
  await until(() => pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'), 'pin ready')
  await until(async () => !(await discover()).some(item => new URL(item.url).searchParams.get('window') === 'frozen-screen'), 'pin selection closes on mouse release')
  const size = await pin.invoke('get_image_preview')
  await pin.invoke('preview_image_action', { action:'copy' }); await clipboard('checkClipboard')
  await pin.evaluate("window.__TAURI_INTERNALS__.invoke('preview_image_action',{action:'close'}).catch(()=>{});true")
  await until(async () => !(await discover()).some(item => item.id === pin.target.id), 'pin closed')
  await main.invoke('app_action', { action:'show-main' })
  hotkey(12)
  pin = await pageFor('image')
  assert.deepEqual(await pin.invoke('get_image_preview'), size)
  check('截图贴图与剪贴板贴图两组真实快捷键可用；图片尺寸保持一致')

  const saved = { ...settings, screenshot:{...settings.screenshot, historyLimit:73} }
  await main.invoke('save_settings', { settings:saved })
  await exitApp()
  await until(async () => (await discover()).length===0, 'all windows closed on exit')
  await start()
  const reloaded = await main.invoke('get_app_info')
  assert.deepEqual(reloaded.settings, saved)
  assert.deepEqual(reloaded.shortcutErrors, [])
  await main.invoke('app_action', { action:'history' })
  const history = await pageFor('screenshot-history')
  assert.ok((await history.invoke('screenshot_history')).length > 0)
  await exitApp()
  check('退出会关闭贴图与后台窗口；重启恢复设置和历史，快捷键重新注册成功')
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; console.error(error); process.exitCode = 1
  report.liveTargets = await discover()
  report.processes = children.map(child => ({pid:child.pid,exitCode:child.exitCode}))
  if (host?.exitCode === null) report.windows = windows()
} finally {
  for (const page of pages) page.socket.close()
  for (const child of children) if (child.exitCode === null) child.kill()
  if (blocker?.exitCode === null) blocker.stdin.end('\n')
  if (receiver?.exitCode === null) await clipboard('close')
  await writeReviewReport(root, report)
  await writeFile(join(root,'app.log'), log)
  console.log('报告：'+join(root,'report.json'))
}
