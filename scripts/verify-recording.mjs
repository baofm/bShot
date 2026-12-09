import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile,stat} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
import {verifyPlayback} from './lib/recording-playback-test.mjs'
const build=await loadVerifiedBuild()
const root=resolve(`artifacts/recording-review/run-${Date.now()}`),data=join(root,'data'),fixtureDir=join(root,'fixture')
await mkdir(data,{recursive:true});await mkdir(fixtureDir)
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:'',screenshot:{windowSnapping:false}}))
const report={build,checks:[],exports:[]},pages=[];let host,fixture,main,recorder,fixtureInfo,log=''
function ps(file,args=[]){const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts',file),...args.map(String)],{windowsHide:true,encoding:'utf8',timeout:20000});assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout}
const windows=pid=>[JSON.parse(ps('window-test-native.ps1',['-ProcessId',pid,'-Action','list']))].flat()
const input=(pid,handle,action,args=[])=>ps('window-input-native.ps1',['-ProcessId',pid,'-WindowHandle',handle,'-Action',action,...args])
const discover=()=>targets([data])
const check=text=>{report.checks.push(text);console.log('PASS '+text)}
async function pageFor(kind){const target=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')===kind),kind,60000);const page=await connect(target);page.target=target;pages.push(page);await until(()=>page.evaluate('typeof window.__TAURI_INTERNALS__?.invoke==="function"'),'IPC '+kind);return page}
async function captureScreenshot(page,name){const shot=await page.send('Page.captureScreenshot',{format:'png'});await writeFile(join(root,name+'.png'),Buffer.from(shot.data,'base64'))}
const current=()=>recorder.invoke('recording_status')
async function phase(value){return until(async()=>{const s=await current();return s.phase===value&&s},'phase '+value,60000)}
async function begin(frozen=false){
  await main.evaluate(`window.__captureResult=null;window.__TAURI_INTERNALS__.invoke('app_action',{action:${JSON.stringify(frozen?'screenshot':'record-screen')}}).then(v=>window.__captureResult=v,e=>window.__captureResult={error:String(e?.message ?? e)});true`)
  const selection=await pageFor('frozen-screen')
  await until(()=>selection.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'frozen ready')
  const id=new URL(selection.target.url).searchParams.get('request')
  {
    const info=await selection.invoke('get_frozen_screen_info',{id})
    const x=(200-info.origin[0])/info.scale,y=(230-info.origin[1])/info.scale
    await selection.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1})
    await selection.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+600/info.scale,y:y+350/info.scale,button:'left',buttons:1})
    await selection.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+600/info.scale,y:y+350/info.scale,button:'left',buttons:0,clickCount:1})
    if(frozen){await until(()=>selection.evaluate('!!document.querySelector(".selection-tools")'),'selection toolbar');await selection.send('Input.dispatchKeyEvent',{type:'keyDown',key:'g',code:'KeyG',windowsVirtualKeyCode:71});await selection.send('Input.dispatchKeyEvent',{type:'keyUp',key:'g',code:'KeyG',windowsVirtualKeyCode:71})}
  }
  recorder=await pageFor('recording')
  await until(()=>recorder.evaluate('!!document.querySelector(".capture-controls")'),'recorder UI')
  await phase('ready')
  return recorder
}
async function exportFile(format,edit,name,cancel=false){
  await recorder.evaluate(`window.__exportResult=null;window.__TAURI_INTERNALS__.invoke('recording_export',${JSON.stringify({format,quality:80,edit})}).then(path=>window.__exportResult={path},e=>window.__exportResult={error:String(e?.message ?? e)});true`)
  const dialog=await until(()=>windows(host.pid).find(w=>w.Visible&&/另存为|保存/.test(w.Title)),'save dialog')
  ps('window-test-native.ps1',['-ProcessId',host.pid,'-Action','select-file','-DialogTitle',dialog.Title,'-FilePath',root])
  await pause(300)
  ps('window-test-native.ps1',['-ProcessId',host.pid,'-Action','select-file','-DialogTitle',dialog.Title,'-FilePath',`${name}.${format}`])
  if(cancel)await recorder.invoke('recording_action',{action:'cancel-export'})
  const result=await until(()=>recorder.evaluate('window.__exportResult'),'export '+format,180000)
  if(cancel){assert.match(result.error,/取消/);await assert.rejects(()=>stat(join(root,`${name}.${format}`)));return}
  assert.ok(!result.error,result.error);assert.ok(result.path)
  assert.ok((await stat(result.path)).size>100)
  report.exports.push({format,path:result.path,edit});return result.path
}
try{
  fixture=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts/recording-fixture.ps1'),'-Directory',fixtureDir],{windowsHide:true,stdio:'ignore'})
  fixtureInfo=await until(async()=>{try{return JSON.parse(await readFile(join(fixtureDir,'fixture.json'),'utf8'))}catch{return false}},'fixture')
  input(fixture.pid,fixtureInfo.handle,'topmost')
  host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main',60000));pages.push(main)
  await until(()=>main.evaluate('!!document.querySelector(".dashboard")'),'dashboard')
  await assert.rejects(()=>main.invoke('recording_status'))
  check('主界面不能越权读取录屏会话')
  await begin()
  assert.equal(await recorder.evaluate('!!document.querySelector(".error")'),false)
  const info=await main.invoke('get_app_info')
  await main.invoke('save_settings',{settings:{...info.settings,builtinShortcuts:{'recording.playPause':['F6']}}})
  await captureScreenshot(recorder,'01-ready')
  await recorder.invoke('recording_action',{action:'start',options:{fps:16,delay:2,recordKeys:true}})
  assert.equal((await current()).phase,'countdown')
  await phase('recording');await pause(1000)
  input(fixture.pid,fixtureInfo.handle,'activate-click',['-X',180,'-Y',160])
  report.clickTime=(await current()).duration
  input(fixture.pid,fixtureInfo.handle,'keys',['-Keys','CTRL+A'])
  const afterInput=await current();report.inputTime=afterInput.duration
  await pause(700)
  await recorder.send('Input.dispatchKeyEvent',{type:'keyDown',key:'F6',code:'F6',windowsVirtualKeyCode:117});await recorder.send('Input.dispatchKeyEvent',{type:'keyUp',key:'F6',code:'F6',windowsVirtualKeyCode:117})
  const before=await phase('paused')
  await writeFile(join(fixtureDir,'phase'),'B');await pause(1200)
  const paused=await current();assert.ok(Math.abs(paused.duration-before.duration)<.01)
  await writeFile(join(fixtureDir,'phase'),'C');await pause(100)
  await recorder.invoke('recording_action',{action:'resume'});await pause(1300)
  await recorder.invoke('recording_action',{action:'stop'});const stopped=await phase('playback');report.capture=stopped
  assert.ok(stopped.frames>10);assert.ok(!stopped.error,stopped.error)
  await until(()=>recorder.evaluate('!!document.querySelector(".playback-canvas[data-frame]")'),'preview image',60000)
  check('延迟开始、采样、暂停计时和继续录制成功')
  check('自定义录屏内置快捷键 F6 可暂停录制')
  await captureScreenshot(recorder,'02-playback')
  await recorder.evaluate(`(()=>{const el=document.querySelector('[aria-label="剪辑起点"]');el.value='0.5';el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`)
  await until(()=>recorder.evaluate('document.querySelector(".edit-values input").value==="0.50"'),'timeline start')
  await recorder.evaluate(`document.querySelector('.timeline-heading button').click();true`)
  await recorder.send('Input.dispatchKeyEvent',{type:'keyDown',key:'F6',code:'F6',windowsVirtualKeyCode:117});await recorder.send('Input.dispatchKeyEvent',{type:'keyUp',key:'F6',code:'F6',windowsVirtualKeyCode:117})
  await until(()=>recorder.evaluate('!!document.querySelector("[aria-label=暂停回放]")'),'playback started');await pause(300)
  await recorder.send('Input.dispatchKeyEvent',{type:'keyDown',key:'F6',code:'F6',windowsVirtualKeyCode:117});await recorder.send('Input.dispatchKeyEvent',{type:'keyUp',key:'F6',code:'F6',windowsVirtualKeyCode:117})
  check('时间轴起点调整、重置剪辑和自定义快捷键回放成功')
  report.playbackChecks=await verifyPlayback(main,recorder,stopped)
  const base={start:0,end:stopped.duration,speed:1,cursor:false,clicks:false,keys:false,letters:false,cursorSize:24,effectSize:32,color:'#3b9eff'}
  const at=Math.min(stopped.duration-.05,report.inputTime)
  const fetchFrame=async(edit,name)=>{const array=await recorder.evaluate(`(async()=>Array.from(new Uint8Array(await window.__TAURI_INTERNALS__.invoke('recording_frame',${JSON.stringify({time:at,edit})}))))()`);await writeFile(join(root,name+'.png'),Buffer.from(array));return Buffer.from(array)}
  const plain=await fetchFrame(base,'03-no-effects');const effects=await fetchFrame({...base,cursor:true,clicks:true,keys:true},'04-effects');assert.notDeepEqual(plain,effects)
  const keysOnly=await fetchFrame({...base,keys:true},'05-keys-only');assert.notDeepEqual(plain,keysOnly)
  const clickFrame=async(edit)=>recorder.evaluate(`(async()=>Array.from(new Uint8Array(await window.__TAURI_INTERNALS__.invoke('recording_frame',${JSON.stringify({time:report.clickTime,edit})}))))()`)
  assert.notDeepEqual(await clickFrame(base),await clickFrame({...base,clicks:true}))
  check('同一原始画面可在回放时独立开关键鼠效果')
  const full=await exportFile('gif',base,'full')
  const trim={...base,start:Math.min(.5,stopped.duration/4),end:stopped.duration-.25,speed:2,cursor:true,clicks:true,keys:true}
  for(const format of ['gif','webp','mp4'])await exportFile(format,trim,'trimmed-2x')
  report.full=full;check('完整 GIF 与剪辑倍速后的 GIF、WebP、MP4 均通过真实保存对话框导出')
  await exportFile('mp4',{...base,speed:.2,cursor:true,clicks:true,keys:true},'cancelled',true);check('取消导出会终止编码并清理临时文件')
  const window=windows(host.pid).find(w=>w.Title==='录屏 · bShot')
  ps('close-test-window.ps1',['-ProcessId',host.pid,'-WindowHandle',window.Handle]);await until(()=>recorder.evaluate('!!document.querySelector("[role=alertdialog]")'),'close confirmation')
  await recorder.evaluate(`document.querySelector('[role=alertdialog] button').click();true`);assert.equal((await current()).phase,'playback');check('关闭前确认丢弃，取消关闭仍可继续编辑')
  await recorder.invoke('recording_action',{action:'restart'});await phase('ready')
  await recorder.invoke('recording_action',{action:'start',options:{fps:16,delay:5,recordKeys:false}})
  await recorder.invoke('recording_action',{action:'stop'});await phase('ready');assert.equal((await current()).frames,0)
  await recorder.evaluate(`window.__TAURI_INTERNALS__.invoke('recording_action',{action:'close'});true`);await until(async()=>!(await discover()).some(t=>t.url.includes('window=recording')),'closed')
  await begin(true);await recorder.evaluate(`window.__TAURI_INTERNALS__.invoke('recording_action',{action:'close'});true`);check('重新录制、取消倒计时、从截图选区进入录屏及关闭均成功')
  report.ok=true
}catch(error){report.ok=false;report.error=error.stack;try{report.captureResult=await main.evaluate('window.__captureResult');report.mainText=await main.evaluate('document.body.innerText')}catch{}process.exitCode=1;console.error(error)}
finally{
  await writeReviewReport(root, report);await writeFile(join(root,'host.log'),log)
  await writeFile(join(fixtureDir,'stop'),'stop')
  try{await main?.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'});true`)}catch{}
  for(const page of pages)page.socket.close()
  console.log('Report: '+root)
}
