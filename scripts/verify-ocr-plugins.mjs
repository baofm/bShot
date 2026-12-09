import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile, cp, stat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { connect, targets, until } from './lib/webview-test.mjs'

if (process.platform !== 'win32') throw Error('此桌面验收脚本目前用于 Windows；macOS 请执行原生验收')
const build = await loadVerifiedBuild()
const pluginBuild = JSON.parse(await readFile('artifacts/ocr-plugin/build.json', 'utf8'))
const root = resolve(`artifacts/ocr-plugin/verify-${Date.now()}`), data = join(root, 'data 中文'), records = join(data, 'screenshots')
await mkdir(records, { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: '', pinShortcut: '', clipboardShortcut: '', closeAllPinsShortcut: '', theme: 'light' }))
const fixture = join(root, 'fixture.png'), fixtureScript = join(root, 'fixture.ps1')
await writeFile(fixtureScript, '\ufeff' + `param([string]$OutputPath)
Add-Type -AssemblyName System.Drawing
$bitmap = New-Object System.Drawing.Bitmap(620,280)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.Clear([System.Drawing.Color]::White)
$font = New-Object System.Drawing.Font('Microsoft YaHei',30)
$graphics.DrawString("Hello world!",$font,[System.Drawing.Brushes]::Black,20,15)
$graphics.DrawString("Good morning.",$font,[System.Drawing.Brushes]::Black,20,95)
$graphics.DrawString("中文文字识别",$font,[System.Drawing.Brushes]::Black,20,175)
$bitmap.Save($OutputPath,[System.Drawing.Imaging.ImageFormat]::Png)
$font.Dispose(); $graphics.Dispose(); $bitmap.Dispose()
`)
const made = spawnSync('powershell.exe', ['-NoProfile', '-File', fixtureScript, '-OutputPath', fixture], { windowsHide: true, encoding: 'utf8' })
assert.equal(made.status, 0, made.stderr)
const png = await readFile(fixture), id = 'c'.repeat(32)
const metadata = Buffer.from(JSON.stringify({ id, width: 620, height: 280, updatedAt: Date.now(), document: { version: 1, revision: 0, objects: [] }, originalBytes: png.length, renderedBytes: png.length, thumbnailBytes: png.length }))
const size = Buffer.alloc(4); size.writeUInt32LE(metadata.length)
await writeFile(join(records, `${id}.bshot`), Buffer.concat([Buffer.from('BTSHOT01'), size, metadata, png, png, png]))
const report = { build, plugin: pluginBuild.output, checks: [] }, pages = []
let host, main, log = ''
const discover = () => targets([data])
const check = name => { report.checks.push(name); console.log('PASS ' + name) }
async function pageFor(kind) {
  const target = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === kind), kind)
  const page = await connect(target); pages.push(page)
  await until(() => page.evaluate('!!window.__TAURI_INTERNALS__?.invoke && document.readyState !== "loading"').catch(() => false), `${kind} IPC ready`)
  return page
}
async function click(page, label) {
  await page.evaluate(`(()=>{const button=Array.from(document.querySelectorAll('button')).find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}||b.textContent.trim()===${JSON.stringify(label)});if(!button||button.disabled)throw Error('Unavailable button');button.click()})()`)
}
async function screenshot(page, name) {
  const image = await page.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(root, `${name}.png`), Buffer.from(image.data, 'base64'))
}
const verifyText = text => { assert.match(text, /Hello\s*world/i); assert.match(text, /Good\s*morning/i); assert.match(text.replace(/\s/g, ''), /中文文字识别/) }
async function startHost() {
  host = spawn(build.executable, [], { windowsHide: true, env: reviewEnvironment(data, join(data, 'webview')), stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', value => log += value); host.stderr.on('data', value => log += value)
  main = await connect(await until(async () => (await discover()).find(t => t.url === 'http://tauri.localhost/'), 'main')); pages.push(main)
  await until(() => main.evaluate('!!document.querySelector(".home")'), 'main ready')
}
async function stopHost() {
  if (host?.exitCode === null) {
    await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(() => {})
    await until(() => host.exitCode !== null, 'exit', 5000).catch(() => host.kill())
  }
  pages.splice(0).forEach(page => page.socket.close())
}
try {
  await startHost()
  const initial = await main.invoke('get_ocr_plugins')
  assert.equal(initial.active, 'paddle-ocr')
  assert.equal(initial.plugins.length, 1)
  assert.equal(initial.plugins[0].builtin, true)
  assert.equal(initial.plugins[0].hasSettings, true)
  await assert.rejects(stat(join(data, 'ocr/plugins/paddle-ocr')))
  await click(main, '文字识别')
  await until(() => main.evaluate('document.querySelector(".builtin-badge")?.textContent === "内置"'), 'built-in plugin badge')
  await screenshot(main, 'settings-builtin')
  await main.invoke('app_action', { action: 'history' })
  const history = await pageFor('screenshot-history')
  await history.invoke('screenshot_history_action', { action: 'edit', id })
  const editor = await pageFor('screenshot-editor')
  await until(() => editor.evaluate('!!document.querySelector("button[aria-label=识别文字]")'), 'editor ready')
  await click(editor, '识别文字')
  const ocr = await pageFor('screenshot-ocr')
  verifyText(await until(() => ocr.evaluate('document.querySelector("textarea")?.value'), 'built-in OCR on first run', 60000))
  await main.invoke('select_ocr_plugin', { id: null })
  await ocr.send('Page.reload')
  await until(() => ocr.evaluate('document.body.innerText.includes("尚未启用 OCR 插件")'), 'disabled plugin guidance')
  await click(ocr, 'OCR 设置')
  await until(() => main.evaluate('!!document.querySelector(".ocr-settings")'), 'OCR settings navigation')
  await assert.rejects(ocr.invoke('install_ocr_plugin', { path: pluginBuild.output }))
  await assert.rejects(main.invoke('recognize_screenshot'))
  await click(editor, '贴图')
  const pin = await pageFor('image')
  assert.deepEqual(await pin.invoke('recognize_pin_text'), [])
  check('空数据目录首次启动即有内置 PaddleOCR，未安装外部插件即可实际识别；停用后仍能编辑和贴图，OCR 设置入口及管理权限正常')

  await assert.rejects(main.invoke('install_ocr_plugin', { path: pluginBuild.output }), /内置/)
  await assert.rejects(main.invoke('remove_ocr_plugin', { id: 'paddle-ocr' }), /内置/)
  assert.equal(await main.evaluate('Array.from(document.querySelectorAll("button")).find(button=>button.textContent.trim()==="卸载")?.disabled'), true)
  await click(main, '关于 bShot'); await click(main, '文字识别')
  await until(() => main.evaluate('!!document.querySelector("#ocr-default-engine option[value=paddle-ocr]")'), 'installed plugin option')
  await main.evaluate('(()=>{const select=document.querySelector("#ocr-default-engine");select.value="paddle-ocr";select.dispatchEvent(new Event("change",{bubbles:true}))})()')
  await until(async () => (await main.invoke('get_ocr_plugins')).active === 'paddle-ocr', 'select plugin through settings')
  await screenshot(main, 'settings-installed')
  assert.equal(JSON.parse(await readFile(join(data, 'ocr/settings.json'), 'utf8')).active, 'paddle-ocr')
  const buttonOrder = await main.evaluate('Array.from(document.querySelector("article .plugin-actions").children).map(button=>button.textContent.trim())')
  assert.deepEqual(buttonOrder, ['设置', '卸载'])
  await click(main, '设置 PaddleOCR · PP-OCRv5')
  let pluginSettings = await pageFor('ocr-plugin-settings')
  await until(() => pluginSettings.evaluate('!!document.querySelector("iframe")'), 'settings shell')
  // Chromium isolates the sandboxed plugin document in a separate frame target.
  let pluginFrame = await connect(await until(async () => (await discover()).find(t => t.type === 'iframe' && t.url === 'http://ocr-settings.localhost/paddle-ocr'), 'plugin settings frame'))
  pages.push(pluginFrame)
  const frameEvaluate = expression => pluginFrame.evaluate(expression)
  await until(() => frameEvaluate('!!document.querySelector("#fields") && !document.querySelector("#fields").disabled'), 'plugin form initialized')
  assert.deepEqual(await frameEvaluate('({maxSideLen:Number(document.querySelector("#max-side").value),threads:Number(document.querySelector("#threads").value)})'), { maxSideLen: 1600, threads: 4 })
  assert.equal(await pluginSettings.evaluate('document.querySelector("iframe").contentDocument === null'), true, 'plugin page must have an isolated origin')
  await main.invoke('open_ocr_plugin_settings', { id: 'paddle-ocr' })
  assert.equal((await discover()).filter(t => t.url.includes('window=ocr-plugin-settings')).length, 1, 'reuse existing settings window')
  await assert.rejects(main.invoke('get_ocr_plugin_settings'))
  await assert.rejects(main.invoke('save_ocr_plugin_settings', { values: {} }))
  await assert.rejects(pluginSettings.invoke('get_translation_settings'))
  await assert.rejects(pluginSettings.invoke('remove_ocr_plugin', { id: 'paddle-ocr' }))
  await assert.rejects(pluginSettings.invoke('save_ocr_plugin_settings', { values: [] }))
  await frameEvaluate('document.querySelector("#threads").value="0";document.querySelector("button[type=submit]").click();true')
  assert.equal(await frameEvaluate('document.querySelector("#settings").checkValidity()'), false)
  assert.deepEqual((await pluginSettings.invoke('get_ocr_plugin_settings')).values, {}, 'invalid form must not be saved')
  await frameEvaluate('document.querySelector("#max-side").value="1920";document.querySelector("#threads").value="2";document.querySelector("button[type=submit]").click();true')
  await until(() => frameEvaluate('document.querySelector("#message").textContent==="设置已保存"'), 'plugin settings saved')
  assert.deepEqual(JSON.parse(await readFile(join(data, 'ocr/plugin-settings/paddle-ocr.json'), 'utf8')), { maxSideLen: 1920, threads: 2 })
  await screenshot(pluginSettings, 'plugin-settings')
  // Local form handlers must work while actual form navigation remains blocked.
  await frameEvaluate(`(()=>{
    window.formNavigationBlocked = false
    document.addEventListener('securitypolicyviolation', event => {
      if (event.violatedDirective === 'form-action') window.formNavigationBlocked = true
    })
    const form = document.createElement('form')
    // Use an allowed frame URL so the form-action policy itself is tested.
    // External URLs are rejected earlier by the parent frame-src policy.
    form.action = location.href
    document.body.append(form); form.submit()
    return true
  })()`)
  await until(() => frameEvaluate('window.formNavigationBlocked'), 'form navigation blocked by CSP')
  assert.equal(await frameEvaluate('location.href'), 'http://ocr-settings.localhost/paddle-ocr')
  assert.equal(await frameEvaluate("fetch('https://example.invalid/plugin-fetch').then(()=>false,()=>true)"), true, 'remote requests blocked')
  // The built-in engine validates settings before persisting them, including
  // callers that bypass the HTML form.
  await assert.rejects(pluginSettings.invoke('save_ocr_plugin_settings', { values: { maxSideLen: 1600, threads: 0 } }), /OCR 设置无效/)
  assert.equal((await pluginSettings.invoke('get_ocr_plugin_settings')).values.threads, 2)
  await pluginSettings.invoke('save_ocr_plugin_settings', { values: { maxSideLen: 1920, threads: 2 } })
  await frameEvaluate('document.querySelector("#reset").click();true')
  assert.deepEqual(await frameEvaluate('({maxSideLen:Number(document.querySelector("#max-side").value),threads:Number(document.querySelector("#threads").value)})'), { maxSideLen: 1600, threads: 4 })
  assert.equal((await pluginSettings.invoke('get_ocr_plugin_settings')).values.threads, 2, 'reset does not persist until saved')
  await click(pluginSettings, '关闭')
  await until(async () => !(await discover()).some(t => t.url.includes('window=ocr-plugin-settings')), 'settings window closed')
  await click(main, '设置 PaddleOCR · PP-OCRv5')
  pluginSettings = await pageFor('ocr-plugin-settings')
  pluginFrame = await connect(await until(async () => (await discover()).find(t => t.type === 'iframe' && t.url === 'http://ocr-settings.localhost/paddle-ocr'), 'reopened plugin frame')); pages.push(pluginFrame)
  await until(() => frameEvaluate('document.querySelector("#threads")?.value === "2" && !document.querySelector("#fields").disabled').catch(() => false), 'saved values shown after reopening')
  assert.deepEqual(await frameEvaluate('({maxSideLen:Number(document.querySelector("#max-side").value),threads:Number(document.querySelector("#threads").value)})'), { maxSideLen: 1920, threads: 2 })
  check('设置按钮位于卸载左侧；插件自带页面独立打开且重复点击复用；保存、恢复默认、持久化、权限隔离与实际 OCR 配置传递通过')
  await until(() => pin.evaluate('document.querySelectorAll(".pin-text-line").length>=3'), 'live pin text refresh', 60000)
  const began = Date.now()
  await click(ocr, '重试')
  const recognized = await until(() => ocr.evaluate('document.querySelector("textarea")?.value'), 'real plugin OCR', 60000)
  report.recognitionMilliseconds = Date.now() - began
  verifyText(recognized)
  const glyphs = await pin.invoke('recognize_pin_text')
  verifyText(glyphs.map(line => line.map(glyph => glyph.text).join('')).join('\n'))
  for (const glyph of glyphs.flat()) for (const [x, y] of glyph.points) assert.ok(x >= 0 && y >= 0 && x <= 620 && y <= 280)
  const bounds = await pin.evaluate('(()=>{const r=document.querySelector(".pin-text-line").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()')
  for (const [type, x] of [['mousePressed', bounds.x + 1], ['mouseMoved', bounds.x + bounds.width - 1], ['mouseReleased', bounds.x + bounds.width - 1]]) {
    await pin.send('Input.dispatchMouseEvent', { type, x, y: bounds.y + bounds.height / 2, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 })
  }
  const toolbar = await pageFor('pin-toolbar')
  await until(() => toolbar.evaluate('!!document.querySelector("[aria-label=划词菜单]")'), 'real selection menu')
  await screenshot(ocr, 'recognized-text')
  await screenshot(pin, 'pin-selection')
  await history.invoke('screenshot_history_action', { action: 'index', id })
  check('内置插件的真实中英文 OCR、原图字符坐标、鼠标划词和历史索引通过')
  await main.invoke('save_settings', { settings: { ...(await main.invoke('get_app_info')).settings, pinAutoOcr: false } })
  await until(() => pin.evaluate('!document.querySelector(".pin-text-layer")'), 'auto OCR switch clears real selection')
  assert.deepEqual(await pin.invoke('recognize_pin_text'), [])
  verifyText(await ocr.invoke('recognize_screenshot'))
  await main.invoke('save_settings', { settings: { ...(await main.invoke('get_app_info')).settings, pinAutoOcr: true } })
  await until(() => pin.evaluate('document.querySelectorAll(".pin-text-line").length>=3'), 'auto OCR switch resumes real selection', 60000)
  check('贴图自动识别开关对真实 PaddleOCR 即时生效，关闭期间手动中英文识别仍正常')
  await click(pluginSettings, '关闭')
  await until(async () => !(await discover()).some(t => t.url.includes('window=ocr-plugin-settings')), 'builtin settings closed')

  for (const [fixtureId, offline, capabilities] of [['fixture-text', true, ['text']], ['fixture-online', false, ['text', 'characters']]]) {
    const folder = join(root, fixtureId)
    await cp(pluginBuild.output, folder, { recursive: true })
    const manifest = JSON.parse(await readFile(join(folder, 'plugin.json'), 'utf8'))
    if (fixtureId === 'fixture-text') delete manifest.settings // legacy v1 plugin
    await writeFile(join(folder, 'plugin.json'), JSON.stringify({ ...manifest, id: fixtureId, name: fixtureId, offline, capabilities }))
    const previousActive = (await main.invoke('get_ocr_plugins')).active
    const installed = await main.invoke('install_ocr_plugin', { path: folder })
    assert.equal(installed.active, previousActive, 'external installation must not change the selected engine')
    if (fixtureId === 'fixture-text') {
      await click(main, '关于 bShot'); await click(main, '文字识别')
      await until(() => main.evaluate(`Array.from(document.querySelectorAll('button')).some(button=>button.getAttribute('aria-label')==='设置 fixture-text' && button.disabled)`), 'legacy settings button disabled')
      await assert.rejects(main.invoke('open_ocr_plugin_settings', { id: fixtureId }), /未提供设置页/)
    }
    await main.invoke('select_ocr_plugin', { id: fixtureId })
    assert.deepEqual(await pin.invoke('recognize_pin_text'), [])
    verifyText(await ocr.invoke('recognize_screenshot'))
    if (fixtureId === 'fixture-online') {
      await main.invoke('open_ocr_plugin_settings', { id: fixtureId })
      const externalSettings = await pageFor('ocr-plugin-settings')
      await assert.rejects(externalSettings.invoke('paddle_model_action', { action: 'list' }))
      await externalSettings.invoke('save_ocr_plugin_settings', { values: { threads: 2 } })
      assert.ok((await stat(join(data, 'ocr/plugin-settings', fixtureId + '.json'))).isFile())
    }
    await main.invoke('remove_ocr_plugin', { id: fixtureId })
    await until(async () => !(await discover()).some(t => t.url.includes('window=ocr-plugin-settings')), 'external uninstall closes settings')
    await assert.rejects(stat(join(data, 'ocr/plugin-settings', fixtureId + '.json')))
    await assert.rejects(stat(join(data, 'ocr/plugins', fixtureId)))
    assert.ok((await stat(join(folder, 'plugin.json'))).isFile())
  }
  check('仅文本能力及声明联网的插件不触发贴图自动识别；仍可主动提取文字（使用本地模拟插件声明）')

  await main.invoke('select_ocr_plugin', { id: 'paddle-ocr' })
  await main.invoke('select_ocr_plugin', { id: null })
  await until(() => pin.evaluate('document.querySelectorAll(".pin-text-line").length===0'), 'disable clears pin text')
  await assert.rejects(ocr.invoke('recognize_screenshot'), /尚未启用/)
  await assert.rejects(main.invoke('remove_ocr_plugin', { id: 'paddle-ocr' }), /内置/)
  assert.equal((await main.invoke('get_ocr_plugins')).plugins.length, 1)
  assert.equal((await main.invoke('get_ocr_plugins')).active, null)
  const settingsPath = join(data, 'ocr/plugin-settings/paddle-ocr.json')
  const saved = JSON.parse(await readFile(settingsPath, 'utf8'))
  assert.deepEqual(saved, { maxSideLen: 1920, threads: 2 })
  await stopHost()
  const builtinPath = join(data, 'ocr/builtin/paddle-ocr')
  const manifest = JSON.parse(await readFile(join(builtinPath, 'plugin.json'), 'utf8'))
  const worker = join(builtinPath, manifest.executable)
  await writeFile(worker, 'deliberately damaged cached worker')
  // Simulate the earlier external package; it must not shadow the built-in one.
  const legacy = join(data, 'ocr/plugins/paddle-ocr')
  await cp(pluginBuild.output, legacy, { recursive: true })
  const legacyManifest = { ...manifest, version: '0.1.0' }; delete legacyManifest.settings
  await writeFile(join(legacy, 'plugin.json'), JSON.stringify(legacyManifest))
  await startHost()
  const restarted = await main.invoke('get_ocr_plugins')
  assert.equal(restarted.active, null, 'explicit disablement survives restart')
  assert.equal(restarted.plugins.length, 1, 'legacy PaddleOCR must not be listed twice')
  assert.equal(restarted.plugins[0].builtin, true)
  assert.equal(restarted.plugins[0].version, manifest.version)
  assert.deepEqual(JSON.parse(await readFile(settingsPath, 'utf8')), saved)
  const expectedWorker = pluginBuild.files.find(file => file.name === manifest.executable)
  assert.equal(createHash('sha256').update(await readFile(worker)).digest('hex'), expectedWorker.sha256)
  await main.invoke('select_ocr_plugin', { id: 'paddle-ocr' })
  await main.invoke('open_ocr_plugin_settings', { id: 'paddle-ocr' })
  const reopenedSettings = await pageFor('ocr-plugin-settings')
  assert.deepEqual((await reopenedSettings.invoke('get_ocr_plugin_settings')).values, saved)
  await main.invoke('app_action', { action: 'history' })
  const restartedHistory = await pageFor('screenshot-history')
  await restartedHistory.invoke('screenshot_history_action', { action: 'edit', id })
  const restartedEditor = await pageFor('screenshot-editor')
  await until(() => restartedEditor.evaluate('!!document.querySelector("button[aria-label=识别文字]")'), 'restarted editor ready')
  await click(restartedEditor, '识别文字')
  const restartedOcr = await pageFor('screenshot-ocr')
  verifyText(await until(() => restartedOcr.evaluate('document.querySelector("textarea")?.value'), 'repaired built-in OCR', 60000))
  check('外置插件可安装与卸载并清理配置；内置插件不能卸载，停用和设置重启后保留；旧 PaddleOCR 副本不重复显示，损坏的内置文件自动修复并再次识别成功')
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error)
  for (const page of pages) {
    if (page.socket.readyState !== WebSocket.OPEN) continue
    const ui = await page.evaluate('({url:location.href,text:document.body.innerText})').catch(() => null)
    if (ui) (report.failureUi ??= []).push(ui)
  }
} finally {
  await stopHost()
  await writeReviewReport(root, report)
  await writeFile(join(root, 'app.log'), log)
  console.log('Report: ' + join(root, 'report.json'))
}
