import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until } from './lib/webview-test.mjs'

const build = await loadVerifiedBuild()
const root = resolve(`artifacts/capture-entry/run-${Date.now()}`), data = join(root, 'data')
await mkdir(data, { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: 'Ctrl+Alt+Shift+F10', pinShortcut: 'Ctrl+Alt+Shift+F11', clipboardShortcut: '', closeAllPinsShortcut: '', theme: 'light' }))
const report = { build, checks: [], observations: [] }, pages = []
let host, main, settings, log = ''
const discover = () => targets([data])
function ps(file, args) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts', file), ...args], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout
}
const windows = () => [JSON.parse(ps('window-test-native.ps1', ['-ProcessId', String(host.pid), '-Action', 'list']))].flat()
const overlays = () => windows().filter(w => w.Title === 'bShot 屏幕选择')
const check = name => { report.checks.push(name); console.log('PASS ' + name) }
function hotkey(number = 10) {
  const owner = windows().find(w => w.Title === 'bShot · 截图与贴图')
  assert.ok(owner)
  ps('global-shortcut-test.ps1', ['-ProcessId', String(host.pid), '-WindowHandle', String(owner.Handle), '-FunctionKey', String(number)])
}
async function pageFor(kind) {
  const target = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === kind), kind)
  const page = await connect(target); page.target = target; pages.push(page); return page
}
async function gate(command = 'read_frozen_screen', fail = false) {
  const page = await pageFor('capture-standby')
  await page.evaluate(`(() => {
    const original = window.fetch.bind(window)
    window.fetch = async (url, options) => {
      if (String(url) === 'http://ipc.localhost/' + ${JSON.stringify(command)}) {
        window.entryBlocked = true
        await new Promise(resolve => { window.entryRelease = resolve })
        if (${fail}) return new Response(JSON.stringify('capture-entry injected pixel failure'), {headers:{'Content-Type':'application/json','Tauri-Response':'error'}})
      }
      return original(url, options)
    }
    return true
  })()`)
  return page
}
async function started(page, number = 10) {
  hotkey(number)
  await until(() => page.evaluate('window.entryBlocked === true'), 'delayed capture load')
  const observation = { stage: 'loading', windows: overlays(), state: await page.evaluate('({ready:document.querySelector(".frozen-overlay")?.dataset.ready,background:getComputedStyle(document.documentElement).backgroundColor})') }
  report.observations.push(observation)
  assert.ok(observation.windows.length)
  assert.ok(observation.windows.every(w => !w.Visible), 'No capture window may be visible before its pixels are ready')
  assert.equal(observation.state.background, 'rgba(0, 0, 0, 0)')
}
async function shown(page) {
  await until(() => page.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready === "true" && performance.getEntriesByName("screenshot:shown").length === 1'), 'capture painted and shown')
  const visible = overlays().filter(w => w.Visible)
  assert.equal(visible.length, 1)
  assert.ok(visible[0].Foreground, 'capture receives keyboard focus')
  const state = await page.evaluate('(() => {const c=document.querySelector(".frozen-background");return {width:c.width,height:c.height,display:getComputedStyle(c).display,alpha:c.getContext("2d").getImageData(0,0,1,1).data[3],marks:performance.getEntriesByType("mark").map(m=>({name:m.name,time:m.startTime}))}})()')
  assert.ok(state.width > 0 && state.height > 0)
  assert.notEqual(state.display, 'none')
  assert.equal(state.alpha, 255)
  report.observations.push({ stage: 'shown', state })
}
async function cancel(page) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!(await discover()).some(t => t.id === page.target.id)) break
    await page.evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));true').catch(() => {})
  }
  await until(async () => !(await discover()).some(t => t.id === page.target.id), 'capture closes')
  await main.invoke('app_action', { action: 'hide-main' })
}
async function save(changes) {
  settings = { ...settings, ...changes }
  await main.invoke('save_settings', { settings })
}
try {
  host = spawn(build.executable, ['--background'], { windowsHide: true, env: reviewEnvironment(data, join(data, 'webview'), { BSHOT_SCREENSHOT_TIMINGS: '1' }), stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', b => log += b); host.stderr.on('data', b => log += b)
  const target = await until(async () => (await discover()).find(t => t.url === 'http://tauri.localhost/'), 'main')
  main = await connect(target); pages.push(main)
  await until(() => main.evaluate('!!document.querySelector(".home")'), 'main ready')
  const info = await main.invoke('get_app_info'); settings = info.settings
  assert.deepEqual(info.shortcutErrors, [])

  for (const [theme, command, number] of [['light', 'read_frozen_screen', 10], ['dark', 'get_frozen_screen_info', 10], ['light', 'read_frozen_screen', 11]]) {
    await save({ theme })
    const page = await gate(command)
    await started(page, number)
    const id = await page.evaluate('new URLSearchParams(location.search).get("request")')
    await assert.rejects(main.invoke('show_frozen_screen', { id }), 'main cannot reveal capture windows')
    await assert.rejects(page.invoke('show_frozen_screen', { id: 'expired' }))
    await page.evaluate('window.entryRelease();true')
    await shown(page)
    if (number === 10) {
      await page.evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"a",ctrlKey:true}));true')
      await until(() => page.evaluate('!!document.querySelector(".annotation-done")&&!document.querySelector(".annotation-done").disabled'), 'selection editor usable')
    }
    const shot = await page.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(root, `${theme}-${number}.png`), Buffer.from(shot.data, 'base64'))
    await cancel(page)
    check(`${theme}: real shortcut F${number}, delayed ${command}, hidden until ready, selection and cancel`)
  }

  let page = await gate('read_frozen_screen', true)
  await started(page)
  await page.evaluate('window.entryRelease();true')
  await until(() => page.evaluate('document.querySelector(".frozen-hint.error")?.textContent.includes("injected pixel failure")'), 'visible loading error')
  assert.equal(overlays().filter(w => w.Visible).length, 1)
  await cancel(page)
  check('pixel transfer failure shows a cancellable error')

  page = await gate()
  await started(page)
  await save({ screenshot: { ...settings.screenshot, enabled: false } })
  await until(async () => !(await discover()).some(t => t.id === page.target.id), 'cancel hidden load')
  assert.ok(overlays().every(w => !w.Visible))
  await save({ screenshot: { ...settings.screenshot, enabled: true } })
  check('disabling capture cancels an in-flight hidden load')

  // Remove only the isolated spare to exercise actual cold window creation.
  const standby = await pageFor('capture-standby')
  for (const window of overlays()) ps('close-test-window.ps1', ['-ProcessId', String(host.pid), '-WindowHandle', String(window.Handle)])
  await until(async () => !(await discover()).some(t => t.id === standby.target.id), 'spare destroyed')
  hotkey()
  page = await pageFor('frozen-screen')
  await shown(page); await cancel(page)
  check('cold capture without a spare shows the desktop and receives focus')

  page = await gate()
  await started(page)
  await until(async () => !(await discover()).some(t => t.id === page.target.id), 'stalled load times out', 20000)
  assert.ok(overlays().every(w => !w.Visible))
  await main.invoke('app_action', { action: 'hide-main' })
  hotkey(); page = await pageFor('frozen-screen'); await shown(page); await cancel(page)
  check('stalled initialization times out and the next real shortcut works')
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error)
} finally {
  if (host?.exitCode === null) {
    await main?.evaluate('window.__TAURI_INTERNALS__.invoke("app_action",{action:"exit"}).catch(()=>{});true').catch(() => {})
    await until(() => host.exitCode !== null, 'host exit', 5000).catch(() => host.kill())
  }
  for (const page of pages) page.socket.close()
  await writeReviewReport(root, report)
  await writeFile(join(root, 'app.log'), log)
  console.log('Report: ' + join(root, 'report.json'))
}
