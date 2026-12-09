import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until } from './lib/webview-test.mjs'

const build = await loadVerifiedBuild()
const root = resolve(`artifacts/window-snapping/run-${Date.now()}`), data = join(root, 'data'), fixtureDirectory = join(root, 'fixture')
await mkdir(data, { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: 'Ctrl+Alt+Shift+F10', pinShortcut: 'Ctrl+Alt+Shift+F11', clipboardShortcut: '', screenshot: { windowSnapping: true } }))
const report = { build, checks: [], observations: [] }, pages = []
let host, fixture, explorer, main, log = '', serial = 0
const discover = () => targets([data])
const check = name => { report.checks.push(name); console.log('PASS ' + name) }
async function fixtureCommand(op, args = {}) {
  const id = ++serial
  await writeFile(join(fixtureDirectory, 'command.json'), JSON.stringify({ id, op, ...args }))
  return until(async () => {
    try { const response = JSON.parse(await readFile(join(fixtureDirectory, 'response.json'), 'utf8')); return response.id === id && response }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return false; throw error }
  }, op)
}
const center = ([x, y, w, h]) => [Math.round(x + w / 2), Math.round(y + h / 2)]
const near = (actual, expected) => actual?.every((value, i) => Math.abs(value - expected[i]) <= 3)
const selection = page => page.evaluate(`(() => {
  const r = document.querySelector('.frozen-rect')?.getBoundingClientRect()
  return r && [r.x, r.y, r.width, r.height].map(n => Math.round(n * devicePixelRatio))
})()`)
const relative = (page, [x, y, w, h]) => [x - page.info.origin[0], y - page.info.origin[1], w, h]
async function begin(point, controlDelay = 0, positionCursor = true) {
  const standby = await connect(await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === 'capture-standby'), 'standby'))
  pages.push(standby)
  await standby.evaluate(`(() => {
    const fetch = window.fetch.bind(window)
    window.snapTrace = []
    window.fetch = async (url, options) => {
      const command = String(url).split('/').at(-1)
      const started = performance.now()
      if (command === 'detect_screenshot_control') {
        window.detectionStarted ??= started
        if (${controlDelay}) await new Promise(resolve => setTimeout(resolve, ${controlDelay}))
      }
      if (command === 'show_frozen_screen') {
        window.firstShownAt = started
        const r = document.querySelector('.frozen-rect')?.getBoundingClientRect()
        window.firstSelection = r && [r.x, r.y, r.width, r.height].map(n => Math.round(n * devicePixelRatio))
      }
      const result = await fetch(url, options)
      if (['get_frozen_screen_info', 'read_frozen_screen', 'detect_screenshot_control', 'show_frozen_screen'].includes(command))
        window.snapTrace.push({command, started, duration:performance.now()-started})
      return result
    }
    return true
  })()`)
  if (positionCursor) await fixtureCommand('cursor', { x: point[0], y: point[1] })
  await main.evaluate(`window.captureResult = null; window.__TAURI_INTERNALS__.invoke('app_action', {action:'screenshot'}).then(value => window.captureResult = {value}, error => window.captureResult = {error}); true`)
  const target = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === 'frozen-screen'), 'screenshot')
  const page = await connect(target); pages.push(page); page.target = target
  await until(() => page.evaluate(`document.querySelector('.frozen-overlay')?.dataset.ready === 'true' && performance.getEntriesByName('screenshot:shown').length === 1`), 'capture shown')
  page.id = new URL(target.url).searchParams.get('request')
  page.info = await page.invoke('get_frozen_screen_info', { id: page.id })
  report.observations.push({ point, info: page.info })
  assert.deepEqual(page.info.cursor, point, 'native cursor remains stationary at entry')
  assert.equal(page.info.windowSnapping, true)
  return page
}
async function assertFirstSelection(page, expected) {
  assert.ok(near(await page.evaluate('window.firstSelection'), relative(page, expected)), 'first visible selection is the control, without an outer-window flash')
}
async function assertSelection(page, expected) {
  let actual
  try { await until(async () => { actual = await selection(page); return near(actual, relative(page, expected)) }, 'snap to ' + JSON.stringify(expected), 5000) }
  finally { report.observations.push({ expected, actual, entry: await page.evaluate('({first:window.firstSelection,trace:window.snapTrace})') }) }
}
async function cancel(page) {
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'})); true`)
  await until(async () => !(await discover()).some(t => t.id === page.target.id), 'capture closed')
  const result = await until(() => main.evaluate('window.captureResult'), 'capture completed')
  assert.ok(!result.error, result.error)
}
try {
  host = spawn(build.executable, ['--background'], { windowsHide: true, env: reviewEnvironment(data, join(data, 'webview')), stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', b => log += b); host.stderr.on('data', b => log += b)
  main = await connect(await until(async () => (await discover()).find(t => t.url === 'http://tauri.localhost/'), 'main')); pages.push(main)
  await until(() => main.evaluate(`!!document.querySelector('.home')`), 'main ready')
  fixture = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/screenshot-advanced-native.ps1'), '-Directory', fixtureDirectory], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  fixture.stderr.on('data', b => log += b)
  const info = await until(async () => { try { return JSON.parse(await readFile(join(fixtureDirectory, 'ready.json'), 'utf8')) } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return false; throw error } }, 'fixture ready')
  await fixtureCommand('activate')
  const overlay = (await fixtureCommand('overlay', { enabled: true, passThrough: true })).overlay
  let page = await begin(center(info.button))
  await assertSelection(page, info.button)
  await assertFirstSelection(page, info.button)
  const candidates = await page.invoke('detect_screenshot_control', { id: page.id, point: center(info.button) })
  assert.ok(candidates.some(r => near(r, info.button)), JSON.stringify(candidates))
  assert.ok(!page.info.targets.some(r => near(r, overlay)), 'fullscreen click-through overlay is excluded from targets')
  check('全屏透明穿透窗口存在时，静止鼠标进入截图直接吸附按钮')
  const [x, y] = center(info.text)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (x - page.info.origin[0]) / page.info.scale, y: (y - page.info.origin[1]) / page.info.scale })
  await assertSelection(page, info.text)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: (x - page.info.origin[0]) / page.info.scale, y: (y - page.info.origin[1]) / page.info.scale, deltaX: 0, deltaY: -120 })
  assert.ok((await selection(page))[2] > info.text[2], 'wheel selects an ancestor')
  await cancel(page)
  check('移动鼠标后吸附文本框，滚轮可扩大到父控件')
  page = await begin(center(info.text)); await assertSelection(page, info.text); await assertFirstSelection(page, info.text); await cancel(page)
  check('再次截图时，静止鼠标直接吸附另一个控件')
  await fixtureCommand('overlay', { enabled: true, passThrough: false })
  page = await begin(center(info.button))
  assert.ok(near(page.info.targets[0], overlay), 'interactive layered topmost window stays first in z-order')
  await assertSelection(page, overlay); await cancel(page)
  check('普通可交互的半透明置顶窗口仍可选中，保持遮挡顺序')
  await fixtureCommand('overlay', { enabled: false })
  page = await begin(center(info.button)); await assertSelection(page, info.button); await cancel(page)
  check('关闭覆盖窗口后，按钮检测继续正常')
  page = await begin(center(info.button), 600)
  const waited = await page.evaluate('window.firstShownAt - window.detectionStarted')
  assert.ok(waited >= 100 && waited < 450, 'slow provider must not hold entry: ' + waited)
  assert.ok((await page.evaluate('window.firstSelection'))[2] > info.button[2], 'slow provider uses a window fallback')
  await assertSelection(page, info.button); await cancel(page)
  check('慢检测最多短暂等待，先显示可用窗口选区，迟到结果仍可细化')

  // Close only our WinForms fixture before opening a real Explorer window.
  await writeFile(join(fixtureDirectory, 'stop'), '')
  await until(() => fixture.exitCode !== null, 'fixture exit')
  const explorerDirectory = join(root, 'explorer')
  explorer = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/window-snapping-explorer.ps1'), '-Directory', explorerDirectory], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  explorer.stderr.on('data', b => log += b)
  const folder = await until(async () => {
    if (explorer.exitCode !== null) throw Error('Explorer fixture failed: ' + log)
    try { return JSON.parse(await readFile(join(explorerDirectory, 'ready.json'), 'utf8')) }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return false; throw error }
  }, 'Explorer item ready')
  // The Explorer helper positions the native cursor; no fixture commands are needed.
  for (let iteration = 0; iteration < 3; iteration++) {
    page = await begin(folder.point, 0, false)
    await assertSelection(page, folder.item)
    await assertFirstSelection(page, folder.item)
    await cancel(page)
  }
  check('真实资源管理器连续三次进入截图，第一帧直接显示文件项选区')
  report.passed = true
} catch (error) { report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error) }
finally {
  if (host?.exitCode === null) {
    await main?.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action', {action:'exit'}).catch(() => {}); true`).catch(() => {})
    await until(() => host.exitCode !== null, 'exit', 5000).catch(() => host.kill())
  }
  for (const page of pages) page.socket.close()
  if (fixture?.exitCode === null) { await writeFile(join(fixtureDirectory, 'stop'), ''); await until(() => fixture.exitCode !== null, 'fixture exit', 5000).catch(() => fixture.kill()) }
  if (explorer?.exitCode === null) { await writeFile(join(root, 'explorer', 'stop'), ''); await until(() => explorer.exitCode !== null, 'Explorer fixture exit', 5000).catch(() => explorer.kill()) }
  await writeReviewReport(root, report)
  await writeFile(join(root, 'app.log'), log)
  console.log('Report: ' + join(root, 'report.json'))
}
