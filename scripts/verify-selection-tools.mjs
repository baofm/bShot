import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until, pause } from './lib/webview-test.mjs'

const build = await loadVerifiedBuild()
const root = resolve(`artifacts/selection-tools/run-${Date.now()}`), data = join(root,'data'), backdropDir = join(root,'backdrop'), clipDir = join(root,'clipboard')
await mkdir(data,{recursive:true}); await mkdir(clipDir)
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',confirmPinClose:false,theme:'light'}))
const report = {build, checks:[]}, pages = []
let host, backdrop, receiver, main, serial = 0, log = ''
const discover = () => targets([data])
const ps = (file,args) => spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts',file),...args],{windowsHide:true,stdio:['ignore','pipe','pipe']})
const check = name => {report.checks.push(name); console.log('PASS '+name)}
async function pageFor(kind) {
  const target = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window')===kind),kind)
  const page = await connect(target);page.target=target;pages.push(page);return page
}
async function click(page,label) { await page.evaluate(`(()=>{const b=Array.from(document.querySelectorAll('button,input')).find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}||b.textContent.trim()===${JSON.stringify(label)});if(!b||b.disabled)throw Error('missing button '+${JSON.stringify(label)});b.click()})()`) }
const key = (page,key,options={}) => page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({key,...options})}));true`)
async function range(page,label,value) { await page.evaluate(`(()=>{const i=document.querySelector('input[aria-label="${label}"]');i.value=${value};i.dispatchEvent(new Event('input',{bubbles:true}))})()`) }
async function pointer(page,selector,from,to) {
  const box=await page.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x,y:r.y}})()`)
  await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x:box.x+from[0],y:box.y+from[1],button:'left',clickCount:1})
  await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:box.x+to[0],y:box.y+to[1],button:'left',buttons:1})
  await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:box.x+to[0],y:box.y+to[1],button:'left',clickCount:1})
}
async function clipboard(op) {
  const id=String(++serial);await writeFile(join(clipDir,`command-${id}.json`),JSON.stringify({id,op}))
  return until(async()=>{try{const r=JSON.parse(await readFile(join(clipDir,`response-${id}.json`),'utf8'));if(r.error)throw Error(r.error);return r.value}catch(e){if(e.code==='ENOENT')return false;throw e}},op)
}
async function begin() {
  await main.evaluate("window.__capture=null;window.__TAURI_INTERNALS__.invoke('app_action',{action:'screenshot'}).then(value=>window.__capture={value},error=>window.__capture={error});true")
  const p=await pageFor('frozen-screen');await until(()=>p.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'capture ready');return p
}
async function finished() {
  await until(async()=>!(await discover()).some(t=>t.url.includes('window=frozen-screen')),'capture closed')
  const r=await until(()=>main.evaluate('window.__capture'),'capture result');assert.ok(!r.error,JSON.stringify(r));return r.value
}
async function shot(page,name) {
  const result=await page.send('Page.captureScreenshot',{format:'png'});await writeFile(join(root,name+'.png'),Buffer.from(result.data,'base64'))
}
async function saveFile(path) {
  await until(()=>{
    const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action','select-file','-DialogTitle','保存截图','-FilePath',path],{windowsHide:true,encoding:'utf8',timeout:10000})
    if(r.status===2)return false
    assert.equal(r.status,0,r.stderr||r.stdout);return true
  },'save file dialog')
}
async function setBorder(value) {
  await click(main,'截图与贴图')
  await until(()=>main.evaluate('!!document.querySelector("#screenshot-border-width")&&!document.querySelector("#screenshot-border-width").disabled'),'border setting ready')
  await main.evaluate(`(()=>{const input=document.querySelector('#screenshot-border-width');input.value=${value};input.dispatchEvent(new Event('change',{bubbles:true}))})()`)
  await until(async()=>(await main.invoke('get_app_info')).settings.screenshot.borderWidth===value,'border saved')
  await until(()=>main.evaluate('!document.querySelector("#screenshot-border-width").disabled'),'border save complete')
}
async function styles(p,radius=24) {
  assert.deepEqual(await p.evaluate('Array.from(document.querySelectorAll(".selection-tools>button"),b=>b.getAttribute("aria-label"))'),['圆角截图','刷新截图','录制此区域'])
  await click(p,'圆角截图');await range(p,'截图圆角半径',radius)
  assert.equal(await p.evaluate('!!document.querySelector("input[aria-label=截图边框宽度]")'),false)
}
async function ready(p) {await until(()=>p.evaluate('!!document.querySelector(".annotation-done")&&!document.querySelector(".annotation-done").disabled'),'editor ready')}
async function pixel(p,selector,x,y) {return p.evaluate(`Array.from(document.querySelector(${JSON.stringify(selector)}).getContext('2d').getImageData(${x},${y},1,1).data)`)}
async function snapshot(p) {
  return p.evaluate("(()=>{const r=document.querySelector('.frozen-rect').getBoundingClientRect(),c=document.querySelector('.annotation-surface canvas');return {rect:[r.x,r.y,r.width,r.height],radius:c.style.borderRadius,outline:c.style.outline,width:c.width,height:c.height}})()")
}
async function layout(p, name, display, { outside = true, side, popup = false } = {}) {
  await pause(150) // Allow the editor's ResizeObserver to report expanded options.
  const boxes = await p.evaluate(`(() => {
    const rect = selector => { const r=document.querySelector(selector).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height} }
    return { selection:rect('.frozen-rect'), tools:rect('.selection-tools'), toolbar:rect('.annotation-toolbar'), buttons:[1,2,3].map(i=>rect('.selection-tools>button:nth-child('+i+')')), popup:document.querySelector('.selection-tools-panel') ? rect('.selection-tools-panel') : null }
  })()`)
  const intersects = (a,b) => a.x < b.x+b.width && a.x+a.width > b.x && a.y < b.y+b.height && a.y+a.height > b.y
  const { selection, tools, toolbar } = boxes
  boxes.buttons.forEach((button,i) => {
    assert.equal(button.x,boxes.buttons[0].x,name+' buttons share one column')
    if(i)assert.ok(button.y >= boxes.buttons[i-1].y+boxes.buttons[i-1].height,name+' buttons stay vertically stacked')
  })
  assert.ok(tools.x >= display.x && tools.y >= display.y && tools.x+tools.width <= display.x+display.width && tools.y+tools.height <= display.y+display.height, name+' buttons stay on screen')
  assert.equal(intersects(tools,toolbar), false, name+' buttons must not overlap editor')
  if(outside)assert.equal(intersects(tools,selection), false, name+' buttons stay outside selection')
  if(side==='left')assert.ok(tools.x+tools.width <= selection.x, name+' buttons move to the left')
  if(side==='right')assert.ok(tools.x >= selection.x+selection.width, name+' buttons prefer the right')
  if(popup) {
    const panel=boxes.popup
    assert.ok(panel,name+' radius panel is open')
    assert.ok(panel.x >= display.x && panel.y >= display.y && panel.x+panel.width <= display.x+display.width && panel.y+panel.height <= display.y+display.height,name+' radius panel stays on screen')
    assert.equal(intersects(panel,selection),false,name+' radius panel stays outside selection')
    if(side==='left')assert.ok(panel.x+panel.width <= tools.x,name+' radius panel opens left of left-side buttons')
    if(side==='right')assert.ok(panel.x >= tools.x+tools.width,name+' radius panel opens right of right-side buttons')
  }
  ;(report.layouts??=[]).push({name,...boxes})
}
async function historyRecord() {
  const records=await Promise.all((await readdir(join(data,'screenshots'))).filter(name=>name.endsWith('.bshot')).map(async name=>{
    const bytes=await readFile(join(data,'screenshots',name)), length=bytes.readUInt32LE(8), record=JSON.parse(bytes.subarray(12,12+length)), offset=12+length
    return {entry:{id:record.id},record,original:bytes.subarray(offset,offset+record.originalBytes),rendered:bytes.subarray(offset+record.originalBytes,offset+record.originalBytes+record.renderedBytes)}
  }))
  return records.sort((a,b)=>b.record.updatedAt-a.record.updatedAt)[0]
}
async function decode(p,bytes,points) {
  return p.evaluate(`(async()=>{const i=new Image();i.src='data:image/png;base64,${bytes.toString('base64')}';await i.decode();const c=document.createElement('canvas');c.width=i.naturalWidth;c.height=i.naturalHeight;const x=c.getContext('2d');x.drawImage(i,0,0);const pixels=${JSON.stringify(points)}.map(([a,b])=>Array.from(x.getImageData(a,b,1,1).data));c.width=c.height=0;return {width:i.naturalWidth,height:i.naturalHeight,pixels}})()`)
}
async function comparePixels(p,a,b,annotation) {
  return p.evaluate(`(async()=>{const load=async url=>{const i=new Image();i.src=url;await i.decode();const c=document.createElement('canvas');c.width=i.naturalWidth;c.height=i.naturalHeight;const ctx=c.getContext('2d');ctx.drawImage(i,0,0);return {width:c.width,height:c.height,data:ctx.getImageData(0,0,c.width,c.height).data}};const a=await load('data:image/png;base64,${a.toString('base64')}'),b=await load('data:image/png;base64,${b.toString('base64')}'),box=${JSON.stringify(annotation)};let differences=0,max=0,outside=0,alpha=0;for(let i=0;i<a.data.length;i++){const d=Math.abs(a.data[i]-b.data[i]);if(d){differences++;max=Math.max(max,d);if(i%4===3)alpha++;const x=Math.floor(i/4)%a.width,y=Math.floor(i/4/a.width);if(x<box.x||y<box.y||x>box.x+box.w||y>box.y+box.h)outside++}}return {sizes:[[a.width,a.height],[b.width,b.height]],differences,max,outside,alpha}})()`)
}
try {
  receiver=ps('desktop-test-receiver.ps1',['-Directory',clipDir]);await until(async()=>{try{return await readFile(join(clipDir,'ready.json'))}catch{return false}},'clipboard backup')
  backdrop=ps('screen-selection-native.ps1',['-Action','backdrop','-OutputDirectory',backdropDir])
  const monitors=await until(async()=>{try{return JSON.parse(await readFile(join(backdropDir,'ready.json'),'utf8'))}catch{return false}},'backdrop ready')
  host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
  await until(()=>main.evaluate('!!document.querySelector(".home")'),'home')
  await setBorder(4)
  let p=await begin(),meta=await p.invoke('get_frozen_screen_info',{id:new URL(p.target.url).searchParams.get('request')})
  const m=monitors.find(m=>m.primary)??monitors[0], origin=[(m.x-meta.origin[0])/meta.scale,(m.y-meta.origin[1])/meta.scale]
  const select=async(page,a=[160,140],b=[640,460])=>{await pointer(page,'.frozen-overlay',[origin[0]+a[0],origin[1]+a[1]],[origin[0]+b[0],origin[1]+b[1]]);await ready(page)}
  await select(p); await styles(p)
  assert.equal(meta.borderWidth,4)
  assert.ok((await snapshot(p)).outline.includes(`${4/meta.scale}px`))
  await click(p,'重置')
  assert.equal(await p.evaluate('document.querySelector("input[aria-label=截图圆角半径]").value'),'0')
  await range(p,'截图圆角半径',24)
  check('显式设置 4px 图片边框，选区提供圆角、刷新和录制入口，圆角可调整并重置')
  await click(p,'几何图形');await pointer(p,'.annotation-surface canvas',[60,60],[140,120])
  await shot(p,'radius-panel')
  const before=await snapshot(p), markBefore=await pixel(p,'.annotation-surface canvas',100*meta.scale,60*meta.scale)
  const id=new URL(p.target.url).searchParams.get('request')
  await assert.rejects(main.invoke('refresh_frozen_screen',{id}));await assert.rejects(p.invoke('refresh_frozen_screen',{id:'missing'}))
  assert.deepEqual(await pixel(p,'.annotation-surface canvas',200,200),[40,100,200,255])
  await writeFile(join(backdropDir,'alternate'),'');await pause(200)
  await key(p,'F5');await until(()=>p.evaluate('!document.querySelector("button[aria-label=刷新截图]").disabled'),'refresh done')
  assert.deepEqual(await snapshot(p),before)
  assert.deepEqual(await pixel(p,'.annotation-surface canvas',200,200),[20,180,100,255])
  assert.deepEqual(await pixel(p,'.annotation-surface canvas',100*meta.scale,60*meta.scale),markBefore)
  assert.deepEqual(await pixel(p,'.frozen-background',(origin[0]+650)*meta.scale,(origin[1]+150)*meta.scale),[20,180,100,255],'tools excluded from refreshed desktop')
  await shot(p,'refreshed-selection')
  await click(p,'刷新截图');await ready(p)
  const nativeWindow = () => {
    const r=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action','list'],{windowsHide:true,encoding:'utf8'})
    assert.equal(r.status,0,r.stderr);return [JSON.parse(r.stdout)].flat().find(w=>w.Title==='bShot 屏幕选择')
  }
  const overlay=nativeWindow()
  const focus=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-input-native.ps1'),'-ProcessId',String(host.pid),'-WindowHandle',String(overlay.Handle),'-Action','focus'],{windowsHide:true,encoding:'utf8'})
  assert.equal(focus.status,0,focus.stderr)
  const hold=ps('window-input-native.ps1',['-ProcessId',String(host.pid),'-WindowHandle',String(overlay.Handle),'-Action','keys','-Keys','F5','-HoldDuration','3500'])
  let holdError='';hold.stderr.on('data',b=>holdError+=b)
  await until(()=>!nativeWindow()?.Visible,'held refresh exposes live desktop')
  await pause(400);assert.equal(nativeWindow().Visible,false)
  await until(()=>hold.exitCode!==null,'release held F5');assert.equal(hold.exitCode,0,holdError)
  await until(()=>nativeWindow()?.Visible,'overlay restored after release');await ready(p)
  assert.deepEqual(await snapshot(p),before)
  check('真实按住 F5 时保持桌面可见，松开后恢复截图，选区与标注保留')
  check('按钮及 F5 刷新底图，保留选区、标注和外观；排除自身工具栏；拒绝跨窗口和失效请求')
  await key(p,'t',{ctrlKey:true});assert.equal((await finished()).kind,'completed')
  let pin=await pageFor('image');await until(()=>pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'),'pin ready')
  const width=before.width,height=before.height,padding=4
  assert.deepEqual(await pin.invoke('get_image_preview'),{width:width+8,height:height+8})
  const saved=await historyRecord()
  assert.deepEqual(saved.record.document.appearance,{radius:24,border:4});assert.equal(saved.record.document.objects.length,1)
  const rendered=await decode(main,saved.rendered,[[0,0],[padding+200,padding+200],[padding+width/2,padding+height]])
  assert.deepEqual([rendered.width,rendered.height],[width+8,height+8]);assert.equal(rendered.pixels[0][3],0);assert.deepEqual(rendered.pixels[1],[20,180,100,255]);assert.deepEqual(rendered.pixels[2],[119,153,191,255])
  const original=await decode(main,saved.original,[[0,0],[200,200]]);assert.deepEqual([original.width,original.height],[width,height]);assert.deepEqual(original.pixels[0],[20,180,100,255])
  await key(pin,' ',{code:'Space'});const toolbar=await pageFor('pin-toolbar');await ready(toolbar)
  assert.deepEqual(await pin.evaluate("(()=>{const c=document.querySelector('.annotation-surface canvas');return [c.width,c.height]})()"),[width,height])
  await key(toolbar,' ',{code:'Space'});await until(()=>pin.evaluate('!document.querySelector(".image-preview.editing")'),'pin saved')
  const reedited=await historyRecord()
  await writeFile(join(root,'before-edit.png'),saved.rendered);await writeFile(join(root,'after-edit.png'),reedited.rendered)
  const shape=saved.record.document.objects[0]
  // Canvas GPU/CPU paths can rasterize stroke corners differently. Require exact
  // equality for the original background, rounded alpha mask and the entire border.
  const difference=await comparePixels(main,reedited.rendered,saved.rendered,{x:shape.x+padding-shape.width,y:shape.y+padding-shape.width,w:shape.w+shape.width*2,h:shape.h+shape.width*2});report.reedit=difference
  assert.deepEqual(difference.sizes,[[width+8,height+8],[width+8,height+8]])
  assert.equal(difference.outside,0,JSON.stringify(difference));assert.equal(difference.alpha,0,JSON.stringify(difference))
  await key(pin,'Escape');await until(async()=>!(await discover()).some(t=>t.url.includes('window=image')),'pin closed')
  await setBorder(8)
  await main.invoke('app_action',{action:'history'});const history=await pageFor('screenshot-history')
  await history.invoke('screenshot_history_action',{action:'edit',id:saved.entry.id});const editor=await pageFor('screenshot-editor');await ready(editor)
  await key(history,'Escape')
  assert.deepEqual((await editor.invoke('get_screenshot_editor')).document.appearance,{radius:24,border:4})
  await click(editor,'完成截图');await until(()=>editor.evaluate('document.querySelector(".shot-message").textContent.includes("已复制")'),'history copied')
  const clip=await clipboard('checkClipboard');assert.deepEqual([clip.imageWidth,clip.imageHeight],[width+8,height+8])
  await key(editor,'Escape');await until(async()=>!(await discover()).some(t=>t.url.includes('window=screenshot-editor')),'editor closed')
  check('带边框贴图和历史保留独立原图、透明像素及可编辑参数；再次编辑不累加效果；剪贴板尺寸一致')
  for(const border of [2,8]) {
    await setBorder(border)
    p=await begin();await select(p);await styles(p,30)
    assert.ok((await snapshot(p)).outline.includes(`${border/meta.scale}px`))
    await key(p,'Enter');await finished();await clipboard('checkClipboard')
    const rounded=await historyRecord(), result=await decode(main,rounded.rendered,[[0,0],[border+200,border+200],[border+width/2,0]])
    assert.deepEqual([result.width,result.height],[width+border*2,height+border*2]);assert.equal(result.pixels[0][3],0);assert.deepEqual(result.pixels[1],[20,180,100,255]);assert.deepEqual(result.pixels[2],[119,153,191,255])
    assert.equal(rounded.record.document.appearance.border,border)
  }
  check('设置中的 2px 和 8px 边框用于新截图，预览及复制输出尺寸正确，历史保留边框参数、透明角与原始中心像素')
  await setBorder(4)
  p=await begin();await select(p);await styles(p)
  const pngPath=join(root,'saved-rounded-border.png')
  await key(p,'s',{ctrlKey:true});await saveFile(pngPath);await finished()
  const png=await readFile(pngPath), pngPixels=await decode(main,png,[[0,0],[padding+200,padding+200]])
  assert.deepEqual([pngPixels.width,pngPixels.height],[width+8,height+8]);assert.equal(pngPixels.pixels[0][3],0);assert.deepEqual(pngPixels.pixels[1],[20,180,100,255])
  const pngHistory=await historyRecord();assert.ok(png.equals(pngHistory.rendered),'saved PNG and history must match')
  await main.invoke('app_action',{action:'history'});const saveHistory=await pageFor('screenshot-history')
  await saveHistory.invoke('screenshot_history_action',{action:'edit',id:pngHistory.entry.id});const jpegEditor=await pageFor('screenshot-editor');await ready(jpegEditor);await key(saveHistory,'Escape')
  await click(jpegEditor,'更多操作');await click(jpegEditor,'保存 JPEG')
  const jpegPath=join(root,'saved-rounded-border.jpg');await saveFile(jpegPath)
  await until(()=>jpegEditor.evaluate('document.querySelector(".shot-message").textContent.includes("图片已保存")'),'JPEG saved')
  const jpeg=await decode(main,await readFile(jpegPath),[[0,0]])
  assert.deepEqual([jpeg.width,jpeg.height],[width+8,height+8]);assert.ok(jpeg.pixels[0].every(v=>v>=250))
  await key(jpegEditor,'Escape');await until(async()=>!(await discover()).some(t=>t.url.includes('window=screenshot-editor')),'JPEG editor closed')
  check('真实保存对话框输出 PNG 与历史一致，透明圆角保留；JPEG 透明背景合成为白色')
  const screen = {x:origin[0],y:origin[1],width:m.width/meta.scale,height:m.height/meta.scale}
  const w=screen.width,h=screen.height
  for(const [name,a,b,side] of [
    ['right-top-small',[w-80,12],[w-12,48],'left'],
    ['right-bottom-small',[w-80,h-60],[w-12,h-24],'left'],
    ['right-edge-tall',[w-180,180],[w-12,480],'left'],
    ['left-bottom-small',[12,h-60],[80,h-24],'right'],
    ['full-width-bottom',[0,h-60],[w-1,h-24]],
    ['full-width-middle',[0,h/2],[w-1,h/2+24]],
    ['normal-selection',[160,140],[640,460],'right'],
  ]) {
    p=await begin();await select(p,a,b)
    await layout(p,name,screen,{side})
    if(side) {
      await click(p,'圆角截图');await layout(p,name+'-radius',screen,{side,popup:true})
      await shot(p,name+'-radius');await click(p,'圆角截图')
    }
    await click(p,'几何图形');await layout(p,name+'-expanded',screen,{side})
    await shot(p,name)
    await key(p,'Escape');await key(p,'Escape');await finished()
  }
  check('左右屏边、小高度及横跨屏幕的选区，三个按钮保持竖排并避开选区与编辑栏；展开编辑选项后仍不重叠')
  check('圆角设置随按钮所在侧向外展开，左右侧弹窗均保持屏内且不遮挡选区')
  p=await begin();await select(p,[w-80,12],[w-12,48]);await styles(p,12)
  const inBounds=await p.evaluate(`Array.from(document.querySelectorAll('.selection-tools>button,.selection-tools-panel')).every(e=>{const r=e.getBoundingClientRect();return r.left>=${origin[0]}&&r.right<=${origin[0]+m.width/meta.scale}&&r.top>=${origin[1]}&&r.bottom<=${origin[1]+m.height/meta.scale}})`)
  assert.ok(inBounds);await shot(p,'edge-small-selection')
  await key(p,'Escape');await key(p,'Escape');await finished()
  p=await begin();await key(p,'a',{ctrlKey:true});await ready(p);await styles(p);await shot(p,'fullscreen-selection')
  await layout(p,'fullscreen-selection',screen,{outside:false})
  assert.ok(await p.evaluate('Array.from(document.querySelectorAll(".selection-tools>button,.selection-tools-panel")).every(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})'))
  const light=await p.evaluate('getComputedStyle(document.querySelector(".selection-tools-panel")).backgroundColor')
  await p.evaluate("document.documentElement.dataset.theme='dark';true");await shot(p,'selection-dark')
  assert.notEqual(await p.evaluate('getComputedStyle(document.querySelector(".selection-tools-panel")).backgroundColor'),light)
  await key(p,'Escape');await key(p,'Escape');await finished()
  check('右上角窄小选区、全屏选区的按钮和面板保持屏内；浅色及深色面板可用')
  for(let i=0;i<3;i++) {
    p=await begin();await select(p)
    await p.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'F5'}));window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true").catch(()=>{})
    await finished();await pause(150)
    assert.ok(!(await discover()).some(t=>t.url.includes('window=frozen-screen')))
  }
  check('连续三次刷新后立即取消，会话正常清理且窗口不会重新出现')
  report.passed=true
} catch(error) {
  report.passed=false;report.error=error.stack;process.exitCode=1;console.error(error)
  for(const page of pages){const state=await page.evaluate('({url:location.href,text:document.body.innerText})').catch(()=>null);if(state)(report.failureUi??=[]).push(state)}
} finally {
  if(host?.exitCode===null){await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
  pages.forEach(p=>p.socket.close())
  if(backdrop?.exitCode===null){await writeFile(join(backdropDir,'stop'),'');await until(()=>backdrop.exitCode!==null,'backdrop close')}
  if(receiver?.exitCode===null)await clipboard('close')
  await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log);console.log('Report: '+join(root,'report.json'))
}
