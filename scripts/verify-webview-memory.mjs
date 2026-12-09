import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until, pause } from './lib/webview-test.mjs'

const build = await loadVerifiedBuild()
assert.equal(build.identifier, 'dev.baofm.bshot.review')
assert.equal(build.review, true, 'Build with pnpm desktop:build --review for native readback')
const root = resolve(process.argv[2] ?? `artifacts/webview-memory/run-${Date.now()}`)
const data = join(root, 'data')
await mkdir(root, { recursive: true })
await mkdir(data) // Refuse to reuse profiles or stale native observations.
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: '', pinShortcut: '', clipboardShortcut: '' }))
const report = { build, checks: [], samples: [], scope: 'Isolated functional review with CDP enabled; process-tree working sets and private commit are diagnostic samples, not a release benchmark or a long-duration leak test.' }
let host, main, log = ''
const pages = []
const discover = () => targets([data])
const check = name => { report.checks.push(name); console.log(`PASS ${name}`) }
function ps(script, args) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts', script), ...args], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout
}
const native = action => ps('window-test-native.ps1', ['-ProcessId', String(host.pid), '-Action', action])
async function observation() {
  try { return JSON.parse(await readFile(join(data, 'main-webview-memory.json'), 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
async function expect(visible, level) {
  return until(async () => {
    const value = await observation()
    return value?.visible === visible && value.level === level && value
  }, `native WebView visible=${visible}, memory=${level}`, 16000)
}
async function sample(stage) {
  const processes = JSON.parse(ps('process-memory.ps1', ['-RootProcessId', String(host.pid)]))
  assert.ok(processes.some(p => p.role === 'host'))
  const sum = key => processes.reduce((total, p) => total + p[key], 0)
  report.samples.push({ stage, processes, workingSet: sum('workingSet'), privateWorkingSet: sum('privateWorkingSet'), privateBytes: sum('privateBytes') })
}
async function show() {
  await main.invoke('app_action', { action: 'show-main' })
  await expect(true, 0)
  await until(() => main.evaluate('document.visibilityState === "visible"'), 'visible document')
}
try {
  host = spawn(build.executable, ['--background'], { windowsHide: true, env: reviewEnvironment(data, join(data, 'webview')), stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', b => log += b); host.stderr.on('data', b => log += b)
  const target = await until(async () => {
    if (host.exitCode !== null) throw Error(`Host exited: ${host.exitCode}`)
    return (await discover()).find(t => t.url === 'http://tauri.localhost/')
  }, 'main page')
  main = await connect(target); pages.push(main)
  await until(() => main.evaluate('!!document.querySelector(".home")'), 'home ready')
  await expect(false, 0)
  await expect(false, 1)
  check('后台启动保持页面不可见，延迟进入 Low')
  await sample('background-low')
  await show()
  await main.evaluate('window.memoryDraft="保留中的状态";window.memoryFrames=0;window.memoryTicks=0;window.memoryTimer=setInterval(()=>window.memoryTicks++,250);window.memoryAnimation=()=>{window.memoryFrames++;window.memoryRaf=requestAnimationFrame(window.memoryAnimation)};window.memoryRaf=requestAnimationFrame(window.memoryAnimation);true')
  await until(() => main.evaluate('window.memoryFrames>5'), 'visible animation')
  await sample('visible-normal')
  native('minimize-main')
  await expect(false, 0)
  await until(() => main.evaluate('document.visibilityState === "hidden"'), 'minimized document')
  await pause(1500)
  const frames = await main.evaluate('window.memoryFrames'), ticks = await main.evaluate('window.memoryTicks')
  await expect(false, 1)
  assert.equal(await main.evaluate('window.memoryFrames'), frames, 'hidden animation must stop')
  assert.ok(await main.evaluate(`window.memoryTicks > ${ticks}`), 'background timers keep running')
  await sample('minimized-low')
  native('restore-main')
  await expect(true, 0)
  await until(() => main.evaluate(`window.memoryFrames > ${frames}`), 'animation resumes')
  assert.equal(await main.evaluate('window.memoryDraft'), '保留中的状态')
  await sample('restored-normal')
  check('原生最小化/还原同步可见性和内存目标，动画恢复、脚本和页面状态保留')

  native('hide-main')
  await expect(false, 0)
  await pause(2500)
  assert.equal((await observation()).level, 0, 'brief hiding must not reclaim early')
  await expect(false, 1)
  assert.ok((await main.invoke('get_app_info')).settings, 'hidden page IPC remains usable')
  await sample('tray-low')
  await show()
  check('原生关闭到托盘延迟回收，重新打开恢复 Normal，隐藏时 IPC 可用')

  for (let i = 0; i < 5; i++) {
    await main.invoke('app_action', { action: 'hide-main' }); await expect(false, 0)
    await pause(100); await show()
  }
  await pause(11000)
  assert.deepEqual([(await observation()).visible, (await observation()).level], [true, 0])
  check('快速隐藏/显示后，过期回收请求不会改变已显示窗口')

  await main.invoke('app_action', { action: 'hide-main' }); await expect(false, 0)
  await pause(6000); await show()
  await main.invoke('app_action', { action: 'hide-main' }); await expect(false, 0)
  await pause(5000)
  assert.equal((await observation()).level, 0, 'old hide deadline must not reclaim the new hidden interval')
  await expect(false, 1)
  check('再次隐藏使用新的计时，第一次隐藏的旧请求失效')

  await main.evaluate('window.memoryCapture=null;window.__TAURI_INTERNALS__.invoke("app_action",{action:"screenshot"}).then(value=>window.memoryCapture={value},error=>window.memoryCapture={error:String(error?.message ?? error)});true')
  const captureTarget = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === 'frozen-screen'), 'capture from low-memory main')
  const capture = await connect(captureTarget); pages.push(capture)
  await until(() => capture.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready === "true"'), 'capture ready')
  await capture.evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));true')
  const outcome = await until(() => main.evaluate('window.memoryCapture'), 'hidden capture command finishes')
  assert.ok(!outcome.error, outcome.error)
  assert.equal(outcome.value.kind, 'cancelled')
  await expect(false, 1)
  await show()
  await main.evaluate('clearInterval(window.memoryTimer);cancelAnimationFrame(window.memoryRaf);true')
  const shot = await main.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(root, 'restored-main.png'), Buffer.from(shot.data, 'base64'))
  check('Low 状态仍可发起截图并完成取消，重新显示后正常绘制')
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error)
} finally {
  if (host?.exitCode === null && main) {
    await main.evaluate('window.__TAURI_INTERNALS__.invoke("app_action",{action:"exit"}).catch(()=>{});true').catch(() => {})
    await until(() => host.exitCode !== null, 'isolated host exit', 5000).catch(() => host.kill())
  } else if (host?.exitCode === null) host.kill()
  for (const page of pages) page.socket.close()
  await writeReviewReport(root, report)
  await writeFile(join(root, 'app.log'), log)
  console.log(`报告：${join(root, 'report.json')}`)
}
