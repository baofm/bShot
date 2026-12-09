import { loadVerifiedBuild, writeReviewReport, reviewEnvironment } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until } from './lib/webview-test.mjs'
import { verifyProviders } from './lib/translation-provider-test.mjs'
import { prepareTestOcr } from './lib/ocr-test-plugin.mjs'

const build = await loadVerifiedBuild()
const providerChecks = process.argv.includes('--providers')
const offline = process.argv.includes('--offline') || providerChecks
const root = resolve(`artifacts/translation/run-${Date.now()}`), data = join(root, 'data'), records = join(data, 'screenshots')
await mkdir(records, { recursive: true })
await prepareTestOcr(data)
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: '', pinShortcut: '', clipboardShortcut: '', theme: 'light' }))
const fixtureScript = join(root, 'fixture.ps1'), fixture = join(root, 'fixture.png')
await writeFile(fixtureScript, `param([string]$OutputPath)
Add-Type -AssemblyName System.Drawing
$bitmap = New-Object System.Drawing.Bitmap(620,200)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.Clear([System.Drawing.Color]::White)
$font = New-Object System.Drawing.Font('Arial',32)
$graphics.DrawString("Hello world!",$font,[System.Drawing.Brushes]::Black,20,20)
$graphics.DrawString("Good morning.",$font,[System.Drawing.Brushes]::Black,20,100)
$bitmap.Save($OutputPath,[System.Drawing.Imaging.ImageFormat]::Png)
$font.Dispose(); $graphics.Dispose(); $bitmap.Dispose()
`)
const made = spawnSync('powershell.exe', ['-NoProfile', '-File', fixtureScript, '-OutputPath', fixture], { windowsHide: true, encoding: 'utf8' })
assert.equal(made.status, 0, made.stderr)
const png = await readFile(fixture), id = 'a'.repeat(32)
const header = Buffer.from(JSON.stringify({ id, width:620, height:200, updatedAt:Date.now(), document:{version:1, revision:0, objects:[]}, originalBytes:png.length, renderedBytes:png.length, thumbnailBytes:png.length }))
const size = Buffer.alloc(4); size.writeUInt32LE(header.length)
await writeFile(join(records, id + '.bshot'), Buffer.concat([Buffer.from('BTSHOT01'), size, header, png, png, png]))
const report = { build, offline, providerChecks, checks: [] }, pages = []
let host, main, log = ''
const discover = () => targets([data])
const check = name => { report.checks.push(name); console.log('PASS ' + name) }
async function pageFor(kind, exclude = []) {
  const target = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === kind && !exclude.includes(t.id)), kind)
  const page = await connect(target); page.target = target; pages.push(page)
  if (kind !== 'translation') return page
  await until(() => page.evaluate('!!document.querySelector("iframe")'), 'translation plugin shell')
  const child = await connect(await until(async () => {
    try {
    const {root}=await page.send('DOM.getDocument')
    const {nodeId}=await page.send('DOM.querySelector',{nodeId:root.nodeId,selector:'iframe'})
    const {node}=await page.send('DOM.describeNode',{nodeId})
    const frameId=node.frameId
    return (await discover()).find(t => t.type === 'iframe' && t.id === frameId)
    } catch { return false }
  }, 'translation plugin frame'))
  pages.push(child)
  // Evaluate UI in the plugin-owned frame, native commands in its trusted shell.
  return { ...child, target, shell: page, invoke: page.invoke, send: page.send }

}
const key = (page, key, options = {}) => page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({key, ...options})}));true`)
async function click(page, label) {
  await page.evaluate(`(()=>{const b=Array.from(document.querySelectorAll('button')).find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}||b.textContent.trim()===${JSON.stringify(label)});if(!b||b.disabled)throw Error('Unavailable: '+${JSON.stringify(label)});b.click()})()`)
}
const text = page => page.evaluate(`document.querySelector('[aria-label="翻译原文"]').value`)
const result = page => until(() => page.evaluate(`(()=>{const t=document.querySelector('[aria-label="翻译结果"]');return t?.value && t.getAttribute('aria-busy')==='false' && t.value})()`), 'translated result', 40000)
async function original(page, value) {
  await page.evaluate(`(()=>{const t=document.querySelector('[aria-label="翻译原文"]');t.value=${JSON.stringify(value)};t.dispatchEvent(new Event('input',{bubbles:true}))})()`)
}
async function shot(page, name) { const image = await page.send('Page.captureScreenshot',{format:'png'}); await writeFile(join(root, name + '.png'), Buffer.from(image.data,'base64')) }
async function close(page) { await key(page,'Escape'); await until(async () => !(await discover()).some(t => t.id === page.target.id), 'window closed') }
try {
  host = spawn(build.executable, [], { windowsHide:true, env:reviewEnvironment(data, join(data,'webview'), offline ? {HTTPS_PROXY:'http://127.0.0.1:1', ALL_PROXY:'http://127.0.0.1:1', NO_PROXY:''} : {}), stdio:['ignore','pipe','pipe'] })
  host.stdout.on('data', b => log += b); host.stderr.on('data', b => log += b)
  main = await connect(await until(async () => (await discover()).find(t => t.url === 'http://tauri.localhost/'), 'main')); pages.push(main)
  await until(() => main.evaluate('!!document.querySelector(".home")'), 'main ready')
  await assert.rejects(main.invoke('translate_text',{text:'Hello',source:'auto',target:'zh-CN'}))
  await assert.rejects(main.invoke('translation_source'))
  await main.invoke('app_action',{action:'history'})
  const history = await pageFor('screenshot-history')
  await history.invoke('screenshot_history_action',{action:'edit',id})
  const editor = await pageFor('screenshot-editor')
  await until(() => editor.evaluate('!!document.querySelector("button[aria-label=翻译]")'), 'editor translate button')
  const before = (await editor.invoke('get_screenshot_editor')).document
  await click(editor,'翻译')
  const translation = await pageFor('translation')
  await until(() => text(translation).catch(() => ''), 'local OCR', 60000)
  assert.match(await text(translation), /Hello\s*world/i)
  assert.match(await text(translation), /Good\s*morning/i)
  assert.equal(await translation.evaluate('document.querySelector("select[aria-label=目标语言]").value'), 'zh-CN')
  assert.deepEqual((await editor.invoke('get_screenshot_editor')).document, before)
  check('编辑栏复用本地 OCR，翻译窗口获得两行原文，默认自动检测 / 简体中文，不改动图片文档；权限隔离有效')
  if (providerChecks) {
    await verifyProviders({main,editor,translation,data,pageFor,click,shot,close,check})
  } else if (offline) {
    await until(() => translation.evaluate('document.querySelector(".status.failure")?.textContent.includes("网络或系统代理")'), 'network error', 35000)
    assert.equal(await translation.evaluate('document.querySelector("[aria-label=翻译结果]").value'), '')
    assert.match(await text(translation), /Hello/)
    await click(translation,'重试翻译')
    await until(() => translation.evaluate('document.querySelector(".status.failure")?.textContent.includes("网络或系统代理")'), 'retry network error', 35000)
    await shot(translation,'offline-error')
    check('真实不可达代理：显示连接失败，保留原文、空译文，可重试')
    await close(translation)
  } else {
    const chinese = await result(translation)
    assert.match(chinese, /你好|世界/); assert.match(chinese, /早上好|早安/)
    report.googleLive = {source:await text(translation), result:chinese}
    await shot(translation,'google-result')
    await translation.shell.evaluate("window.__copied='';window.__copyFetch=window.fetch.bind(window);window.fetch=(url,...args)=>{if(!String(url).endsWith('/copy_translation'))return window.__copyFetch(url,...args);window.__copied=JSON.parse(args[0].body).text;return Promise.resolve(new Response('null',{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}}));};true")
    await click(translation,'复制译文')
    await until(()=>translation.shell.evaluate('window.__copied'), 'copy bridge'); assert.equal(await translation.shell.evaluate('window.__copied'), chinese)
    check('实际 Google 请求通过系统代理返回中文多行译文；复制按钮传入完整译文（剪贴板写入已隔离）')
    await original(translation,' \n ')
    assert.equal(await translation.evaluate('document.querySelector("[aria-label=翻译结果]").value'),'')
    assert.ok(await translation.evaluate('Array.from(document.querySelectorAll("footer button")).filter(b=>!b.hidden).every(b=>b.disabled)'))
    await original(translation,'中🐈'.repeat(2501))
    assert.match(await translation.evaluate('document.querySelector(".status").textContent'),/5000/)
    await assert.rejects(translation.invoke('translate_text',{text:'x'.repeat(5001),source:'auto',target:'en'}),/5000/)
    await assert.rejects(translation.invoke('translate_text',{text:'Hello',source:'auto',target:'bogus'}),/语言/)
    check('修改原文清除旧结果，空白 / 超长文本阻止提交，后端独立验证长度与语言')
    await original(translation,'Good morning!')
    await translation.shell.evaluate("window.__nativeFetch=window.fetch.bind(window);window.fetch=(url,...args)=>String(url).endsWith('/translate_text')?Promise.resolve(new Response(JSON.stringify('模拟网络失败'),{headers:{'Content-Type':'application/json','Tauri-Response':'error'}})):window.__nativeFetch(url,...args);true")
    await click(translation,'翻译')
    await until(() => translation.evaluate('document.querySelector(".status.failure")?.textContent.includes("模拟网络失败")'), 'simulated failure')
    await translation.shell.evaluate('window.fetch=window.__nativeFetch;true')
    await click(translation,'重试翻译'); assert.match(await result(translation),/早上好|早安/)
    await translation.evaluate("(()=>{const s=document.querySelector('select[aria-label=目标语言]');s.value='ja';s.dispatchEvent(new Event('change',{bubbles:true}))})()")
    assert.match(await result(translation),/[\u3040-\u30ff]/)
    await shot(translation,'japanese-result')
    check('模拟失败后重试恢复真实 Google 翻译，切换目标语言自动重译')
    await click(editor,'贴图')
    const pin = await pageFor('image')
    await until(() => pin.evaluate('document.querySelectorAll(".pin-text-line").length===2'), 'pin text detection', 60000)
    const glyphs = await pin.invoke('recognize_pin_text'), selected = glyphs[0].map(g => g.text).join('')
    const bounds = await pin.evaluate('(()=>{const r=document.querySelector(".pin-text-line").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()')
    for (const [type, x] of [['mousePressed',bounds.x+1],['mouseMoved',bounds.x+bounds.width-1],['mouseReleased',bounds.x+bounds.width-1]]) {
      await pin.send('Input.dispatchMouseEvent',{type,x,y:bounds.y+bounds.height/2,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
    }
    const menu = await pageFor('pin-toolbar')
    await until(() => menu.evaluate('!!document.querySelector("[aria-label=划词菜单]")'), 'selection menu')
    await shot(menu,'selection-menu')
    await click(menu,'翻译')
    const selection = await pageFor('translation',[translation.target.id])
    await result(selection)
    assert.equal(await text(selection),selected)
    assert.equal(await selection.evaluate('document.querySelector("select[aria-label=目标语言]").value'),'ja')
    assert.equal(await text(translation),'Good morning!')
    await assert.rejects(pin.invoke('translate_text',{text:'Hello',source:'auto',target:'en'}))
    await close(selection)
    check('真实鼠标划词菜单仅翻译第一行，目标语言跨窗口记忆，多个翻译窗口互不覆盖')
    await key(pin,' ')
    await until(() => menu.evaluate('!!document.querySelector("button[aria-label=翻译]")'), 'pin editor toolbar')
    const pinBefore = (await pin.invoke('get_screenshot_editor')).document
    await click(menu,'翻译')
    const pinTranslation = await pageFor('translation',[translation.target.id])
    await result(pinTranslation)
    assert.match(await text(pinTranslation),/Good\s*morning/i)
    assert.deepEqual((await pin.invoke('get_screenshot_editor')).document,pinBefore)
    await pinTranslation.evaluate("document.documentElement.dataset.theme='dark';true")
    await shot(pinTranslation,'pin-editor-dark')
    await close(pinTranslation); await close(translation)
    check('贴图编辑栏完整图片翻译，文档保持不变；深色窗口和 Esc 关闭正常')
  }
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error)
  for (const page of pages.filter(p=>p.socket.readyState===1)) {
    const ui = await page.evaluate('({url:location.href,text:document.body.innerText})').catch(() => null)
    if (ui) (report.failureUi ??= []).push(ui)
  }
} finally {
  if (host?.exitCode === null) {
    await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(() => {})
    await until(() => host.exitCode !== null,'exit',5000).catch(() => host.kill())
  }
  pages.forEach(page => page.socket.close())
  await writeReviewReport(root, report)
  await writeFile(join(root,'app.log'),log)
  console.log('Report: ' + join(root,'report.json'))
}
