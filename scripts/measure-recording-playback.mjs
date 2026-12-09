import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
import {verifyPlayback} from './lib/recording-playback-test.mjs'
const root=resolve(`artifacts/recording-playback/${process.argv[2]??Date.now()}`),data=join(root,'data'),fixtureDir=join(root,'fixture')
await mkdir(data,{recursive:true});await mkdir(fixtureDir,{recursive:true})
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:'',screenshot:{windowSnapping:false}}))
const build=JSON.parse(await readFile('artifacts/debug-test/build.json','utf8')),pages=[],report={build}
const fixture=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts/recording-fixture.ps1'),'-Directory',fixtureDir],{windowsHide:true,stdio:'ignore'})
const fixtureInfo=await until(async()=>{try{return JSON.parse(await readFile(join(fixtureDir,'fixture.json'),'utf8'))}catch{return false}},'fixture')
const topmost=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts/window-input-native.ps1'),'-ProcessId',String(fixture.pid),'-WindowHandle',String(fixtureInfo.handle),'-Action','topmost'],{windowsHide:true,encoding:'utf8'})
assert.equal(topmost.status,0,topmost.stderr)
let main,recorder,log=''
const host=spawn(build.executable,[],{windowsHide:true,env:{...process.env,BSHOT_DATA_DIR:data,WEBVIEW2_USER_DATA_FOLDER:join(data,'webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=0'},stdio:['ignore','pipe','pipe']})
host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
const discover=()=>targets([data])
async function pageFor(kind){const t=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')===kind),kind,60000);const p=await connect(t);p.target=t;pages.push(p);return p}
try{
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main',60000));pages.push(main);await until(()=>main.evaluate('!!document.querySelector(".dashboard")'),'dashboard')
  await main.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'record-screen'});true`)
  const selection=await pageFor('frozen-screen');await until(()=>selection.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'selection')
  const info=await selection.invoke('get_frozen_screen_info',{id:new URL(selection.target.url).searchParams.get('request')})
  const x=(200-info.origin[0])/info.scale,y=(230-info.origin[1])/info.scale
  const width=Number(process.argv[3]??960),height=Number(process.argv[4]??540)
  for(const [type,x1,y1] of [['mousePressed',x,y],['mouseMoved',x+width/info.scale,y+height/info.scale],['mouseReleased',x+width/info.scale,y+height/info.scale]])await selection.send('Input.dispatchMouseEvent',{type,x:x1,y:y1,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
  recorder=await pageFor('recording');await until(()=>recorder.evaluate('!!document.querySelector(".capture-controls")'),'toolbar')
  await recorder.invoke('recording_action',{action:'start',options:{fps:60,delay:0,recordKeys:false}})
  await until(async()=>(await recorder.invoke('recording_status')).phase==='recording','recording')
  await pause(5500);await recorder.invoke('recording_action',{action:'stop'})
  report.capture=await until(async()=>{const s=await recorder.invoke('recording_status');return s.phase==='playback'&&s},'playback',60000)
  report.captureFps=report.capture.frames/report.capture.duration
  await until(()=>recorder.evaluate('!!document.querySelector(".preview-stage img,.playback-canvas[data-frame]")'),'preview',60000)
  const edit={start:0,end:report.capture.duration,speed:1,cursor:true,clicks:true,keys:true,letters:false,cursorSize:24,effectSize:32,color:'#3b9eff'}
  if(!process.argv.includes('--skip-legacy'))report.legacyFrameMs=await recorder.evaluate(`(async()=>{const ms=[];for(let i=0;i<8;i++){const start=performance.now();await window.__TAURI_INTERNALS__.invoke('recording_frame',{time:i*.1,edit:${JSON.stringify(edit)}});ms.push(performance.now()-start)}return ms})()`)
  await recorder.evaluate(`(()=>{
    window.__playbackTimes=[];window.__presentedIndices=[];
    const img=document.querySelector('.preview-stage img'),canvas=document.querySelector('.playback-canvas');
    if(img)img.addEventListener('load',()=>window.__playbackTimes.push(performance.now()));
    else{
      let last=canvas.dataset.frame;window.__presentedIndices.push(Number(last));window.__playbackTimes.push(performance.now());
      window.__frameObserver=new MutationObserver(()=>{const index=canvas.dataset.frame;if(index!==last){last=index;window.__presentedIndices.push(Number(index));window.__playbackTimes.push(performance.now())}});
      window.__frameObserver.observe(canvas,{attributes:true,attributeFilter:['data-frame']});
    }
    document.querySelector('[aria-label=播放回放]').click();return true
  })()`)
  const began=performance.now();await until(()=>recorder.evaluate('!!document.querySelector("[aria-label=播放回放]")'),'playback ended',60000);report.playWallMs=performance.now()-began
  const times=await recorder.evaluate('window.__frameObserver?.disconnect();window.__playbackTimes');report.presented=times.length;report.presentFps=times.length/(report.playWallMs/1000);report.gaps=times.slice(1).map((v,i)=>v-times[i]);report.gaps.sort((a,b)=>a-b);report.p95Gap=report.gaps[Math.floor(report.gaps.length*.95)]
  report.presentedIndices=await recorder.evaluate('window.__presentedIndices');report.skippedFrames=report.capture.frames-new Set(report.presentedIndices).size
  report.text=await recorder.evaluate('document.querySelector(".error")?.textContent??""');assert.equal(report.text,'')
  const shot=await recorder.send('Page.captureScreenshot',{format:'png'});await writeFile(join(root,'playback.png'),Buffer.from(shot.data,'base64'))
  console.log(JSON.stringify({captureFps:report.captureFps,presentFps:report.presentFps,presented:report.presented,skippedFrames:report.skippedFrames,p95Gap:report.p95Gap,legacyFrameMs:report.legacyFrameMs,root},null,2))
  if(process.argv.includes('--verify'))report.checks=await verifyPlayback(main,recorder,report.capture,{restart:true})
  report.ok=true
}catch(error){report.error=error.stack;process.exitCode=1;console.error(error)}
finally{await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));await writeFile(join(root,'host.log'),log);await writeFile(join(fixtureDir,'stop'),'stop');try{await main?.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'});true`)}catch{}for(const p of pages)p.socket.close()}
