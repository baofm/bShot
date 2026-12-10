import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { connect, targets, until, pause } from './lib/webview-test.mjs'

const build=await loadVerifiedBuild()
assert.equal(build.identifier,'dev.baofm.bshot.review')
const root=resolve(`artifacts/pin-capture/run-${Date.now()}`),data=join(root,'data')
await mkdir(data,{recursive:true})
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'Ctrl+Alt+A',pinShortcut:'Ctrl+Alt+T',clipboardShortcut:'',confirmPinClose:false,pinShadow:{},screenshot:{windowSnapping:false,borderWidth:6}}))
const report={build,checks:[]},pages=[]
let host,main,backdrop,log=''
const discover=()=>targets([data])
const check=text=>{report.checks.push(text);console.log('PASS '+text)}
function ps(file,args) {
  const result=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts',file),...args],{windowsHide:true,encoding:'utf8',timeout:15000})
  assert.equal(result.status,0,result.stderr||result.stdout)
  return result.stdout
}
const windows=()=>[JSON.parse(ps('window-test-native.ps1',['-ProcessId',String(host.pid),'-Action','list']))].flat()
const native=(window,action,args=[])=>ps('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(window.Handle),'-Action',action,...args])
async function pageFor(kind) {
  const target=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')===kind),kind)
  const page=await connect(target);page.target=target;pages.push(page);return page
}
const key=(page,key,options={})=>page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({key,...options})}));true`)
async function begin(shortcut='CTRL+ALT+T') {
  await main.invoke('app_action',{action:'show-main'})
  native(windows().find(w=>w.Title==='bShot · 截图与贴图'),'keys',['-Keys',shortcut])
  const page=await pageFor('frozen-screen')
  await until(()=>page.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'capture ready')
  const id=new URL(page.target.url).searchParams.get('request')
  page.info=await page.invoke('get_frozen_screen_info',{id})
  const display=page.info.displays.find(([x,y])=>x===0&&y===0)??page.info.displays[0]
  page.start=[(display[0]-page.info.origin[0])/page.info.scale+120,(display[1]-page.info.origin[1])/page.info.scale+160]
  return page
}
async function closed(page) {
  await until(async()=>!(await discover()).some(t=>t.id===page.target.id),'window closed')
  page.socket.close();pages.splice(pages.indexOf(page),1)
}
async function mouse(page,type,point) {
  await page.send('Input.dispatchMouseEvent',{type,x:point[0],y:point[1],button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
}
async function drag(page,from,to) {
  await mouse(page,'mousePressed',from);await mouse(page,'mouseMoved',to);await mouse(page,'mouseReleased',to)
}
async function pinResult(page,width,height) {
  const pin=await pageFor('image');await closed(page)
  await until(()=>pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'),'pin ready')
  assert.deepEqual(await pin.invoke('get_image_preview'),{width:width+12,height:height+12})
  assert.deepEqual((await pin.invoke('get_screenshot_editor')).document.appearance,{radius:0,border:6})
  assert.equal((await discover()).filter(t=>t.url.includes('window=image')).length,1)
  return pin
}
async function records() {
  const directory=join(data,'screenshots')
  let names
  try {names=await readdir(directory)}catch(error){if(error.code==='ENOENT')return [];throw error}
  return Promise.all(names.filter(n=>n.endsWith('.bshot')).map(async name=>{
    const bytes=await readFile(join(directory,name)),size=bytes.readUInt32LE(8)
    return JSON.parse(bytes.subarray(12,12+size))
  }))
}
const pins = async () => (await discover()).filter(t => new URL(t.url).searchParams.get('window') === 'image')
async function restorePins(count) {
  const created=[]
  for(let i=0;i<count;i++) {
    const before=new Set((await pins()).map(t=>t.id))
    await main.invoke('app_action',{action:'restore-pin'})
    const target=await until(async()=>(await pins()).find(t=>!before.has(t.id)),'restored pin')
    const page=await connect(target);page.target=target;pages.push(page);created.push(page)
    await until(()=>page.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'),'restored pin ready')
  }
  return created
}
async function noPins() {
  await until(async()=>!(await discover()).some(t=>['image','pin-toolbar','pin-menu'].includes(new URL(t.url).searchParams.get('window'))),'all pins, menus and toolbars closed')
  assert.ok(!windows().some(w=>['图片悬浮预览 · bShot','贴图工具栏 · bShot','贴图菜单 · bShot'].includes(w.Title)))
}
function outsideKeys(keys) {
  const target=[JSON.parse(ps('window-test-native.ps1',['-ProcessId',String(backdrop.pid),'-Action','list']))].flat().find(w=>w.Visible)
  assert.ok(target)
  const args=['-ProcessId',String(backdrop.pid),'-WindowHandle',String(target.Handle)]
  ps('window-input-native.ps1',[...args,'-Action','activate-click','-X','50','-Y','50'])
  ps('window-input-native.ps1',[...args,'-Action','keys','-Keys',keys])
}
try {
  host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
  await until(()=>main.evaluate('!!document.querySelector(".dashboard")'),'home')
  assert.deepEqual((await main.invoke('get_app_info')).shortcutErrors,[])

  let page=await begin()
  assert.equal(new URL(page.target.url).searchParams.get('mode'),'frozen-pin')
  // Hold the output request to inspect the selection after mouse release and to
  // verify that repeated input cannot create a second pin while output is busy.
  await page.evaluate(`(()=>{
    const fetch=window.fetch.bind(window);window.__pinRequests=0;
    window.fetch=async(url,...args)=>{
      if(String(url).includes('/output_screenshot')){window.__pinRequests++;await new Promise(resolve=>window.__releasePin=resolve)}
      return fetch(url,...args);
    };
  })()`)
  const [x,y]=page.start,width=300,height=180
  native(windows().find(w=>w.Title==='bShot 屏幕选择'&&w.Visible),'drag',['-X',String(x),'-Y',String(y),'-DeltaX',String(width),'-DeltaY',String(height)])
  await until(()=>page.evaluate('window.__pinRequests===1'),'mouse release starts pin output')
  assert.equal(await page.evaluate('!!document.querySelector(".annotation-toolbar,.annotation-surface,.selection-tools,.frozen-handle")'),false)
  await key(page,'Enter');await drag(page,[x,y],[x+40,y+40])
  assert.equal(await page.evaluate('window.__pinRequests'),1)
  await page.evaluate('window.__releasePin();true')
  let pin=await pinResult(page,width,height)
  const saved=await records()
  assert.equal(saved.length,1);assert.deepEqual([saved[0].width,saved[0].height],[width,height])
  assert.deepEqual(saved[0].document.appearance,{radius:0,border:6})
  check('真实 Ctrl+Alt+T 和鼠标拖选在松开时直接贴图，无标注工具栏，保留边框及历史且只输出一次')
  await key(pin,'Escape');await closed(pin)

  page=await begin('CTRL+ALT+A')
  await drag(page,page.start,[page.start[0]+220,page.start[1]+130])
  await until(()=>page.evaluate('!!document.querySelector(".annotation-done")&&!document.querySelector(".annotation-done").disabled'),'normal screenshot editor')
  assert.equal((await discover()).some(t=>t.url.includes('window=image')),false)
  await key(page,'Escape');await closed(page)
  check('Ctrl+Alt+A 松开鼠标仍进入标注，未自动贴图')

  page=await begin()
  await drag(page,page.start,page.start)
  assert.equal(await page.evaluate('!!document.querySelector(".frozen-rect")'),false)
  await mouse(page,'mousePressed',page.start)
  await mouse(page,'mouseMoved',[page.start[0]+180,page.start[1]+90])
  await page.evaluate('document.querySelector(".frozen-overlay").dispatchEvent(new PointerEvent("pointercancel",{bubbles:true}))')
  await mouse(page,'mouseReleased',[page.start[0]+180,page.start[1]+90])
  assert.equal(await page.evaluate('!!document.querySelector(".frozen-rect")'),false)
  await key(page,'Escape');await closed(page)
  assert.equal((await discover()).some(t=>t.url.includes('window=image')),false)
  assert.equal((await records()).length,1)
  page=await begin()
  await page.evaluate('document.querySelector(".frozen-overlay").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))')
  await closed(page)
  check('无选区点击、拖选取消、Esc 和右键取消均不会误生成贴图或历史')

  page=await begin()
  await drag(page,[page.start[0]+210,page.start[1]+125],page.start)
  pin=await pinResult(page,Math.round(210*page.info.scale),Math.round(125*page.info.scale))
  await key(pin,'Escape');await closed(pin)
  check('反向拖选同样在松开鼠标时直接贴图')

  page=await begin()
  await key(page,'a',{ctrlKey:true})
  const selected=await page.evaluate('(()=>{const r=document.querySelector(".frozen-rect").getBoundingClientRect();return [Math.round(r.width*devicePixelRatio),Math.round(r.height*devicePixelRatio)]})()')
  await key(page,'Enter');pin=await pinResult(page,...selected)
  await key(pin,'Escape');await closed(pin)
  check('Ctrl+A 选择屏幕后仍可用 Enter 直接贴图')

  page=await begin('CTRL+ALT+A')
  const quickWidth=220, quickHeight=130
  await mouse(page,'mousePressed',page.start)
  await mouse(page,'mouseMoved',[page.start[0]+quickWidth,page.start[1]+quickHeight])
  assert.equal(await page.evaluate('!!document.querySelector(".annotation-surface")'),false)
  await key(page,'t',{code:'KeyT',ctrlKey:true})
  pin=await pinResult(page,Math.round(quickWidth*page.info.scale),Math.round(quickHeight*page.info.scale))
  await key(pin,'Escape');await closed(pin)
  check('普通截图快速框选收尾瞬间（未松开鼠标 / 编辑器未挂载）按 Ctrl+T 立即贴图')

  page=await begin('CTRL+ALT+A')
  await mouse(page,'mousePressed',page.start)
  await mouse(page,'mouseMoved',[page.start[0]+quickWidth,page.start[1]+quickHeight])
  await page.evaluate(`(()=>{
    const overlay=document.querySelector('.frozen-overlay')
    const [x,y]=${JSON.stringify([page.start[0]+quickWidth,page.start[1]+quickHeight])}
    overlay.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,cancelable:true,pointerId:1,button:0,buttons:0,clientX:x,clientY:y}))
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'t',code:'KeyT',ctrlKey:true,bubbles:true,cancelable:true}))
    return true
  })()`)
  pin=await pinResult(page,Math.round(quickWidth*page.info.scale),Math.round(quickHeight*page.info.scale))
  await key(pin,'Escape');await closed(pin)
  check('普通截图松开鼠标后未等编辑器挂载的同一同步 tick 内按 Ctrl+T 立即贴图')

  const backdropDirectory=join(root,'backdrop')
  backdrop=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts/screen-selection-native.ps1'),'-Action','backdrop','-OutputDirectory',backdropDirectory],{windowsHide:true,stdio:'ignore'})
  await until(async()=>{try{return await readFile(join(backdropDirectory,'ready.json'))}catch(error){if(error.code==='ENOENT')return false;throw error}},'backdrop ready')
  const settings=(await main.invoke('get_app_info')).settings
  await main.invoke('save_settings',{settings:{...settings,screenshot:{...settings.screenshot,windowSnapping:true}}})
  page=await begin()
  await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:page.start[0],y:page.start[1]})
  await until(()=>page.evaluate('!!document.querySelector(".frozen-rect.candidate")'),'snapped window')
  // The pending control lookup is cancelled by pointerdown; inspect the same
  // candidate that will be accepted by this click before releasing the mouse.
  await mouse(page,'mousePressed',page.start)
  const snapped=await page.evaluate('(()=>{const r=document.querySelector(".frozen-rect.candidate").getBoundingClientRect();return [Math.round(r.width*devicePixelRatio),Math.round(r.height*devicePixelRatio)]})()')
  await mouse(page,'mouseReleased',page.start)
  pin=await pinResult(page,...snapped)
  await key(pin,'Escape');await closed(pin)
  check('窗口吸附开启时，单击选中的窗口也直接生成贴图')

  assert.equal((await main.invoke('get_app_info')).settings.closeAllPinsShortcut,'Ctrl+Alt+Shift+W')
  const historyBefore=await records()
  await main.invoke('app_action',{action:'history'})
  const history=await pageFor('screenshot-history')
  await history.invoke('screenshot_history_action',{action:'edit',id:historyBefore[0].id})
  const separateEditor=await pageFor('screenshot-editor')
  const several=await restorePins(3)
  for(const editing of several.slice(0,2)) {
    await key(editing,' ',{code:'Space'})
    await until(()=>editing.evaluate('!!document.querySelector(".annotation-surface")'),'pin in edit mode')
  }
  await until(async()=>(await discover()).filter(t=>t.url.includes('window=pin-toolbar')).length===2,'two pin toolbars')
  outsideKeys('CTRL+ALT+SHIFT+W');await noPins()
  const remaining=await discover()
  assert.ok(remaining.some(t=>t.id===history.target.id));assert.ok(remaining.some(t=>t.id===separateEditor.target.id))
  assert.deepEqual(await records(),historyBefore)
  outsideKeys('CTRL+ALT+SHIFT+W');await noPins()
  check('真实 Ctrl+Alt+Shift+W 在其他程序获得焦点时关闭三张贴图及两个编辑工具栏；空贴图重复操作无错误，历史与独立编辑窗口保留')

  await main.invoke('app_action',{action:'show-main'})
  await main.evaluate("Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.trim()==='快捷键 / 动作').click();true")
  await main.evaluate("document.getElementById('closeAllPinsShortcut').focus();true")
  await until(()=>main.evaluate("document.getElementById('closeAllPinsShortcut').placeholder==='请按下快捷键…'"),'close-all recorder')
  await main.evaluate("document.getElementById('closeAllPinsShortcut').dispatchEvent(new KeyboardEvent('keydown',{key:'F9',code:'F9',ctrlKey:true,altKey:true,shiftKey:true,bubbles:true}));true")
  await until(async()=>(await main.invoke('get_app_info')).settings.closeAllPinsShortcut==='Ctrl+Alt+Shift+F9','new close-all binding persisted')
  await restorePins(2)
  outsideKeys('CTRL+ALT+SHIFT+W');await pause(200);assert.equal((await pins()).length,2)
  outsideKeys('CTRL+ALT+SHIFT+F9');await noPins()
  const currentSettings=(await main.invoke('get_app_info')).settings
  await main.invoke('save_settings',{settings:{...currentSettings,closeAllPinsShortcut:''}})
  let restored=await restorePins(2)
  outsideKeys('CTRL+ALT+SHIFT+F9');await pause(200);assert.equal((await pins()).length,2)
  check('关闭全部贴图可在设置页录入新快捷键，旧键失效，清除绑定后快捷键停用，仍可恢复最近贴图')

  const menuPin=restored.at(-1)
  await menuPin.invoke('preview_image_action',{action:'ready'})
  await until(()=>windows().find(w=>w.Title==='图片悬浮预览 · bShot'&&w.Foreground),'pin menu foreground')
  await menuPin.evaluate("void window.__TAURI_INTERNALS__.invoke('show_image_preview_menu',{x:30,y:30});true")
  const menu=await pageFor('pin-menu')
  const menuWindow=await until(()=>windows().find(w=>w.Title==='贴图菜单 · bShot'&&w.Visible&&w.Foreground),'menu visible')
  native(menuWindow,'screenshot',['-OutputPath',join(root,'close-all-menu.png')])
  const point=await menu.evaluate(`(()=>{const r=document.querySelector('[data-action=close-all]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`)
  native(menuWindow,'click',['-X',String(point[0]),'-Y',String(point[1])]);await noPins()
  assert.equal(await main.evaluate('document.querySelector(".inline-error")?.textContent ?? ""'),'')
  await restorePins(2)
  await main.invoke('app_action',{action:'show-main'})
  await main.evaluate("document.querySelector('.brand').click();true")
  await main.evaluate("document.querySelector('[aria-label=关闭全部贴图]').click();true")
  await noPins();assert.deepEqual(await records(),historyBefore)
  await main.invoke('app_action',{action:'close-all-pins'})
  assert.equal((await main.invoke('get_app_info')).settings.closeAllPinsShortcut,'')
  check('贴图右键菜单及工作台入口均可关闭全部贴图，关闭后历史保持不变')
  report.passed=true
} catch(error) {
  report.passed=false;report.error=error.stack;console.error(error);process.exitCode=1
} finally {
  if(host?.exitCode===null){await main?.evaluate("void window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'});true").catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
  if(backdrop?.exitCode===null){await writeFile(join(root,'backdrop','stop'),'');await until(()=>backdrop.exitCode!==null,'backdrop exit',5000).catch(()=>backdrop.kill())}
  pages.forEach(page=>page.socket.close())
  await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log)
  console.log('Report: '+join(root,'report.json'))
}
