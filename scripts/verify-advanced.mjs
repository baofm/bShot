import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until, pause } from './lib/webview-test.mjs'

const directory = resolve(process.argv[2] || 'artifacts/debug-test')
const build = await loadVerifiedBuild(join(directory, 'build.json'))
assert.match(build.identifier, /^dev\.baofm\.bshot\.review$/)
const executable = build.executable
const root = resolve(`artifacts/advanced/run-${Date.now()}`), data = join(root, 'data'), backdropDirectory = join(root, 'backdrop'), clipboardDirectory = join(root, 'clipboard')
await mkdir(data, { recursive: true }); await mkdir(clipboardDirectory)
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'Ctrl+Alt+Shift+F10',pinShortcut:'Ctrl+Alt+Shift+F11',clipboardShortcut:'Ctrl+Alt+Shift+F12',confirmPinClose:false}))
const dirs = [data, join(process.env.LOCALAPPDATA, build.identifier)]
const report = { build, checks: [], captures: [] }, pages = []
let host, backdrop, receiver, main, serial = 0, log = ''
const discover = () => targets(dirs)
const powershell = (file, args) => spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts', file), ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
async function clipboard(op, text) {
  const id = String(++serial)
  await writeFile(join(clipboardDirectory, `command-${id}.json`), JSON.stringify({ id, op, text }))
  const response = await until(async () => { try { return JSON.parse(await readFile(join(clipboardDirectory, `response-${id}.json`), 'utf8')) } catch (error) { if (error.code === 'ENOENT') return false; throw error } }, op)
  if (response.error) throw Error(response.error)
  return response.value
}
async function pageFor(kind, exclude = []) {
  const target = await until(async () => (await discover()).find(target => new URL(target.url).searchParams.get('window') === kind && !exclude.includes(target.id)), kind)
  const page = await connect(target); pages.push(page); page.target = target
  return page
}
async function shot(page, name) {
  const capture = await page.send('Page.captureScreenshot', { format: 'png' })
  const path = join(root, name + '.png'); await writeFile(path, Buffer.from(capture.data, 'base64')); report.captures.push(path)
}
const check = name => { console.log('PASS ' + name); report.checks.push(name) }
const click = (page, text) => page.evaluate(`(()=>{const button=Array.from(document.querySelectorAll('button')).find(b=>(b.textContent.trim()===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)}));if(!button||button.disabled)throw Error('button unavailable: '+${JSON.stringify(text)});button.click();return true})()`)
async function selectFile(title, path) {
  await until(() => {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/window-test-native.ps1'), '-ProcessId', String(host.pid), '-Action', 'select-file', '-DialogTitle', title, '-FilePath', path], { windowsHide: true, encoding: 'utf8', timeout: 10000 })
    if (result.status === 2) return false
    assert.equal(result.status, 0, result.stderr || result.stdout)
    return true
  }, title)
}
async function begin(mode = 'screenshot') {
  await until(() => main.evaluate('!window.__captureRun || !!window.__capture'), 'previous capture returned')
  if(fixtureInfo)await fixtureCommand('activate')
  await main.evaluate(`(()=>{const run=window.__captureRun=crypto.randomUUID();window.__capture=null;window.__TAURI_INTERNALS__.invoke('app_action',{action:${JSON.stringify(mode)}}).then(value=>{if(window.__captureRun===run)window.__capture={value}}).catch(error=>{if(window.__captureRun===run)window.__capture={error:String(error?.message ?? error)}});return true})()`)
  const page = await pageFor(mode === 'color' ? 'screen' : 'frozen-screen')
  await until(() => page.evaluate(mode === 'color' ? '!!document.querySelector(".screen-overlay")' : 'document.querySelector(".frozen-overlay")?.dataset.ready === "true"'), 'selection ready')
  return page
}
async function pointer(page, selector, from, to, modifiers = 0) {
  const box = await page.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x,y:r.y}})()`)
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x + from[0], y: box.y + from[1], button: 'left', clickCount: 1, modifiers })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x + to[0], y: box.y + to[1], button: 'left', buttons: 1, modifiers })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x + to[0], y: box.y + to[1], button: 'left', clickCount: 1, modifiers })
}
async function readyEditor(page) { await until(() => page.evaluate('!!document.querySelector(".annotation-done")&&!document.querySelector(".annotation-done").disabled'), 'editor ready') }
async function launch() {
  host = spawn(executable, [], { windowsHide: true, env: reviewEnvironment(data, join(data,'webview')), stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', b => log += b); host.stderr.on('data', b => log += b)
  main = await connect(await until(async () => (await discover()).find(target => target.url === 'http://tauri.localhost/'), 'main'))
  pages.push(main)
  await until(() => main.evaluate('!!document.querySelector(".home")'), 'main ready')


}

const key = (page, key, options = {}) => page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key, ...options })}));true`)
const right = page => page.evaluate("document.querySelector('.frozen-overlay').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));true")
const selectionRect = page => page.evaluate("(()=>{const r=document.querySelector('.frozen-rect').getBoundingClientRect();return {x:Math.round(r.x*devicePixelRatio),y:Math.round(r.y*devicePixelRatio),width:Math.round(r.width*devicePixelRatio),height:Math.round(r.height*devicePixelRatio)}})()")
const canvasData = page => page.evaluate("document.querySelector('.annotation-surface canvas').toDataURL()")
async function finished() {
  await until(async () => !(await discover()).some(t => new URL(t.url).searchParams.get('window') === 'frozen-screen'), 'all capture windows closed')
  const result = await until(() => main.evaluate('window.__capture'), 'capture returned')
  assert.ok(!result.error, result.error)
  assert.equal(result.value.kind, 'completed')
}

