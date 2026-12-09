import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'

const build=await loadVerifiedBuild()
const root=resolve(`artifacts/pin-shadow/run-${Date.now()}`),data=join(root,'data'),records=join(data,'screenshots'),pages=[]
await mkdir(records,{recursive:true})
// Exercise upgrade from a legacy non-default 2px blue frame.
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',screenshot:{borderWidth:2}}))
const fixture=join(root,'fixture.png'),fixtureScript=join(root,'fixture.ps1')
await writeFile(fixtureScript,`param([string]$OutputPath)
Add-Type -AssemblyName System.Drawing
$b=[Drawing.Bitmap]::new(620,340)
$g=[Drawing.Graphics]::FromImage($b)
$g.Clear([Drawing.Color]::White)
$f=[Drawing.Font]::new('Arial',24)
$g.DrawString('bShot pin shadow',$f,[Drawing.Brushes]::SteelBlue,30,40)
$b.Save($OutputPath,[Drawing.Imaging.ImageFormat]::Png)
$f.Dispose();$g.Dispose();$b.Dispose()
`)
const made=spawnSync('powershell.exe',['-NoProfile','-File',fixtureScript,'-OutputPath',fixture],{windowsHide:true,encoding:'utf8'})
assert.equal(made.status,0,made.stderr)
const png=await readFile(fixture),id='d'.repeat(32)
const header=Buffer.from(JSON.stringify({id,width:620,height:340,updatedAt:Date.now(),document:{version:1,revision:0,objects:[]},originalBytes:png.length,renderedBytes:png.length,thumbnailBytes:png.length}))
const size=Buffer.alloc(4);size.writeUInt32LE(header.length)
await writeFile(join(records,id+'.bshot'),Buffer.concat([Buffer.from('BTSHOT01'),size,header,png,png,png]))
const report={build,checks:[]},check=name=>{report.checks.push(name);console.log('PASS '+name)}
let host,main,backdrop,log=''
const discover=()=>targets([data])
async function pageFor(kind,exclude=[]) {
  const target=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')===kind&&!exclude.includes(t.id)),kind)
  const page=await connect(target);page.target=target;pages.push(page);return page
}
async function click(page,label) {await page.evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}||b.textContent.trim()===${JSON.stringify(label)});if(!b||b.disabled)throw Error('Unavailable '+${JSON.stringify(label)});b.click()})()`)}
const key=(page,key,options={})=>page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({key,...options})}));true`)
const shadow=page=>page.invoke('preview_image_action',{action:'shadow-settings'}).then(value=>value.shadow)
async function originalBytes(page) {return page.evaluate('(async()=>Array.from(new Uint8Array(await window.__TAURI_INTERNALS__.invoke("read_image_preview"))))()')}
const geometry=page=>page.evaluate('(()=>{const i=document.querySelector(".image-preview-content"),r=i.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,windowWidth:innerWidth,windowHeight:innerHeight,dpi:devicePixelRatio}})()')
async function screenshot(page,name) {const image=await page.send('Page.captureScreenshot',{format:'png',omitBackground:true});await writeFile(join(root,name+'.png'),Buffer.from(image.data,'base64'));return image.data}
async function darkPreview(page,name) {
  // Give the transparent pin a temporary desktop color for visual inspection.
  await page.evaluate('document.querySelector(".image-preview").style.background="#344050"')
  try {await screenshot(page,name)} finally {await page.evaluate('document.querySelector(".image-preview").style.removeProperty("background")')}
}
async function menuFor(pin) {
  await pin.invoke('show_image_preview_menu',{x:80,y:60})
  const menu=await pageFor('pin-menu')
  await until(()=>menu.evaluate('!!document.querySelector("[data-action=shadow-settings]")'),'shadow menu')
  return menu
}
async function input(page,label,value,type='input') {await page.evaluate(`(()=>{const i=document.querySelector('[aria-label="${label}"]');i.value=${JSON.stringify(value)};i.dispatchEvent(new Event('${type}',{bubbles:true}))})()`)}
async function setSettings(patch) {const settings=(await main.invoke('get_app_info')).settings;await main.invoke('save_settings',{settings:{...settings,...patch}})}
async function pinReady(pin){await until(()=>pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'),'pin ready')}
async function pixels(page,image) {
  return page.evaluate(`(async()=>{const i=new Image();i.src='data:image/png;base64,${image}';await i.decode();const c=document.createElement('canvas');c.width=i.naturalWidth;c.height=i.naturalHeight;const x=c.getContext('2d');x.drawImage(i,0,0);const margin=Math.round(document.querySelector('.image-preview-content').getBoundingClientRect().y*devicePixelRatio);return Array.from({length:margin},(_,y)=>Array.from(x.getImageData(Math.floor(c.width/2),y,1,1).data))})()`)
}
async function cornerPixels(page,image) {
  return page.evaluate(`(async()=>{const i=new Image();i.src='data:image/png;base64,${image}';await i.decode();const c=document.createElement('canvas');c.width=i.naturalWidth;c.height=i.naturalHeight;const x=c.getContext('2d');x.drawImage(i,0,0);const r=document.querySelector('.image-preview-content').getBoundingClientRect(),m=Math.round(r.y*devicePixelRatio),right=Math.round(r.right*devicePixelRatio),bottom=Math.round(r.bottom*devicePixelRatio);const alpha=(px,py)=>x.getImageData(px,py,1,1).data[3];return {edge:alpha(Math.floor(c.width/2),m-5),corners:[[m-4,m-4],[right+3,m-4],[m-4,bottom+3],[right+3,bottom+3]].map(([px,py])=>alpha(px,py)),seams:[[m-1,m-8],[m,m-8],[right-1,m-8],[right,m-8]].map(([px,py])=>alpha(px,py))}})()`)
}
async function checkCorners(page,name) {
  const value=await cornerPixels(page,await screenshot(page,name))
  assert.ok(value.edge>0)
  value.corners.forEach(alpha=>assert.ok(alpha>=value.edge*.75&&alpha<=value.edge*1.15,'corner fades at the same rate as its adjacent edge: '+JSON.stringify(value)))
  assert.ok(Math.max(...value.corners)-Math.min(...value.corners)<=2,'four corners are symmetric')
  assert.ok(Math.max(...value.seams)-Math.min(...value.seams)<=2,'no visible seam between edges and corners')
  ;(report.corners??=[]).push({name,...value})
}
try {
  host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
  await until(()=>main.evaluate('!!document.querySelector(".home")'),'home')
  const config=(await main.invoke('get_app_info')).settings
  assert.equal(config.screenshot.borderWidth,0)
  assert.deepEqual(config.pinShadow,{enabled:true,size:12,strength:30,color:'#3388ff'})
  await main.invoke('app_action',{action:'history'})
  const history=await pageFor('screenshot-history')
  await history.invoke('screenshot_history_action',{action:'pin',id})
  const pin=await pageFor('image');await pinReady(pin)
  // History pins initially fit the screen; start at 100% for the reset check.
  await pin.invoke('preview_image_action',{action:'zoom-reset'})
  await until(async()=>Math.round((await geometry(pin)).width*(await geometry(pin)).dpi)===620,'100% size')
  const bytes=await originalBytes(pin),bounds=await geometry(pin)
  assert.ok(await pin.evaluate('(()=>{const image=document.querySelector(".image-preview-content").getBoundingClientRect(),shadow=document.querySelector(".image-preview-shadow").getBoundingClientRect();return ["x","y","width","height"].every(key=>Math.abs(image[key]-shadow[key])<.02)})()'),'shadow matches exact content bounds despite native DPI rounding')
  assert.ok(await pin.evaluate('(()=>{const image=document.querySelector(".image-preview-content").getBoundingClientRect(),text=document.querySelector(".pin-text-layer").getBoundingClientRect();return ["x","y","width","height"].every(key=>Math.abs(image[key]-text[key])<1)})()'),'OCR layer aligns with the image after reserving shadow space')
  assert.equal(await pin.evaluate('getComputedStyle(document.querySelector(".image-preview-content")).outlineStyle'),'none')
  await until(()=>pin.evaluate('document.querySelector(".image-preview").classList.contains("selected")'),'pin focused')
  const active=await pixels(pin,await screenshot(pin,'focused-shadow'))
  assert.equal(active[0][3],0);assert.ok(active.at(-2)[3]>active.at(-8)[3]);assert.ok(active.at(-2)[2]>active.at(-2)[0])
  assert.ok(active.at(-1)[3]<90,'edge remains a soft shadow without the former thin border')
  await darkPreview(pin,'focused-on-dark')
  await checkCorners(pin,'focused-corners')
  await key(pin,'y',{code:'KeyY'});await until(async()=>!(await shadow(pin)).enabled,'Y hides shadow')
  assert.equal(await pin.evaluate('getComputedStyle(document.querySelector(".pin-shadow-glow")).borderImageSource'),'none')
  assert.deepEqual(await geometry(pin),bounds)
  const hidden=await pixels(pin,await screenshot(pin,'shadow-off'));assert.ok(hidden.every(p=>p[3]===0))
  await key(pin,'y',{code:'KeyY'});await until(async()=>(await shadow(pin)).enabled,'Y shows shadow')
  await main.invoke('app_action',{action:'show-main'})
  await until(()=>pin.evaluate('!document.querySelector(".image-preview").classList.contains("selected")'),'pin unfocused')
  const inactive=await pixels(pin,await screenshot(pin,'unfocused-shadow'))
  assert.deepEqual(inactive.at(-2).slice(0,3),[255,255,255]);assert.ok(inactive.at(-2)[3]>0&&inactive.at(-2)[3]<active.at(-2)[3],'white shadow stays visible but softer after losing focus')
  await darkPreview(pin,'unfocused-on-dark')
  await checkCorners(pin,'unfocused-corners')
  check('旧配置 2px 图片边框迁移为无边框；选中蓝色阴影 / 未选中柔和白色阴影；无细描边，Y 切换后内容及窗口尺寸不变')
  let menu=await menuFor(pin)
  await click(menu,'调节阴影…');await until(()=>menu.evaluate('!!document.querySelector("input[aria-label=贴图阴影强度]")'),'shadow controls')
  await input(menu,'贴图阴影大小',1)
  await until(async()=>(await shadow(pin)).size===1,'small shadow')
  const small=await pixels(pin,await screenshot(pin,'small-shadow'))
  await input(menu,'贴图阴影大小',30)
  await until(async()=>(await shadow(pin)).size===30,'large shadow')
  const large=await pixels(pin,await screenshot(pin,'large-shadow'))
  assert.equal((await shadow(pin)).strength,30,'size does not alter strength')
  assert.equal(large[0][3],0,'maximum size is not clipped');assert.ok(large.at(-16)[3]>small.at(-16)[3],'size expands the visible shadow')
  await checkCorners(pin,'large-corners')
  await input(menu,'贴图阴影强度',50);await input(menu,'贴图阴影颜色','#aa33cc')
  await until(async()=>(await shadow(pin)).strength===50&&(await shadow(pin)).color==='#aa33cc','live menu changes')
  await pause(150);await screenshot(menu,'shadow-menu');await screenshot(pin,'custom-shadow')
  assert.ok(await menu.evaluate('document.querySelector(".shadow-options").getBoundingClientRect().bottom<=innerHeight'))
  assert.deepEqual(await geometry(pin),bounds);assert.deepEqual(await originalBytes(pin),bytes)
  const menuState=await menu.invoke('image_preview_menu',{action:'ready'})
  await assert.rejects(main.invoke('image_preview_menu',{action:'shadow',generation:menuState.generation,shadow:{enabled:true,strength:30,color:'#3388ff'}}))
  await assert.rejects(menu.invoke('image_preview_menu',{action:'shadow',generation:menuState.generation,shadow:{enabled:true,strength:51,color:'#3388ff'}}))
  for(const size of [0,31,1.5])await assert.rejects(menu.invoke('image_preview_menu',{action:'shadow',generation:menuState.generation,shadow:{enabled:true,size,strength:30,color:'#3388ff'}}))
  await menu.evaluate('document.querySelector("input[aria-label=贴图阴影强度]").focus()')
  await menu.send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37})
  await menu.send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37})
  await until(async()=>(await shadow(pin)).strength===49,'range keyboard adjustment')
  await key(menu,'Escape',{code:'Escape'});await until(()=>menu.evaluate('!document.querySelector(".shadow-options")'),'back to menu')
  assert.equal(await menu.evaluate('document.activeElement.dataset.action'),'shadow-settings')
  await key(menu,'Escape',{code:'Escape'});await pause(50)
  assert.deepEqual((await main.invoke('get_app_info')).settings.pinShadow,config.pinShadow,'per-pin adjustment is independent')
  await click(main,'截图与贴图')
  await until(()=>main.evaluate('!!document.querySelector("input[aria-label=贴图阴影强度]")'),'global shadow settings')
  await input(main,'贴图阴影强度',42);await input(main,'贴图阴影强度',42,'change')
  await until(async()=>(await main.invoke('get_app_info')).settings.pinShadow.strength===42,'settings saved')
  await until(async()=>(await shadow(pin)).strength===42,'settings update existing pins')
  await input(main,'贴图阴影大小',24);await input(main,'贴图阴影大小',24,'change')
  await until(async()=>(await shadow(pin)).size===24,'global size updates existing pin')
  assert.equal((await shadow(pin)).strength,42)
  assert.equal((await shadow(pin)).color,'#3388ff')
  await main.evaluate('document.querySelector(".pin-shadow-controls").scrollIntoView({block:"center"})')
  await screenshot(main,'shadow-settings')
  const persisted=JSON.parse(await readFile(join(data,'settings.json'),'utf8'));assert.equal(persisted.pinShadow.strength,42);assert.equal(persisted.pinShadow.size,24)
  await history.invoke('screenshot_history_action',{action:'pin',id})
  const second=await pageFor('image',[pin.target.id]);await pinReady(second);assert.equal((await shadow(second)).strength,42)
  assert.equal((await shadow(second)).size,24)
  check('大小 1–30 px 独立控制扩散，最大值不裁切；强度 / 颜色实时调节；设置持久化并同步当前和新贴图；拒绝无效参数和跨窗口调用')
  await setSettings({builtinShortcuts:{...config.builtinShortcuts,'pin.shadow':['U']}})
  await key(pin,'y',{code:'KeyY'});assert.equal((await shadow(pin)).enabled,true)
  await key(pin,'u',{code:'KeyU'});await until(async()=>!(await shadow(pin)).enabled,'custom shortcut')
  await key(pin,'u',{code:'KeyU'});await until(async()=>(await shadow(pin)).enabled,'restore custom shortcut')
  const beforeZoom=await pin.invoke('get_image_preview')
  await pin.invoke('preview_image_action',{action:'zoom-out'});await pause(100)
  await pin.invoke('preview_image_action',{action:'zoom-reset'});await pause(100)
  assert.deepEqual(await geometry(pin),bounds);assert.deepEqual(await pin.invoke('get_image_preview'),beforeZoom)
  await key(pin,' ',{code:'Space'});await until(()=>pin.evaluate('!!document.querySelector(".annotation-surface canvas")'),'edit')
  assert.notEqual(await pin.evaluate('getComputedStyle(document.querySelector(".pin-shadow-glow")).borderImageSource'),'none')
  const editBounds=await pin.evaluate('(()=>{const r=document.querySelector(".annotation-surface canvas").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()')
  for(const field of ['x','y','width','height'])assert.ok(Math.abs(editBounds[field]-bounds[field])<1,'edit canvas preserves '+field)
  await key(pin,' ',{code:'Space'});await until(()=>pin.evaluate('!document.querySelector(".image-preview.editing") && document.querySelector(".image-preview").getAttribute("aria-busy")==="false"'),'edit saved')
  assert.deepEqual(await pin.invoke('get_image_preview'),beforeZoom)
  assert.deepEqual(await originalBytes(pin),bytes)
  await pin.evaluate("window.__TAURI_INTERNALS__.invoke('preview_image_action',{action:'save'}).then(()=>window.__saved=true,error=>window.__saveError=String(error?.message ?? error));true")
  const exported=join(root,'pin-original.png')
  await until(()=>{const result=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action','select-file','-DialogTitle','保存为图片文件','-FilePath',exported],{windowsHide:true,encoding:'utf8',timeout:10000});if(result.status===2)return false;assert.equal(result.status,0,result.stderr||result.stdout);return true},'save dialog')
  await until(()=>pin.evaluate('window.__saved'),'saved')
  assert.deepEqual([...await readFile(exported)],bytes)
  check('快捷键可修改；缩放复原、进入退出标注保持几何与原图；实际 PNG 保存逐字节不含窗口阴影')
  const backdropDir=join(root,'backdrop')
  backdrop=spawn('powershell.exe',['-NoProfile','-File',resolve('scripts/screen-selection-native.ps1'),'-Action','backdrop','-OutputDirectory',backdropDir],{windowsHide:true,stdio:'ignore'})
  await until(async()=>{try{return await readFile(join(backdropDir,'ready.json'))}catch{return false}},'backdrop')
  await main.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'screenshot-pin'}).catch(()=>{});true")
  const capture=await pageFor('frozen-screen')
  await until(()=>capture.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'capture')
  const metadata=await capture.invoke('get_frozen_screen_info',{id:new URL(capture.target.url).searchParams.get('request')})
  assert.equal(metadata.borderWidth,0)
  for(const [type,x,y] of [['mousePressed',160,140],['mouseMoved',560,380],['mouseReleased',560,380]])await capture.send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
  const captured=await pageFor('image',[pin.target.id,second.target.id]);await pinReady(captured)
  assert.deepEqual(await captured.invoke('get_image_preview'),{width:Math.round(400*metadata.scale),height:Math.round(240*metadata.scale)})
  assert.equal((await captured.invoke('get_screenshot_editor')).document.appearance.border,0)
  assert.equal((await shadow(captured)).strength,42)
  assert.equal((await shadow(captured)).size,24)
  await screenshot(captured,'captured-pin')
  await writeFile(join(backdropDir,'stop'),'stop')
  check('实际截图并贴图使用无边框原始尺寸，自动应用可调窗口阴影，文档不保存窗口阴影')
  report.passed=true
}catch(error){
  report.passed=false;report.error=error.stack;process.exitCode=1;console.error(error)
  for(const page of pages){await screenshot(page,'failure-'+(page.target?.id??'main')).catch(()=>{});const text=await page.evaluate('document.body.innerText').catch(()=>null);if(text)(report.failureUi??=[]).push(text)}
}finally{
  if(backdrop?.exitCode===null)await writeFile(join(root,'backdrop/stop'),'stop').catch(()=>backdrop.kill())
  if(host?.exitCode===null){await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
  pages.forEach(page=>page.socket.close());await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log)
  console.log('Report: '+join(root,'report.json'))
}
