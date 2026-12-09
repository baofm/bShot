import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
const root=resolve(`artifacts/recording-live/run-${Date.now()}`),data=join(root,'data'),fixtureDir=join(root,'fixture')
await mkdir(data,{recursive:true});await mkdir(fixtureDir)
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:'',screenshot:{windowSnapping:false}}))
const build=await loadVerifiedBuild(),primary=process.argv.includes('--primary')
const pages=[],report={build,checks:[]};let host,main,recorder,overlay,fixture,fixtureInfo,log=''
function ps(file,args=[]){const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts',file),...args.map(String)],{windowsHide:true,encoding:'utf8',timeout:20000});assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout}
const windows=()=>[JSON.parse(ps('window-test-native.ps1',['-ProcessId',host.pid,'-Action','list']))].flat()
const input=(pid,handle,action,args=[])=>ps('window-input-native.ps1',['-ProcessId',pid,'-WindowHandle',handle,'-Action',action,...args])
const discover=()=>targets([data])
const check=text=>{report.checks.push(text);console.log('PASS '+text)}
async function pageFor(kind){const target=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')===kind),kind,60000);const page=await connect(target);page.target=target;pages.push(page);return page}
const status=()=>recorder.invoke('recording_status')
async function phase(value){return until(async()=>{const s=await status();return s.phase===value&&s},value,60000)}
async function begin(region){
  await main.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'record-screen'});true`)
  const selection=await pageFor('frozen-screen')
  await until(()=>selection.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'selection')
  const info=await selection.invoke('get_frozen_screen_info',{id:new URL(selection.target.url).searchParams.get('request')})
  const x=(region.x-info.origin[0])/info.scale,y=(region.y-info.origin[1])/info.scale
  await selection.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1})
  await selection.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+region.width/info.scale,y:y+region.height/info.scale,button:'left',buttons:1})
  const started=performance.now()
  await selection.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+region.width/info.scale,y:y+region.height/info.scale,button:'left',buttons:0,clickCount:1})
  recorder=await pageFor('recording');await until(()=>recorder.evaluate('document.querySelector(".recorder")?.dataset.phase==="ready"'),'recorder')
  report.entryMs=Math.round(performance.now()-started)
  overlay=await pageFor('recording-border');await until(()=>overlay.evaluate('!!document.querySelector("canvas")'),'overlay')
  await until(()=>recorder.evaluate('!document.querySelector("[aria-label=几何图形]").disabled'),'drawing ready')
}
async function shot(page,name){const s=await page.send('Page.captureScreenshot',{format:'png'});await writeFile(join(root,name+'.png'),Buffer.from(s.data,'base64'))}
const draw=command=>recorder.invoke('recording_annotation',{command})
async function mouse(type,x,y,clickCount=1){const dpi=await overlay.evaluate('devicePixelRatio');await overlay.send('Input.dispatchMouseEvent',{type,x:(x+2)/dpi,y:(y+2)/dpi,button:'left',buttons:type==='mouseReleased'?0:1,clickCount})}
async function stroke(tool,x,y,w,h){await draw({action:'variant',value:tool});await pause(120);await mouse('mousePressed',x,y);for(let i=1;i<=5;i++){await mouse('mouseMoved',x+w*i/5,y+h*i/5);await pause(40)}await mouse('mouseReleased',x+w,y+h);await pause(120)}
async function click(x,y,count=1){await mouse('mousePressed',x,y,count);await mouse('mouseReleased',x,y,count)}
async function frame(time,name){const s=await status();const edit={start:0,end:s.duration,speed:1,cursor:false,clicks:false,keys:false,letters:false,cursorSize:24,effectSize:32,color:'#3b9eff'};const bytes=await recorder.evaluate(`(async()=>Array.from(new Uint8Array(await window.__TAURI_INTERNALS__.invoke('recording_frame',${JSON.stringify({time,edit})}))))()`);await writeFile(join(root,name+'.png'),Buffer.from(bytes));return {edit,bytes}}
async function pixels(time){const {bytes}=await frame(time,`frame-${Math.round(time*1000)}`);return recorder.evaluate(`(async()=>{const blob=new Blob([new Uint8Array(${JSON.stringify(bytes)})],{type:'image/png'});const image=await createImageBitmap(blob);const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);const a=ctx.getImageData(0,0,c.width,c.height).data;let red=0;for(let i=0;i<a.length;i+=4)if(a[i]>180&&a[i+1]<130&&a[i+2]<130)red++;return {red,width:c.width,height:c.height}})()`)}
try{
  fixture=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts/recording-fixture.ps1'),'-Directory',fixtureDir,'-X',primary?'150':'2660','-Y',primary?'130':'230'],{windowsHide:true,stdio:'ignore'})
  fixtureInfo=await until(async()=>{try{return JSON.parse(await readFile(join(fixtureDir,'fixture.json'),'utf8'))}catch{return false}},'fixture')
  host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main',60000));pages.push(main);await until(()=>main.evaluate('!!document.querySelector(".dashboard")'),'dashboard')
  // Physical monitor 2 is to the right of monitor 1 on this workstation.
  const region={x:primary?200:2700,y:primary?230:330,width:800,height:500}
  report.fixture=fixtureInfo;report.fixtureGeometry=JSON.parse(input(fixture.pid,fixtureInfo.handle,'geometry'));input(fixture.pid,fixtureInfo.handle,'topmost');console.log('fixture',report.fixtureGeometry)
  await begin(region);assert.deepEqual((await status()).region,region)
  const toolbar=windows().find(w=>w.Title==='录屏 · bShot'),border=windows().find(w=>w.Title==='录屏区域 · bShot')
  const geometry=JSON.parse(input(host.pid,toolbar.Handle,'geometry'));report.geometry=geometry
  console.log('geometry',geometry)
  assert.ok(primary?geometry.x<2560:geometry.x>=2560,'toolbar must be on selected monitor')
  assert.ok(Math.abs(geometry.clientHeight-61*geometry.scale)<=1,'toolbar height accounts for fractional DPI rounding')
  await shot(recorder,'01-compact');check(`操作栏位于选区所在的${primary?'一':'二'}号屏，缩放 ${geometry.scale}`)
  assert.equal(await recorder.evaluate('document.body.innerText.includes("马赛克")'),false)
  await assert.rejects(()=>draw({action:'variant',value:'mosaic'}));check('工具栏和后端禁止录屏马赛克')
  await recorder.invoke('recording_action',{action:'start',options:{fps:16,delay:0,recordKeys:true}});await phase('recording');await pause(350)
  const plainTime=(await status()).duration
  await draw({action:'variant',value:'rect'});await pause(150)
  // A real OS drag, not just synthetic DOM events: verifies transparent-window hit testing.
  const dpi=await overlay.evaluate('devicePixelRatio')
  input(host.pid,border.Handle,'drag',['-X',70/dpi,'-Y',70/dpi,'-DeltaX',140,'-DeltaY',90])
  await until(()=>overlay.evaluate('Array.from(document.querySelector("canvas").getContext("2d").getImageData(0,0,800,500).data).some((v,i)=>i%4===3&&v>0)'),'native draw')
  await stroke('arrow',260,100,170,100);await shot(recorder,'02-arrow-styles')
  await draw({action:'polygon'});await pause(120);await click(480,60);await click(650,170);await click(500,240);await click(500,240,2);await pause(150)
  await draw({action:'choose',value:'text'});await pause(150);await click(80,300)
  await until(()=>overlay.evaluate('!!document.querySelector("textarea")'),'text')
  await overlay.send('Input.insertText',{text:'录屏绘制 bShot'})
  await draw({action:'interact'});await pause(400);const drawnTime=(await status()).duration
  await shot(overlay,'02-overlay');await shot(recorder,'03-drawing-tools')
  assert.equal(await overlay.evaluate('document.querySelector(".recording-boundary").dataset.interactive'),'false')
  // WindowFromPoint must reach the fixture after returning to interaction mode.
  const hit=JSON.parse(ps('recording-monitor-native.ps1',['-ProcessId',fixture.pid,'-WindowHandle',fixtureInfo.handle,'-X',region.x+300,'-Y',region.y+300,'-Inspect']))
  assert.equal(hit.hitProcess,fixture.pid);check('操作桌面模式鼠标穿透绘制层')
  check('录制过程中通过原生拖动绘制矩形，并绘制箭头、多边形和中文文本')
  await draw({action:'undo'});await pause(300);const undoTime=(await status()).duration
  await draw({action:'redo'});await pause(300);const redoTime=(await status()).duration
  await recorder.invoke('recording_action',{action:'pause'});const paused=await status();await draw({action:'clear'});await pause(300);assert.ok(Math.abs((await status()).duration-paused.duration)<.01)
  await recorder.invoke('recording_action',{action:'resume'});await pause(400);const clearedTime=(await status()).duration
  await recorder.invoke('recording_action',{action:'stop'});await phase('playback');await pause(250)
  report.samples={plain:await pixels(plainTime),drawn:await pixels(drawnTime),undo:await pixels(undoTime),redo:await pixels(redoTime),clear:await pixels(clearedTime)}
  assert.ok(report.samples.drawn.red>report.samples.plain.red+300);assert.ok(report.samples.undo.red<report.samples.drawn.red);assert.ok(report.samples.redo.red>report.samples.undo.red);assert.ok(report.samples.clear.red<report.samples.drawn.red-300)
  check('回放帧保留各时刻的绘制内容、撤销、重做和清空；暂停不增加时长')
  await shot(recorder,'04-playback')
  const {edit}=await frame(drawnTime,'drawn-frame')
  await recorder.evaluate(`window.__exportResult=null;window.__TAURI_INTERNALS__.invoke('recording_export',${JSON.stringify({format:'mp4',quality:80,edit})}).then(path=>window.__exportResult={path},e=>window.__exportResult={error:String(e?.message ?? e)});true`)
  const dialog=await until(()=>windows().find(w=>w.Visible&&/另存为|保存/.test(w.Title)),'save dialog')
  for(const path of [root,'live-drawing.mp4']){ps('window-test-native.ps1',['-ProcessId',host.pid,'-Action','select-file','-DialogTitle',dialog.Title,'-FilePath',path]);await pause(200)}
  const exported=await until(()=>recorder.evaluate('window.__exportResult'),'export',180000);assert.ok(!exported.error,exported.error)
  const {ffmpeg}=await (await import('./lib/recording-test-tools.mjs')).recordingTestTools()
  const decoded=spawnSync(ffmpeg,['-v','error','-y','-ss',String(drawnTime),'-i',exported.path,'-frames:v','1',join(root,'exported-frame.png')],{windowsHide:true,encoding:'utf8'});assert.equal(decoded.status,0,decoded.stderr)
  const exportedBytes=await readFile(join(root,'exported-frame.png'))
  const exportedRed=await recorder.evaluate(`(async()=>{const image=await createImageBitmap(new Blob([new Uint8Array(${JSON.stringify([...exportedBytes])})],{type:'image/png'}));const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);const data=ctx.getImageData(0,0,c.width,c.height).data;let red=0;for(let i=0;i<data.length;i+=4)if(data[i]>180&&data[i+1]<130&&data[i+2]<130)red++;return red})()`)
  assert.ok(exportedRed>report.samples.plain.red+300);report.exported={path:exported.path,red:exportedRed};check('MP4 导出解码后仍包含录制中的绘制内容')
  await recorder.invoke('recording_action',{action:'restart'});await phase('ready');await pause(250)
  const reset=await overlay.evaluate('Array.from(document.querySelector("canvas").getContext("2d").getImageData(0,0,800,500).data).filter((v,i)=>i%4===3&&v>0).length');assert.equal(reset,0)
  const resetGeometry=JSON.parse(input(host.pid,toolbar.Handle,'geometry'));report.resetGeometry=resetGeometry;assert.equal(resetGeometry.x,geometry.x);check('重新录制清空标注并恢复原屏幕紧凑操作栏')
  await stroke('highlighter',90,260,250,0)
  const alpha=await overlay.evaluate('document.querySelector("canvas").getContext("2d").getImageData(160,260,1,1).data[3]');assert.ok(alpha>=100&&alpha<=104)
  await stroke('eraserRect',70,240,300,40)
  assert.equal(await overlay.evaluate('document.querySelector("canvas").getContext("2d").getImageData(160,260,1,1).data[3]'),0)
  await draw({action:'clear'});await draw({action:'interact'})
  await recorder.send('Input.dispatchKeyEvent',{type:'keyDown',key:'!',code:'Digit1',windowsVirtualKeyCode:49,modifiers:8});await recorder.send('Input.dispatchKeyEvent',{type:'keyUp',key:'!',code:'Digit1',windowsVirtualKeyCode:49,modifiers:8})
  await until(()=>overlay.evaluate('document.querySelector(".recording-boundary").dataset.interactive==="true"'),'drawing shortcut')
  await draw({action:'interact'})
  await recorder.invoke('recording_action',{action:'start',options:{fps:16,delay:0,recordKeys:false}});await phase('recording');await pause(300)
  await recorder.evaluate('document.querySelector("[aria-label=重新录制]").click();true')
  await until(()=>recorder.evaluate('!!document.querySelector("[role=alertdialog]")'),'restart confirm')
  await recorder.evaluate('document.querySelector("[role=alertdialog] .primary").click();true');await phase('ready')
  assert.equal((await status()).frames,0);check('荧光笔保持半透明、橡皮恢复透明、工具快捷键和录制中重录正常')
  if(!primary){
    await recorder.evaluate(`window.__TAURI_INTERNALS__.invoke('recording_action',{action:'close'});true`)
    await until(async()=>!(await discover()).some(t=>t.url.includes('window=recording')),'close')
    await begin({x:2560,y:156,width:1920,height:1080});await draw({action:'variant',value:'rect'});await pause(250)
    const fullToolbar=windows().find(w=>w.Title==='录屏 · bShot')
    const g=JSON.parse(input(host.pid,fullToolbar.Handle,'geometry'))
    const point=JSON.parse(ps('recording-monitor-native.ps1',['-ProcessId',host.pid,'-WindowHandle',fullToolbar.Handle,'-X',g.x+g.leftInset+200,'-Y',g.y+g.topInset+20,'-Inspect']))
    assert.equal(point.root,fullToolbar.Handle);report.fullscreenGeometry=g;check('全屏绘制获得焦点后，操作栏仍在绘制层上方且可点击')
  }
  report.ok=true
}catch(error){report.ok=false;report.error=error.stack;process.exitCode=1;console.error(error);try{report.text=await recorder.evaluate('document.body.innerText');report.overlayText=await overlay.evaluate('document.body.innerText');await shot(recorder,'failure');await shot(overlay,'failure-overlay')}catch{}}
finally{await writeReviewReport(root, report);await writeFile(join(root,'host.log'),log);await writeFile(join(fixtureDir,'stop'),'stop');try{await main?.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'});true`)}catch{}for(const page of pages)page.socket.close();console.log('Report: '+root)}