const fixtureDirectory=join(root,'fixture')
let fixture,fixtureInfo,fixtureSerial=0
async function fixtureCommand(op,args={}){
  const id=++fixtureSerial;await writeFile(join(fixtureDirectory,'command.json'),JSON.stringify({id,op,...args}))
  return until(async()=>{try{const value=JSON.parse(await readFile(join(fixtureDirectory,'response.json'),'utf8'));return value.id===id&&value}catch{return false}},op)
}
const native=(file,args)=>{const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts',file),...args],{windowsHide:true,encoding:'utf8',timeout:15000});assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout}
async function geometry(){const windows=[JSON.parse(native('window-test-native.ps1',['-ProcessId',String(host.pid),'-Action','list']))].flat();const w=windows.find(w=>w.Title==='bShot 屏幕选择');return {...w,...JSON.parse(native('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(w.Handle),'-Action','geometry']))}}
async function cancelPage(page){await key(page,'Escape');await until(async()=>!(await discover()).some(t=>t.url.includes('window=frozen-screen')),'capture cancelled')}
async function selectPhysical(page,rect){
  const meta=await page.invoke('get_frozen_screen_info',{id:new URL(page.target.url).searchParams.get('request')})
  await pointer(page,'.frozen-overlay',[(rect[0]-meta.origin[0])/meta.scale,(rect[1]-meta.origin[1])/meta.scale],[(rect[0]+rect[2]-meta.origin[0])/meta.scale,(rect[1]+rect[3]-meta.origin[1])/meta.scale]);await readyEditor(page)
}
async function finishLong(page,expectedWidth,expectedHeight,reference){
  const existing=(await discover()).filter(t=>t.url.includes('window=screenshot-editor')).map(t=>t.id)
  await page.evaluate("document.querySelector('.scroll-finish').click();true");await finished()
  const editor=await pageFor('screenshot-editor',existing);await readyEditor(editor)
  const info=await editor.invoke('get_screenshot_editor');assert.deepEqual([info.width,info.height],[expectedWidth,expectedHeight])
  const base64=(await readFile(join(fixtureDirectory,reference))).toString('base64')
  const equal=await editor.evaluate(`(async()=>{const actual=document.querySelector('.annotation-surface canvas');const img=new Image();img.src='data:image/png;base64,${base64}';await img.decode();const expected=document.createElement('canvas');expected.width=${expectedWidth};expected.height=${expectedHeight};expected.getContext('2d').drawImage(img,0,0);const a=actual.getContext('2d').getImageData(0,0,actual.width,actual.height).data,b=expected.getContext('2d').getImageData(0,0,expected.width,expected.height).data;let differences=0;for(let i=0;i<a.length;i++)if(a[i]!==b[i])differences++;return {differences,length:a.length}})()`)
  assert.equal(equal.differences,0,JSON.stringify(equal));await shot(editor,reference.replace('.png','')+'-stitched')
  if (!report.editorNavigation) {
    const original = await canvasData(editor)
    const anchor = await editor.evaluate("(()=>{const r=document.querySelector('.shot-workspace').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()")
    const oldWidth = await editor.evaluate("document.querySelector('.annotation-surface').getBoundingClientRect().width")
    await editor.send('Input.dispatchMouseEvent',{type:'mouseWheel',...anchor,deltaX:0,deltaY:-120})
    await until(()=>editor.evaluate(`document.querySelector('.annotation-surface').getBoundingClientRect().width>${oldWidth}`),'plain wheel zooms editor')
    await editor.evaluate("(()=>{const input=document.querySelector('input[aria-label=画布缩放]');input.value=2;input.dispatchEvent(new Event('input',{bubbles:true}));return true})()")
    await until(()=>editor.evaluate(`document.querySelector('.annotation-surface').getBoundingClientRect().width===${expectedWidth*2}`),'editor zoom 200%')
    await key(editor,' ',{code:'Space'});await until(()=>editor.evaluate("document.querySelector('.shot-workspace').dataset.pan==='true'"),'space enables pan')
    await editor.evaluate("document.querySelector('.shot-workspace').scrollTop=100;true")
    await pointer(editor,'.shot-workspace',[200,200],[200,100])
    assert.ok(await editor.evaluate("document.querySelector('.shot-workspace').scrollTop>=190"),'drag scrolls long image')
    await key(editor,' ',{code:'Space'});assert.equal(await editor.evaluate("document.querySelector('.shot-workspace').dataset.pan"),'false')
    assert.equal(await canvasData(editor),original,'zoom and pan preserve full-resolution pixels')
    await click(editor,'适合窗口')
    await shot(editor,'long-editor-navigation');report.editorNavigation=true
    check('长图编辑单滚轮缩放、空格切换拖动，平移浏览后画布原始像素保持一致')
  }
  await click(editor,'完成截图');await until(()=>editor.evaluate('document.querySelector(".shot-message").textContent.includes("已复制图片")'),'long clipboard')
  const clip=await clipboard('checkClipboard');assert.deepEqual([clip.imageWidth,clip.imageHeight],[expectedWidth,expectedHeight])
  await key(editor,'Escape');await until(async()=>!(await discover()).some(t=>t.id===editor.target.id),'editor closed')
}
async function previewMetrics(page,width,height,previous=''){
  const value=await until(()=>page.evaluate(`(()=>{const img=document.querySelector('.scroll-preview img');if(!img?.naturalWidth||img.src===${JSON.stringify(previous)})return false;const r=img.getBoundingClientRect();return {width:img.naturalWidth,height:img.naturalHeight,renderedWidth:r.width,renderedHeight:r.height,src:img.src}})()`),'decoded preview')
  const {src,...dimensions}=value
  ;(report.previews??=[]).push({source:[width,height],...dimensions})
  assert.ok(Math.abs(value.width/value.height-width/height)<2/value.height,'encoded preview must preserve aspect ratio: '+JSON.stringify(dimensions))
  assert.ok(Math.abs(value.renderedWidth/value.renderedHeight-width/height)<2/value.height,'rendered preview must preserve aspect ratio')
  assert.ok(value.width<=width&&value.height<=height,'preview must not upscale')
  return src
}
try {
  receiver=powershell('desktop-test-receiver.ps1',['-Directory',clipboardDirectory]);receiver.stderr.on('data',b=>log+=b)
  await until(async()=>{try{return await readFile(join(clipboardDirectory,'ready.json'),'utf8')}catch{return false}},'clipboard backup')
  backdrop=powershell('screen-selection-native.ps1',['-Action','backdrop','-OutputDirectory',backdropDirectory]);backdrop.stderr.on('data',b=>log+=b)
  report.monitors=await until(async()=>{try{return JSON.parse(await readFile(join(backdropDirectory,'ready.json'),'utf8'))}catch{return false}},'monitors')
  await launch()
  let page=await begin(),meta=await page.invoke('get_frozen_screen_info',{id:new URL(page.target.url).searchParams.get('request')})
  assert.equal((await discover()).filter(t=>t.url.includes('window=frozen-screen')).length,1)
  assert.equal(meta.displays.length,report.monitors.length)
  const frameRequest=new URL(page.target.url).searchParams.get('request')
  await assert.rejects(main.invoke('read_frozen_screen',{id:frameRequest}))
  await assert.rejects(page.invoke('read_frozen_screen',{id:'missing'}))
  await assert.rejects(main.invoke('read_frozen_screen',{id:frameRequest,shared:true}))
  await assert.rejects(page.invoke('read_frozen_screen',{id:'missing',shared:true}))
  const rawPixels=await page.evaluate(`(async()=>{const bytes=await window.__TAURI_INTERNALS__.invoke('read_frozen_screen',{id:${JSON.stringify(frameRequest)}});const canvas=document.querySelector('.frozen-background');const displayed=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data,raw=new Uint8Array(bytes);let differences=0;for(let i=0;i<raw.length;i++)if(raw[i]!==displayed[i])differences++;return {length:raw.length,displayed:displayed.length,differences}})()`)
  assert.deepEqual(rawPixels,{length:meta.width*meta.height*4,displayed:meta.width*meta.height*4,differences:0})
  check('冻结桌面 RGBA 与前端画布逐字节一致，错误会话和非截图窗口不能读取像素')
  const first=report.monitors[0],second=report.monitors[1]
  assert.equal(second.x,first.x+first.width,'fixture requires adjacent monitors')
  const y=Math.max(first.y,second.y)+300,startX=second.x-120
  let overlay=await geometry()
  native('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(overlay.Handle),'-Action','drag','-X',String((startX-overlay.x)/overlay.scale),'-Y',String((y-overlay.y)/overlay.scale),'-DeltaX','260','-DeltaY','160'])
  await readyEditor(page)
  assert.deepEqual(await selectionRect(page),{x:startX-meta.origin[0],y:y-meta.origin[1],width:260,height:160})
  const pixels=await page.evaluate("[10,250].map(x=>Array.from(document.querySelector('.annotation-surface canvas').getContext('2d').getImageData(x,70,1,1).data).slice(0,3))")
  assert.deepEqual(pixels,[[200,80,40],[40,100,200]])
  await shot(page,'cross-monitor');await key(page,'Enter');await finished()
  const copied=await clipboard('checkClipboard');assert.deepEqual([copied.imageWidth,copied.imageHeight],[260+2*meta.borderWidth,160+2*meta.borderWidth])
  check('混合 DPI 双屏只创建一个覆盖窗口，原生鼠标跨屏单选 260×160，输出尺寸匹配边框设置，接缝两侧像素准确')
  page=await begin();await pointer(page,'.frozen-overlay',[(startX+260-meta.origin[0])/meta.scale,(y+160-meta.origin[1])/meta.scale],[(startX-meta.origin[0])/meta.scale,(y-meta.origin[1])/meta.scale]);await readyEditor(page)
  assert.equal((await selectionRect(page)).width,260)
  await right(page);await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:(second.x+500-meta.origin[0])/meta.scale,y:(second.y+300-meta.origin[1])/meta.scale})
  await key(page,'a',{ctrlKey:true});assert.deepEqual(await selectionRect(page),{x:second.x-meta.origin[0],y:second.y-meta.origin[1],width:second.width,height:second.height})
  await key(page,'a',{ctrlKey:true});assert.deepEqual(await selectionRect(page),{x:0,y:0,width:meta.width,height:meta.height});await cancelPage(page)
  check('反向跨屏框选正确；Ctrl+A 当前屏，再按选择整个虚拟桌面')

  fixture=powershell('screenshot-advanced-native.ps1',['-Directory',fixtureDirectory]);fixture.stderr.on('data',b=>log+=b)
  fixtureInfo=await until(async()=>{try{return JSON.parse(await readFile(join(fixtureDirectory,'ready.json'),'utf8'))}catch{return false}},'UIA and scrolling fixture')
  page=await begin();const request=new URL(page.target.url).searchParams.get('request'),button=fixtureInfo.button
  const bx=button[0]+button[2]/2,by=button[1]+button[3]/2
  const candidates=await page.invoke('detect_screenshot_control',{id:request,point:[Math.round(bx),Math.round(by)]});report.controlCandidates=candidates
  assert.ok(candidates.some(r=>Math.abs(r[0]-button[0])<=3&&Math.abs(r[2]-button[2])<=6),JSON.stringify({button,candidates}))
  await assert.rejects(main.invoke('detect_screenshot_control',{id:request,point:[Math.round(bx),Math.round(by)]}))
  await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:(bx-meta.origin[0])/meta.scale,y:(by-meta.origin[1])/meta.scale})
  await until(async()=>Math.abs((await selectionRect(page)).width-button[2])<=6,'hover button snapping')
  await shot(page,'control-snapping')
  await page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:(bx-meta.origin[0])/meta.scale,y:(by-meta.origin[1])/meta.scale,deltaY:-120,deltaX:0})
  assert.ok((await selectionRect(page)).width>button[2])
  await cancelPage(page)
  check('真实 WinForms 按钮通过 UI Automation 吸附，滚轮扩大到父控件，非截图窗口无法查询')

  page=await begin();await selectPhysical(page,fixtureInfo.viewport);await click(page,'长截图')
  await until(()=>page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'),'vertical long capture ready')
  let previewSource=await previewMetrics(page,600,400)
  const layout=await page.evaluate("(()=>{const box=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};return {toolbar:box('.scroll-toolbar'),preview:box('.scroll-preview'),selection:box('.frozen-rect')}})()")
  assert.ok(layout.toolbar.height<60,'compact single-row toolbar')
  assert.ok(layout.preview.x>=layout.selection.x+layout.selection.width||layout.preview.x+layout.preview.width<=layout.selection.x,'separate preview beside selection')
  await shot(page,'long-default-layout')
  await pointer(page,'.scroll-grip',[8,15],[8,15-180])
  overlay=await geometry()
  const trimButton=await page.evaluate("(()=>{const r=document.querySelector('button[aria-label=裁剪长截图]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()")
  native('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(overlay.Handle),'-Action','click','-X',String(trimButton.x),'-Y',String(trimButton.y)])
  await until(()=>page.evaluate("document.querySelector('button[aria-label=裁剪长截图]').getAttribute('aria-expanded')==='true'"),'native click on moved toolbar')
  const trimMenu=await page.evaluate("(()=>{const r=document.querySelector('.scroll-popup button').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()")
  native('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(overlay.Handle),'-Action','click','-X',String(trimMenu.x),'-Y',String(trimMenu.y)])
  await until(()=>page.evaluate("!document.querySelector('.scroll-popup')&&!document.querySelector('.scroll-finish').disabled"),'native click on trim submenu')
  previewSource=await previewMetrics(page,600,400,previewSource)
  await shot(page,'long-compact-controls')
  check('选区旁独立等比预览、单行工具栏；拖动工具栏后原生鼠标仍可点击裁剪菜单及子项')
  for(const offset of [140,280,420]){
    const started=performance.now()
    await fixtureCommand('scroll',{offset})
    await until(()=>page.evaluate(`document.querySelector('.scroll-size')?.textContent==='600 × ${400+offset} px'`),'append offset '+offset)
    previewSource=await previewMetrics(page,600,400+offset,previewSource)
    ;(report.scrollLatencyMs??=[]).push(Math.round(performance.now()-started))
  }
  await fixtureCommand('scroll',{offset:1100});await until(()=>page.evaluate('document.querySelector(".scroll-panel p").textContent.includes("重叠不足")'),'reject no overlap')
  assert.equal(await page.evaluate('document.querySelector(".scroll-size").textContent'),'600 × 820 px')
  await fixtureCommand('scroll',{offset:420});await until(()=>page.evaluate('document.querySelector(".scroll-status").title.includes("画面未变化")'),'recover previous frame')
  await shot(page,'long-preview')
  await finishLong(page,600,820,'vertical.png')
  check('纵向长截图逐帧拼接 600×820，全部像素与原始长图一致，完成后编辑并复制')

  await fixtureCommand('reset',{horizontal:true});page=await begin();await selectPhysical(page,fixtureInfo.viewport);await click(page,'更多操作');await click(page,'横向长截图')
  await until(()=>page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'),'horizontal long capture ready')
  const horizontalPreview=await previewMetrics(page,600,400)
  for(const offset of [140,280]){await fixtureCommand('scroll',{offset});await until(()=>page.evaluate(`document.querySelector('.scroll-size')?.textContent==='${600+offset} × 400 px'`),'horizontal append')}
  await until(()=>page.evaluate('document.querySelector(".scroll-preview img").naturalWidth===616'),'horizontal preview catches up')
  await previewMetrics(page,880,400,horizontalPreview)
  await finishLong(page,880,400,'horizontal.png')
  check('横向长截图 880×400 全部像素与原图一致，旋转拼接不改变输出方向')

  await fixtureCommand('reset',{horizontal:false});await fixtureCommand('scroll',{offset:420})
  page=await begin();await selectPhysical(page,fixtureInfo.viewport);await click(page,'长截图')
  await until(()=>page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'),'upward capture ready')
  for(const offset of [280,140]){
    await fixtureCommand('scroll',{offset});await until(()=>page.evaluate(`document.querySelector('.scroll-size').textContent==='600 × ${820-offset} px'`),'prepend upward '+offset)
  }
  await until(()=>page.evaluate('document.querySelector("button[aria-label=切换自动滚动方向]").dataset.direction==="向上"'),'manual upward sets automatic direction')
  await key(page,'a');await fixtureCommand('cursor')
  await until(()=>page.evaluate('document.querySelector(".scroll-size").textContent==="600 × 820 px"&&document.querySelector(".scroll-panel").dataset.automatic==="false"'),'automatic upward reaches beginning',30000)
  await until(()=>page.evaluate('parseFloat(document.querySelector(".scroll-viewport").style.top)===0'),'prepended viewport at top')
  await finishLong(page,600,820,'vertical.png')
  check('从页面中部向上手动拼接，自动滚动沿向上方向继续到顶部，预览绿框和输出逐像素正确')

  await fixtureCommand('reset',{horizontal:true});await fixtureCommand('scroll',{offset:280})
  page=await begin();await selectPhysical(page,fixtureInfo.viewport);await click(page,'更多操作');await click(page,'横向长截图')
  await until(()=>page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'),'leftward capture ready')
  for(const [offset,width] of [[140,740],[0,880],[140,880],[280,880],[420,1020]]){
    await fixtureCommand('scroll',{offset});await until(()=>page.evaluate(`document.querySelector('.scroll-size').textContent==='${width} × 400 px'&&Math.abs(parseFloat(document.querySelector('.scroll-viewport')?.style.left)-${100*(offset-(offset===140&&width===740?140:0))/width})<.1`),'bidirectional horizontal '+offset)
  }
  await finishLong(page,1020,400,'horizontal.png')
  check('横向先向左扩展再向右继续，已拼接区域不重复，1020×400 输出像素一致')

  await fixtureCommand('reset',{horizontal:false});page=await begin();await selectPhysical(page,fixtureInfo.viewport);await click(page,'长截图')
  await until(()=>page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'),'automatic capture ready')
  await page.evaluate("document.querySelector('.scroll-auto').click();true")
  await pause(700)
  assert.equal(await page.evaluate('document.querySelector(".scroll-auto").getAttribute("aria-pressed")'),'true','auto remains armed outside target')
  await fixtureCommand('cursor')
  await until(()=>page.evaluate('Number(document.querySelector(".scroll-panel").dataset.frames)>=3'),'native automatic scrolling',30000)
  await page.evaluate("document.querySelector('.scroll-auto').click();true")
  overlay=await geometry()
  native('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(overlay.Handle),'-Action','focus'])
  native('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(overlay.Handle),'-Action','click','-X',String((fixtureInfo.viewport[0]+100-overlay.x)/overlay.scale),'-Y',String((fixtureInfo.viewport[1]+100-overlay.y)/overlay.scale)])
  native('window-input-native.ps1',['-ProcessId',String(fixture.pid),'-WindowHandle',String(fixtureInfo.handle),'-Action','keys','-Keys','A'])
  await until(()=>page.evaluate('document.querySelector(".scroll-auto").getAttribute("aria-pressed")==="true"'),'global A starts auto scroll')
  native('window-input-native.ps1',['-ProcessId',String(fixture.pid),'-WindowHandle',String(fixtureInfo.handle),'-Action','keys','-Keys','A'])
  await until(()=>page.evaluate('document.querySelector(".scroll-auto").getAttribute("aria-pressed")==="false"'),'global A stops auto scroll')
  native('window-input-native.ps1',['-ProcessId',String(fixture.pid),'-WindowHandle',String(fixtureInfo.handle),'-Action','keys','-Keys','ESC'])
  await until(async()=>!(await discover()).some(t=>t.url.includes('window=frozen-screen')),'long capture cancelled')
  assert.equal((await until(()=>main.evaluate('window.__capture'),'cancel result')).value.kind,'cancelled')
  check('自动滚动向真实目标窗口发送滚轮输入并产生多帧；目标窗口获得焦点时原生 Esc 仍回收长截图会话')
  await fixtureCommand('reset',{horizontal:false,document:true,delayed:true});page=await begin();await selectPhysical(page,fixtureInfo.viewport)
  const retryId=new URL(page.target.url).searchParams.get('request')
  const retryMeta=await page.invoke('get_frozen_screen_info',{id:retryId})
  const retryRect=[fixtureInfo.viewport[0]-retryMeta.origin[0],fixtureInfo.viewport[1]-retryMeta.origin[1],600,400]
  await assert.rejects(page.invoke('screenshot_scroll',{id:retryId,action:'start',rectangle:retryRect,panel:[-1,0,300,500]}))
  await click(page,'长截图');await until(()=>page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'),'retry after invalid start')
  await previewMetrics(page,600,400)
  await key(page,'a');await fixtureCommand('cursor')
  await until(()=>page.evaluate('Number(document.querySelector(".scroll-panel").dataset.frames)>=4&&document.querySelector(".scroll-panel").dataset.automatic==="true"'),'delayed document automatic scrolling survives transient frames',30000)
  await click(page,'暂停或继续采集');await pause(600)
  const documentSize=await page.evaluate(String.raw`document.querySelector('.scroll-size').textContent.match(/\d+/g).map(Number)`)
  await previewMetrics(page,...documentSize)
  await finishLong(page,...documentSize,'vertical.png')
  check('启动失败后可重试；稀疏文字页延迟 220ms 刷新且短暂空白，自动滚动保持运行、输出逐像素一致')
  await fixtureCommand('reset',{horizontal:false});page=await begin();await selectPhysical(page,fixtureInfo.viewport);await click(page,'长截图')
  await until(()=>page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'),'trim capture ready')
  for(const offset of [140,280,420]){await fixtureCommand('scroll',{offset});await until(()=>page.evaluate(`document.querySelector('.scroll-size').textContent==='600 × ${400+offset} px'`),'trim fixture step')}
  await fixtureCommand('scroll',{offset:280});await until(()=>page.evaluate('Math.abs(parseFloat(document.querySelector(".scroll-viewport").style.top)-100*280/820)<.01'),'green viewport tracks reverse scrolling')
  await key(page,'k');await until(()=>page.evaluate('document.querySelector(".scroll-size").textContent==="600 × 680 px"'),'trim bottom');await until(()=>page.evaluate('!document.querySelector("button[aria-label=裁剪长截图]").disabled'),'trim bottom ready')
  await key(page,'j');await until(()=>page.evaluate('document.querySelector(".scroll-size").textContent==="600 × 400 px"'),'trim top');await until(()=>page.evaluate('!document.querySelector("button[aria-label=裁剪长截图]").disabled'),'trim top ready')
  await click(page,'暂停或继续采集');await until(()=>page.evaluate('document.querySelector(".scroll-panel").dataset.paused==="true"'),'pause')
  await fixtureCommand('scroll',{offset:420});await pause(700);assert.equal(await page.evaluate('document.querySelector(".scroll-size").textContent'),'600 × 400 px')
  await click(page,'暂停或继续采集');await until(()=>page.evaluate('document.querySelector(".scroll-size").textContent==="600 × 540 px"'),'resume')
  await click(page,'长截图更多操作');await click(page,'重新截取')
  // Confirm through the explicit restart prompt.
  await page.evaluate("document.querySelector('.scroll-restart button').click();true")
  await until(()=>page.evaluate('document.querySelector(".scroll-size").textContent==="600 × 400 px"'),'restart resets only accumulated image');await until(()=>page.evaluate('!document.querySelector(".scroll-finish").disabled'),'restart complete')
  await key(page,'s',{ctrlKey:true})
  const dialog=await until(()=>[JSON.parse(native('window-test-native.ps1',['-ProcessId',String(host.pid),'-Action','list']))].flat().find(w=>w.Title==='保存截图'&&w.Visible),'long save dialog')
  native('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(dialog.Handle),'-Action','keys','-Keys','ESC'])
  await until(()=>page.evaluate('!document.querySelector(".scroll-finish").disabled'),'save cancellation keeps long capture')
  assert.equal(await page.evaluate('document.querySelector(".scroll-size").textContent'),'600 × 400 px')
  await click(page,'长截图方向');await click(page,'横向')
  await until(()=>page.evaluate("!!document.querySelector('.scroll-restart')"),'axis change requests restart')
  await click(page,'保留');assert.equal(await page.evaluate("document.querySelector('.scroll-panel').dataset.horizontal"),'false')
  await click(page,'长截图方向');await click(page,'横向')
  await page.evaluate("document.querySelector('.scroll-restart button').click();true")
  await until(()=>page.evaluate("document.querySelector('.scroll-panel').dataset.horizontal==='true'&&!document.querySelector('.scroll-finish').disabled"),'axis restart switches capture')
  await previewMetrics(page,600,400)
  await key(page,'Enter');await finished();const trimmed=await clipboard('checkClipboard');assert.deepEqual([trimmed.imageWidth,trimmed.imageHeight],[600,400])
  check('预览绿框跟随回滚，J/K 首尾裁剪、工具栏暂停继续、重截和 Enter 直接复制均正确')

  await fixtureCommand('reset',{horizontal:false});page=await begin();await selectPhysical(page,fixtureInfo.viewport);await click(page,'长截图')
  await until(()=>page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'),'long pin capture ready')
  for(const offset of [140,280,420,560,700,840,980,1120]){await fixtureCommand('scroll',{offset});await until(()=>page.evaluate(`document.querySelector('.scroll-size').textContent==='600 × ${400+offset} px'`),'long pin step')}
  await click(page,'长截图贴图');await finished()
  const pin=await pageFor('image');await until(()=>pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'),'long pin ready')
  assert.deepEqual(await pin.invoke('get_image_preview'),{width:600,height:1520})
  await key(pin,' ',{code:'Space'});const toolbar=await pageFor('pin-toolbar');await readyEditor(toolbar)
  await key(pin,'0')
  await until(()=>pin.evaluate('Math.abs(document.querySelector(".annotation-surface canvas").getBoundingClientRect().width*devicePixelRatio-600)<1'),'long pin actual size')
  const pinWindow=[JSON.parse(native('window-test-native.ps1',['-ProcessId',String(host.pid),'-Action','list']))].flat().find(w=>w.Title==='图片悬浮预览 · bShot')
  native('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(pinWindow.Handle),'-Action','focus'])
  native('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(pinWindow.Handle),'-Action','drag','-X','80','-Y','100','-DeltaX','0','-DeltaY','-650'])
  await click(toolbar,'几何图形');await until(()=>toolbar.evaluate('document.querySelector("button[aria-label=矩形]")?.getAttribute("aria-pressed")==="true"'),'rectangle active')
  const z=await pin.evaluate('1/devicePixelRatio')
  await pointer(pin,'.annotation-surface canvas',[30*z,1400*z],[200*z,1480*z])
  assert.equal(await pin.evaluate('document.querySelectorAll(".shape-handle.resize").length'),8,'completed rectangle has eight resize handles')
  await key(toolbar,' ',{code:'Space'});await until(()=>pin.evaluate('!document.querySelector(".image-preview.editing")'),'long pin saved')
  const saved=await pin.invoke('get_screenshot_editor');assert.equal(saved.document.objects.length,1);assert.ok(saved.document.objects[0].y>1395,'annotation uses original image coordinates after moving oversized pin')
  await key(pin,' ',{code:'Space'});await readyEditor(toolbar);await click(toolbar,'取消截图');await until(()=>pin.evaluate('!document.querySelector(".image-preview.editing")'),'long pin closed edit')
  await key(pin,'Escape');await until(async()=>!(await discover()).some(t=>t.id===pin.target.id),'long pin closed')
  check('长截图直接贴图 600×1520，按 0 恢复原尺寸，移动超屏贴图编辑末尾，保存和重开保持完整分辨率与坐标')

  page=await begin();await selectPhysical(page,fixtureInfo.viewport);await click(page,'长截图')
  await until(()=>page.evaluate('document.querySelector(".scroll-panel")?.dataset.ready==="true"'),'disable test ready')
  await main.invoke('save_settings',{settings:{...(await main.invoke('get_app_info')).settings,screenshot:{...(await main.invoke('get_app_info')).settings.screenshot,enabled:false}}})
  await until(async()=>!(await discover()).some(t=>t.url.includes('window=frozen-screen')),'disabled long screenshot cancelled')
  await main.invoke('save_settings',{settings:{...(await main.invoke('get_app_info')).settings,screenshot:{...(await main.invoke('get_app_info')).settings.screenshot,enabled:true}}})
  check('关闭截图总开关会立即结束长截图并清理输入钩子，重新启用可继续使用')
  report.passed=true
}catch(error){
  report.passed=false;report.error=error.stack;console.error(error);process.exitCode=1
  const live=new Set((await discover()).map(t=>t.webSocketDebuggerUrl))
  for(const page of pages)if(live.has(page.socket.url)){const state=await page.evaluate('({url:location.href,text:document.body.innerText})').catch(()=>null);if(state)(report.failureUi??=[]).push(state)}
}finally{
  for(const page of pages)page.socket.close()
  if(host&&host.exitCode===null){host.kill();await new Promise(resolve=>host.once('exit',resolve))}
  if(fixture&&fixture.exitCode===null){await writeFile(join(fixtureDirectory,'stop'),'');await new Promise(resolve=>fixture.once('exit',resolve))}
  if(backdrop&&backdrop.exitCode===null){await writeFile(join(backdropDirectory,'stop'),'');await new Promise(resolve=>backdrop.once('exit',resolve))}
  if(receiver&&receiver.exitCode===null)await clipboard('close')
  await writeReviewReport(root, report);await writeFile(join(root,'host.log'),log);console.log('报告：'+join(root,'report.json'))
}
