import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { connect, targets, until } from './lib/webview-test.mjs'
import { globalShortcuts } from '../src/shortcuts.ts'

const build = await loadVerifiedBuild()
assert.equal(build.identifier, 'dev.baofm.bshot.review')
const root = resolve(`artifacts/settings/run-${Date.now()}`), data = join(root, 'data')
await mkdir(data, { recursive: true })
// Existing configurations without a theme must remain readable.
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: '', pinShortcut: '', clipboardShortcut: '' }))
const report = { build, checks: [], screenshots: [] }, pages = []
let host, main, log = '', launches = 0
const discover = () => targets([data])
const check = text => { report.checks.push(text); console.log('PASS ' + text) }
async function start() {
  host = spawn(build.executable, [], { windowsHide: true, env: reviewEnvironment(data, join(data, `webview-${++launches}`)), stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', b => log += b); host.stderr.on('data', b => log += b)
  const target = await until(async () => {
    if (host.exitCode !== null) throw Error('App exited during startup')
    return (await discover()).find(t => t.url === 'http://tauri.localhost/')
  }, 'main')
  main = await connect(target); pages.push(main)
  await until(() => main.evaluate('!!document.querySelector(".dashboard") && !document.querySelector(".capture").disabled'), 'home ready')
}
async function stop() {
  await main.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true")
  await until(() => host.exitCode !== null, 'app exit')
  assert.equal(host.exitCode, 0)
}
async function click(selector) {
  await until(() => main.evaluate(`!!document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`), `control ready: ${selector}`)
  return main.evaluate(`document.querySelector(${JSON.stringify(selector)}).click();true`)
}
const saved = () => until(() => main.evaluate('!document.querySelector(".save-status .spin")'), 'save complete')
async function navigate(label) {
  await saved()
  await main.evaluate(`(()=>{const button=Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!button)throw Error('Missing page');button.click();return true})()`)
  await main.evaluate('new Promise(resolve => requestAnimationFrame(() => resolve(true)))')
}
async function number(id, value) {
  await saved()
  await main.evaluate(`(()=>{const input=document.getElementById(${JSON.stringify(id)});if(input.disabled)throw Error('Input disabled');input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('change',{bubbles:true}));return true})()`)
  await saved()
}
function native(action, keys) {
  const listing = spawnSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts/window-test-native.ps1'), '-ProcessId', String(host.pid), '-Action', 'list'], { windowsHide: true, encoding: 'utf8' })
  assert.equal(listing.status, 0, listing.stderr)
  const window = [JSON.parse(listing.stdout)].flat().find(item => item.Title === 'bShot · 截图与贴图')
  if (action === 'visible') return window.Visible
  const result = spawnSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts/window-input-native.ps1'), '-ProcessId', String(host.pid), '-WindowHandle', String(window.Handle), '-Action', action, ...(keys ? ['-Keys', keys] : [])], { windowsHide: true, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
}
async function theme(value) {
  const labels = { light: '浅色主题', dark: '深色主题', system: '跟随系统主题' }
  await click(`[aria-label="${labels[value]}"]`)
  await until(async () => (await main.invoke('get_app_info')).settings.theme === value, 'theme persisted')
  await until(() => main.evaluate('!document.querySelector(".theme-choice").disabled'), 'save complete')
}
async function shot(name) {
  const picture = await main.send('Page.captureScreenshot', { format: 'png' })
  const path = join(root, name + '.png')
  await writeFile(path, Buffer.from(picture.data, 'base64')); report.screenshots.push(path)
}
async function layout() {
  const result = await main.evaluate(`(()=>{
    const pane=document.querySelector('.page-scroll');
    const controls=Array.from(pane.querySelectorAll('button,input')).filter(e=>e.offsetWidth);
    return {overflow:pane.scrollWidth>pane.clientWidth+1,clipped:controls.filter(e=>{const r=e.getBoundingClientRect();return r.x<0||r.right>innerWidth+1}).map(e=>e.outerHTML)};
  })()`)
  assert.equal(result.overflow, false, JSON.stringify(result))
  assert.deepEqual(result.clipped, [])
}
try {
  await start()
  assert.equal((await main.invoke('get_app_info')).settings.theme, 'light')
  assert.equal(await main.evaluate('document.documentElement.dataset.theme'), 'light')
  await shot('home-light'); await layout()
  await navigate('通用设置'); await shot('settings-light'); await layout()
  await main.invoke('app_action', { action: 'history' })
  const historyTarget = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === 'screenshot-history'), 'history')
  const history = await connect(historyTarget); pages.push(history)
  await until(() => history.evaluate('document.documentElement.dataset.theme === "light"'), 'history light')
  await theme('dark')
  await until(() => history.evaluate('document.documentElement.dataset.theme === "dark"'), 'live history theme')
  await shot('settings-dark')
  await main.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await theme('system')
  await until(() => main.evaluate('document.documentElement.dataset.theme === "light"'), 'system light')
  await main.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
  await until(() => main.evaluate('document.documentElement.dataset.theme === "dark"'), 'system dark')
  await theme('light')
  check('旧配置默认蓝白浅色，深色即时同步到已打开的窗口，跟随系统动态切换')

  await main.invoke('app_action', { action: 'show-main' })
  await navigate('快捷键 / 动作')
  assert.equal(await main.evaluate('document.querySelectorAll(".shortcut-row").length'), globalShortcuts.length)
  async function focusRecorder(id) {
    await saved()
    await main.evaluate(`document.getElementById(${JSON.stringify(id)}).focus();true`)
    await until(() => main.evaluate(`document.getElementById(${JSON.stringify(id)}).placeholder === '请按下快捷键…'`), 'recorder ready')
  }
  async function record(id, key) {
    await focusRecorder(id)
    await main.evaluate(`(()=>{const input=document.getElementById(${JSON.stringify(id)});input.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},code:${JSON.stringify(key)},ctrlKey:true,altKey:true,shiftKey:true,bubbles:true}));return true})()`)
    await until(() => main.evaluate('!document.querySelector(".shortcut-field input").disabled'), 'shortcut saved')
  }
  await record('captureShortcut', 'F10')
  assert.equal((await main.invoke('get_app_info')).settings.captureShortcut, 'Ctrl+Alt+Shift+F10')
  await record('pinShortcut', 'F10')
  await until(() => main.evaluate('!!document.querySelector("[aria-label=全局快捷键冲突]")'), 'duplicate shortcut confirmation')
  assert.equal((await main.invoke('get_app_info')).settings.pinShortcut, '')
  await record('pinShortcut', 'F11')
  await click('[aria-label="清除截图并贴图快捷键"]')
  await until(async () => (await main.invoke('get_app_info')).settings.pinShortcut === '', 'shortcut cleared')
  await shot('shortcuts-light'); await layout()
  check('按键录入、冲突回退与清除快捷键生效')

  await focusRecorder('pinShortcut')
  native('keys', 'CTRL+ALT+SHIFT+F10')
  await until(() => main.evaluate('document.querySelector("[aria-label=全局快捷键冲突]")?.textContent.includes("开始截图")'), 'native duplicate recognized')
  assert.equal(native('visible'), true)
  assert.ok(!(await discover()).some(item => new URL(item.url).searchParams.get('window') === 'frozen-screen'))
  await focusRecorder('captureShortcut'); native('keys', 'ESC')
  assert.equal((await main.invoke('get_app_info')).settings.captureShortcut, 'Ctrl+Alt+Shift+F10')
  check('真实已注册快捷键可在录入框识别且不会启动截图，Esc 保留原按键')

  async function recordEvent(event) {
    await focusRecorder('colorShortcut')
    await main.evaluate(`document.getElementById('colorShortcut').dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ bubbles: true, ...event })}));true`)
    await saved()
  }
  await recordEvent({ key: '+', code: 'Equal', ctrlKey: true, altKey: true, shiftKey: true })
  assert.equal((await main.invoke('get_app_info')).settings.colorShortcut, 'Ctrl+Alt+Shift+Equal')
  await recordEvent({ key: '+', code: 'NumpadAdd', ctrlKey: true, altKey: true, shiftKey: true })
  assert.equal((await main.invoke('get_app_info')).settings.colorShortcut, 'Ctrl+Alt+Shift+NumpadAdd')
  await recordEvent({ key: 'F24', code: 'F24' })
  assert.equal((await main.invoke('get_app_info')).settings.colorShortcut, 'F24')
  await recordEvent({ key: 'a', code: 'KeyA' })
  assert.equal((await main.invoke('get_app_info')).settings.colorShortcut, 'F24')
  assert.ok(await main.evaluate('document.querySelector(".inline-error")?.textContent.includes("Ctrl")'))
  native('keys', 'ESC')
  await click('[aria-label="清除屏幕取色快捷键"]'); await saved()
  check('符号键和数字小键盘正确区分，单独功能键可注册，普通单字母不会误绑定')

  await record('historyShortcut', 'F11')
  native('keys', 'CTRL+ALT+SHIFT+F11')
  await until(() => history.evaluate('document.hasFocus()'), 'new history hotkey dispatches')
  await main.invoke('app_action', { action: 'show-main' })
  await focusRecorder('historyShortcut'); native('keys', 'BACKSPACE'); await saved()
  assert.equal((await main.invoke('get_app_info')).settings.historyShortcut, '')
  await record('showMainShortcut', 'F12')
  await main.evaluate("document.querySelector('.shortcut-search input').value='主界面';document.querySelector('.shortcut-search input').dispatchEvent(new Event('input',{bubbles:true}));true")
  assert.equal(await main.evaluate('document.querySelectorAll(".shortcut-row").length'), 1)
  await click('[aria-label="清除搜索"]')
  await main.evaluate("Array.from(document.querySelectorAll('button')).find(e=>e.textContent.includes('恢复全部默认')).click();true")
  await shot('reset-confirm')
  await click('.reset-confirm button:first-child')
  assert.equal((await main.invoke('get_app_info')).settings.showMainShortcut, 'Ctrl+Alt+Shift+F12')
  await main.evaluate("Array.from(document.querySelectorAll('button')).find(e=>e.textContent.includes('恢复全部默认')).click();true")
  await click('.reset-confirm .confirm'); await saved()
  let defaults = (await main.invoke('get_app_info')).settings
  assert.equal(defaults.captureShortcut, 'Ctrl+Alt+A'); assert.equal(defaults.showMainShortcut, '')
  await main.evaluate("Array.from(document.querySelectorAll('button')).find(e=>e.textContent.includes('使用常用预设')).click();true")
  const explanation = await main.evaluate(`document.querySelector('[aria-label="应用常用快捷键预设"]').textContent`)
  for(const binding of ['Ctrl+1','Ctrl+2','Ctrl+3']) assert.ok(explanation.includes(binding))
  await click('[aria-label="应用常用快捷键预设"] .confirm'); await saved()
  const preset = (await main.invoke('get_app_info')).settings
  if(preset.captureShortcut !== 'Ctrl+1') {
    assert.ok(await main.evaluate('document.querySelector(".inline-error")?.textContent.includes("注册失败")'))
    assert.deepEqual(preset, defaults)
    check('常用预设按预期提交；本机按键已被占用，注册失败完整回退原配置')
  } else { assert.equal(preset.clipboardShortcut,'Ctrl+2');assert.equal(preset.restorePinShortcut,'Ctrl+3');assert.equal(preset.pinShortcut,defaults.pinShortcut);check('常用预设应用成功') }
  if(preset.captureShortcut === 'Ctrl+1') {
    await main.evaluate("Array.from(document.querySelectorAll('button')).find(e=>e.textContent.includes('恢复全部默认')).click();true")
    await click('.reset-confirm .confirm'); await saved()
  }
  await focusRecorder('captureShortcut'); native('keys', 'BACKSPACE'); await saved()
  await click('[aria-label="恢复开始截图默认快捷键"]'); await saved()
  assert.equal((await main.invoke('get_app_info')).settings.captureShortcut, 'Ctrl+Alt+A')
  await record('captureShortcut', 'F10')
  await record('showMainShortcut', 'F12')
  await shot('actions-light')
  check('新增动作真实快捷键可用，搜索、按键清除、单项恢复和全部恢复默认生效')

  await navigate('内置快捷键'); await shot('builtin-capture')
  for (const tab of ['annotation', 'pin', 'scroll']) { await click('#tab-' + tab); await layout(); await shot('builtin-' + tab) }
  await main.evaluate("document.querySelector('.shortcut-search input').value='复制';document.querySelector('.shortcut-search input').dispatchEvent(new Event('input',{bubbles:true}));true")
  assert.equal(await main.evaluate('document.querySelectorAll(".builtin-row").length'), 7)
  await shot('builtin-search')
  check('内置按键四类场景可切换，搜索覆盖所有场景')
  await click('[aria-label="混用小键盘和主键盘"]'); await saved()
  assert.equal((await main.invoke('get_app_info')).settings.builtinNumpadMixed,false)
  await click('[aria-label="混用小键盘和主键盘"]'); await saved()
  assert.equal((await main.invoke('get_app_info')).settings.builtinNumpadMixed,true)

  await navigate('截图与贴图')
  assert.deepEqual(await main.evaluate(`(()=>{const input=document.querySelector('#screenshot-border-width');return {min:input.min,max:input.max,value:input.value}})()`),{min:'0',max:'8',value:'0'})
  for (const width of [0, 1, 2, 8]) {
    await number('screenshot-border-width', String(width))
    assert.equal((await main.invoke('get_app_info')).settings.screenshot.borderWidth, width)
  }
  for (const invalid of ['-1', '9', '2.5', '']) {
    await number('screenshot-border-width', invalid)
    assert.equal((await main.invoke('get_app_info')).settings.screenshot.borderWidth, 8)
    assert.equal(await main.evaluate('document.querySelector("#screenshot-border-width").value'), '8')
  }
  const borderSettings = (await main.invoke('get_app_info')).settings
  for (const borderWidth of [-1, 9, 2.5]) await assert.rejects(main.invoke('save_settings', {settings: {...borderSettings, screenshot: {...borderSettings.screenshot, borderWidth}}}))
  await click('.number-field button'); await saved()
  assert.equal((await main.invoke('get_app_info')).settings.screenshot.borderWidth, 0)
  await number('screenshot-border-width', '8')
  check('边框宽度默认 0（无边框），0–8px 自动保存、恢复默认及无效值校验生效')
  await click('[aria-label="自动检测窗口与控件"]')
  await until(async () => !(await main.invoke('get_app_info')).settings.screenshot.windowSnapping, 'snapping saved')
  await click('[aria-label="启用截图和屏幕取色"]')
  await until(async () => !(await main.invoke('get_app_info')).settings.screenshot.enabled, 'capture disabled')
  await shot('capture-light')
  await navigate('截图工作台')
  assert.equal(await main.evaluate('document.querySelector(".capture").disabled'), true)
  await navigate('截图与贴图')
  await click('[aria-label="启用截图和屏幕取色"]')
  await until(async () => (await main.invoke('get_app_info')).settings.screenshot.enabled, 'capture enabled')
  await navigate('历史记录')
  await number('history-limit', '73')
  await until(async () => (await main.invoke('get_app_info')).settings.screenshot.historyLimit === 73, 'history limit saved')
  await number('history-capacity', '3')
  assert.equal((await main.invoke('get_app_info')).settings.screenshot.historyMaxMb, 256)
  await shot('history-light')
  check('截图开关与历史限制自动保存，无效容量不会写入')

  await main.send('Emulation.setDeviceMetricsOverride', { width: 740, height: 560, deviceScaleFactor: 1, mobile: false })
  for (const label of ['通用设置', '快捷键 / 动作', '内置快捷键', '截图与贴图', '历史记录', '关于 bShot', '截图工作台']) { await navigate(label); await layout() }
  await navigate('快捷键 / 动作'); await shot('shortcuts-min-size')
  await navigate('通用设置'); await shot('settings-min-size')
  await main.send('Emulation.clearDeviceMetricsOverride')
  await theme('dark')
  await navigate('快捷键 / 动作'); await shot('shortcuts-dark')
  await navigate('内置快捷键'); await shot('builtin-dark')
  await navigate('关于 bShot'); await shot('about-dark')
  check('最小窗口尺寸下七个页面无横向溢出或截断的控件，深色列表可用')
  await stop(); await start()
  const loaded = (await main.invoke('get_app_info')).settings
  assert.equal(loaded.theme, 'dark'); assert.equal(loaded.screenshot.historyLimit, 73)
  assert.equal(loaded.screenshot.borderWidth, 8)
  assert.equal(loaded.captureShortcut, 'Ctrl+Alt+Shift+F10')
  assert.equal(loaded.showMainShortcut, 'Ctrl+Alt+Shift+F12')
  assert.equal(await main.evaluate('document.documentElement.dataset.theme'), 'dark')
  await shot('home-dark')
  check('重启恢复主题、快捷键、边框宽度与历史设置')
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error)
} finally {
  if (host?.exitCode === null) await stop().catch(() => host.kill())
  pages.forEach(page => page.socket.close())
  await writeReviewReport(root, report)
  await writeFile(join(root, 'app.log'), log)
  console.log('Report: ' + join(root, 'report.json'))
}
