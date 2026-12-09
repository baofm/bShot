import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
// Windows desktop acceptance: real model download, UI, persistence and OCR.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { connect, targets, until } from './lib/webview-test.mjs'

if (process.platform !== 'win32') throw Error('此脚本用于 Windows 原生验收')
const build = await loadVerifiedBuild()
const root = resolve(`artifacts/paddle-models/desktop-${Date.now()}`)
const data = join(root, 'data 中文'), records = join(data, 'screenshots')
await mkdir(records, { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: '', pinShortcut: '', clipboardShortcut: '', closeAllPinsShortcut: '', theme: 'light' }))
const fixture = join(root, 'korean.png'), fixtureScript = join(root, 'fixture.ps1')
await writeFile(fixtureScript, '\ufeff' + `param([string]$OutputPath)
Add-Type -AssemblyName System.Drawing
$bitmap = New-Object System.Drawing.Bitmap(1200,540)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.Clear([System.Drawing.Color]::White)
$font = New-Object System.Drawing.Font('Malgun Gothic',34)
$graphics.DrawString("한국어 문자 인식",$font,[System.Drawing.Brushes]::Black,20,20)
$graphics.DrawString("영수증 금액 123",$font,[System.Drawing.Brushes]::Black,20,120)
$chinese = New-Object System.Drawing.Font('Microsoft YaHei',34)
$graphics.DrawString("中文文字识别",$chinese,[System.Drawing.Brushes]::Black,20,220)
$graphics.DrawString("Hello world",$chinese,[System.Drawing.Brushes]::Black,20,320)
$graphics.DrawString("中文测试 한국어 테스트",$font,[System.Drawing.Brushes]::Black,20,420)
$bitmap.Save($OutputPath,[System.Drawing.Imaging.ImageFormat]::Png)
$chinese.Dispose(); $font.Dispose(); $graphics.Dispose(); $bitmap.Dispose()
`)
const made = spawnSync('powershell.exe', ['-NoProfile', '-File', fixtureScript, '-OutputPath', fixture], { windowsHide: true, encoding: 'utf8' })
assert.equal(made.status, 0, made.stderr)
const png = await readFile(fixture), id = 'a'.repeat(32)
const metadata = Buffer.from(JSON.stringify({ id, width: 1200, height: 540, updatedAt: Date.now(), document: { version: 1, revision: 0, objects: [] }, originalBytes: png.length, renderedBytes: png.length, thumbnailBytes: png.length }))
const length = Buffer.alloc(4); length.writeUInt32LE(metadata.length)
await writeFile(join(records, `${id}.bshot`), Buffer.concat([Buffer.from('BTSHOT01'), length, metadata, png, png, png]))
const pages = [], report = { build, checks: [] }
let host, main, settings, frame, log = ''
const discover = () => targets([data])
const check = value => { report.checks.push(value); console.log('PASS ' + value) }
async function pageFor(kind) {
  const target = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === kind), kind)
  const page = await connect(target); pages.push(page)
  await until(() => page.evaluate('!!window.__TAURI_INTERNALS__?.invoke && document.readyState !== "loading"').catch(() => false), 'IPC ready')
  return page
}
async function start() {
  host = spawn(build.executable, [], { windowsHide: true, env: reviewEnvironment(data, join(data, 'webview')), stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', value => log += value); host.stderr.on('data', value => log += value)
  main = await connect(await until(async () => (await discover()).find(t => t.url === 'http://tauri.localhost/'), 'main')); pages.push(main)
  await until(() => main.evaluate('!!document.querySelector(".home")'), 'main ready')
}
async function stop() {
  if (host?.exitCode === null) {
    await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(() => {})
    await until(() => host.exitCode !== null, 'exit', 5000).catch(() => host.kill())
  }
  pages.splice(0).forEach(page => page.socket.close())
}
async function openSettings() {
  await main.invoke('open_ocr_plugin_settings', { id: 'paddle-ocr' })
  settings = await pageFor('ocr-plugin-settings')
  frame = await connect(await until(async () => (await discover()).find(t => t.type === 'iframe' && t.url === 'http://ocr-settings.localhost/paddle-ocr'), 'plugin frame')); pages.push(frame)
  await until(() => frame.evaluate('!!document.querySelector(".model-row[data-model-id=builtin]")').catch(() => false), 'model list')
}
const modelStatus = () => settings.invoke('paddle_model_action', { action: 'list' })
const choose = model => frame.evaluate(`document.querySelector('#model').value=${JSON.stringify(model)};document.querySelector('#model').dispatchEvent(new Event('change'));true`)
const frameClick = selector => frame.evaluate(`document.querySelector(${JSON.stringify(selector)}).click();true`)
const checkbox = id => `.model-row[data-model-id="${id}"] input[type=checkbox]`
async function save() {
  await frameClick('button[type=submit]')
  await until(() => frame.evaluate('document.querySelector("#message").textContent === "设置已保存"'), 'settings saved')
}
async function screenshot(name) {
  const image = await settings.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(root, name + '.png'), Buffer.from(image.data, 'base64'))
}
try {
  await start(); await openSettings()
  const initial = await modelStatus()
  assert.equal(initial.models.length, 12)
  assert.deepEqual(initial.models.filter(model => model.installed).map(model => model.id), ['builtin'])
  await assert.rejects(main.invoke('paddle_model_action', { action: 'list' }))
  await assert.rejects(settings.invoke('paddle_model_action', { action: 'download', modelId: '../outside' }), /未知/)
  await assert.rejects(settings.invoke('save_ocr_plugin_settings', { values: { disabledModels: ['builtin'] } }), /至少勾选/)
  await assert.rejects(settings.invoke('paddle_model_action', { action: 'remove', modelId: 'builtin' }), /未知/)
  await frameClick(checkbox('builtin'))
  assert.equal(await frame.evaluate('document.querySelector("button[type=submit]").disabled'), true)
  await frameClick(checkbox('builtin'))
  await choose('korean')
  assert.equal(await frame.evaluate('document.querySelector("#download").disabled'), false)
  check('仅内置模型预装；拒绝空选择、删除内置模型、未知模型和主窗口越权调用')

  await frameClick('#download')
  await until(async () => (await modelStatus()).download?.state === 'downloading', 'download started')
  await assert.rejects(settings.invoke('paddle_model_action', { action: 'download', modelId: 'latin' }), /正在下载/)
  await frameClick('#cancel-download')
  await until(async () => (await modelStatus()).download?.state === 'cancelled', 'download cancelled')
  assert.equal((await modelStatus()).models.find(model => model.id === 'korean').installed, false)
  await until(() => frame.evaluate('!document.querySelector("#download").disabled'), 'retry enabled')
  await frameClick('#download')
  await until(async () => (await modelStatus()).download?.state === 'downloading', 'retry started')
  // Reopen during download: the host owns the task and exposes its current state.
  await settings.evaluate("window.__TAURI_INTERNALS__.invoke('plugin:window|close');true")
  await until(async () => !(await discover()).some(t => t.url.includes('window=ocr-plugin-settings')), 'settings closed')
  await openSettings()
  await choose('korean')
  await until(async () => {
    const state = await modelStatus()
    if (state.download?.state === 'failed') throw Error(state.download.error)
    return state.models.find(model => model.id === 'korean').installed
  }, 'real Korean model download', 330000)
  await until(() => frame.evaluate(`document.querySelector('${checkbox('korean')}')?.checked`), 'downloaded model checked')
  assert.equal((await modelStatus()).models.find(model => model.id === 'korean').enabled, true)
  assert.equal((await modelStatus()).models.find(model => model.id === 'builtin').enabled, true)
  assert.deepEqual((await settings.invoke('get_ocr_plugin_settings')).values, {}, 'download must not replace settings or require manual selection')
  await screenshot('downloaded-korean')
  check('真实下载可取消、重试，关闭设置页不丢失任务；下载后中英日和韩语自动同时启用')

  const catalog = JSON.parse(await readFile('crates/ocr-plugin-api/src/paddle-models.json', 'utf8'))
  const cache = join(data, 'ocr/model-cache/paddle-v5-f838a085c39b/korean')
  for (const file of catalog.models.find(model => model.id === 'korean').files) {
    const bytes = await readFile(join(cache, file.name))
    assert.equal(bytes.length, file.bytes)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256)
  }
  const builtinModel = join(data, 'ocr/builtin/paddle-ocr/models/PP-OCRv5_mobile_rec_fp16.mnn')
  const builtinHash = createHash('sha256').update(await readFile(builtinModel)).digest('hex')
  // Simulate the previous single-model preference. It must migrate to additive
  // recognition without a user changing it or downloading again.
  await settings.invoke('save_ocr_plugin_settings', { values: { model: 'korean', threads: 2 } })
  await stop(); await start(); await openSettings()
  assert.equal(await frame.evaluate(`document.querySelector('${checkbox('korean')}').checked && document.querySelector('${checkbox('builtin')}').checked`), true)
  assert.equal((await modelStatus()).models.find(model => model.id === 'korean').installed, true)
  await main.invoke('app_action', { action: 'history' })
  const history = await pageFor('screenshot-history')
  await history.invoke('screenshot_history_action', { action: 'edit', id })
  const editor = await pageFor('screenshot-editor')
  await until(() => editor.evaluate('!!document.querySelector("button[aria-label=识别文字]")'), 'editor ready')
  await editor.evaluate('document.querySelector("button[aria-label=识别文字]").click();true')
  const ocr = await pageFor('screenshot-ocr')
  const text = await until(() => ocr.evaluate('document.querySelector("textarea")?.value'), 'Korean OCR', 60000)
  assert.match(text, /한국어/); assert.match(text, /123/); assert.match(text, /中文文字识别/); assert.match(text, /Hello world/)
  assert.match(text, /中文测试\s*한국어\s*테스트/)
  report.koreanText = text
  await editor.evaluate('document.querySelector("button[aria-label=贴图]").click();true')
  const pin = await pageFor('image')
  const glyphs = await pin.invoke('recognize_pin_text')
  const aligned = glyphs.map(line => line.map(glyph => glyph.text).join('')).join('\n')
  assert.match(aligned, /中文文字识别/); assert.match(aligned, /한국어/)
  assert.equal(aligned, text)
  for(const glyph of glyphs.flat()) for(const [x,y] of glyph.points) assert.ok(x>=0&&y>=0&&x<=1200&&y<=540)
  check('旧韩语单选配置自动变为叠加识别；重启后中英韩混合截图与同一行中韩识别及字符坐标通过')

  await frameClick(checkbox('korean')); await save()
  assert.equal((await modelStatus()).models.find(model => model.id === 'korean').enabled, false)
  assert.equal((await modelStatus()).models.find(model => model.id === 'korean').installed, true)
  const disabledText = await ocr.invoke('recognize_screenshot')
  assert.match(disabledText, /中文文字识别/); assert.doesNotMatch(disabledText, /한국어/)
  await stop(); await start(); await openSettings()
  assert.equal(await frame.evaluate(`document.querySelector('${checkbox('korean')}').checked`), false)
  await frameClick(checkbox('korean')); await save()
  assert.equal((await modelStatus()).models.find(model => model.id === 'korean').enabled, true)
  check('取消勾选停止韩语识别且保留文件；勾选状态重启后保留，可重新启用')

  // A damaged optional download is shown as unavailable and can be repaired.
  const dictionary = join(cache, 'ppocr_keys_korean.txt')
  await writeFile(dictionary, 'damaged')
  assert.equal((await modelStatus()).models.find(model => model.id === 'korean').installed, false)
  await settings.invoke('paddle_model_action', { action: 'download', modelId: 'korean' })
  assert.equal((await modelStatus()).models.find(model => model.id === 'korean').enabled, true)
  assert.equal(createHash('sha256').update(await readFile(builtinModel)).digest('hex'), builtinHash)
  await frameClick('#reset'); await save()
  assert.equal((await modelStatus()).models.find(model => model.id === 'korean').installed, true, 'reset keeps downloaded model')
  assert.ok((await stat(builtinModel)).isFile())
  // Only Korean remains selected: removing it must restore built-in recognition.
  await frameClick(checkbox('builtin')); await save()
  assert.equal((await modelStatus()).models.find(model => model.id === 'builtin').enabled, false)
  await frameClick('.model-row[data-model-id="korean"] button')
  await until(async () => !(await modelStatus()).models.find(model => model.id === 'korean').cached, 'model removed')
  await assert.rejects(stat(cache))
  assert.equal((await modelStatus()).models.find(model => model.id === 'builtin').enabled, true)
  assert.equal(createHash('sha256').update(await readFile(builtinModel)).digest('hex'), builtinHash)
  await until(() => frame.evaluate('!document.querySelector(".model-row[data-model-id=korean]") && !document.querySelector("#download").disabled'), 'cleanup reflected in UI')
  await choose('korean'); await frameClick('#download')
  await until(async () => (await modelStatus()).models.find(model => model.id === 'korean').enabled, 'download after cleanup', 330000)
  await stop(); await start(); await openSettings()
  assert.equal((await modelStatus()).models.filter(model => model.enabled).length, 2)
  check('损坏下载可修复；恢复默认保留文件；清理释放文件并恢复内置选择，重新下载后自动启用且重启保留')
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error)
  await screenshot('failure').catch(() => {})
} finally {
  await stop()
  await writeReviewReport(root, report)
  await writeFile(join(root, 'app.log'), log)
  console.log('Report: ' + join(root, 'report.json'))
}
