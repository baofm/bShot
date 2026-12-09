import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile,stat,readdir} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
const root=resolve(`artifacts/recording-export/${process.argv[2]??Date.now()}`),data=join(root,'data'),fixtureDir=join(root,'fixture')
const width=Number(process.argv[3]??960),height=Number(process.argv[4]??540),seconds=Number(process.argv[5]??30)
const build=JSON.parse(await readFile('artifacts/debug-test/build.json','utf8')),report={build,exports:[]},pages=[]
await mkdir(data,{recursive:true});await mkdir(fixtureDir,{recursive:true})
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:'',screenshot:{windowSnapping:false}}))
let main,recorder,log='',fixture,host
function ps(file,args=[]){const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts',file),...args.map(String)],{windowsHide:true,encoding:'utf8',timeout:20000});assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout}
const discover=()=>targets([data])
async function pageFor(kind){const t=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')===kind),kind,60000);const p=await connect(t);p.target=t;pages.push(p);return p}
const {ffmpeg,ffprobe}=await (await import('./lib/recording-test-tools.mjs')).recordingTestTools()
async function exportVideo(edit,name,cancel=false){
  await recorder.evaluate(`window.__exportResult=null;window.__TAURI_INTERNALS__.invoke('recording_export',${JSON.stringify({format:'mp4',quality:80,edit})}).then(path=>window.__exportResult={path},e=>window.__exportResult={error:String(e)});true`)
  const dialog=await until(()=>[JSON.parse(ps('window-test-native.ps1',['-ProcessId',host.pid,'-Action','list']))].flat().find(w=>w.Visible&&/另存为|保存/.test(w.Title)),'save dialog')
  ps('window-test-native.ps1',['-ProcessId',host.pid,'-Action','select-file','-DialogTitle',dialog.Title,'-FilePath',root])
  await pause(250)
  const began=performance.now()
  ps('window-test-native.ps1',['-ProcessId',host.pid,'-Action','select-file','-DialogTitle',dialog.Title,'-FilePath',`${name}.mp4`])
  let cancelledAt
  if(cancel){
    await until(async()=>(await recorder.invoke('recording_status')).progress>.01,'encoding started before cancellation',60000)
    cancelledAt=performance.now();await recorder.invoke('recording_action',{action:'cancel-export'})
  }
  let lastLog=0;const progress=[]
  const result=await until(async()=>{
    const result=await recorder.evaluate('window.__exportResult');if(result)return result
    const elapsed=performance.now()-began
    const status=await recorder.invoke('recording_status');progress.push({seconds:elapsed/1000,value:status.progress})
    if(elapsed-lastLog>15000){lastLog=elapsed;console.log(`${name}: ${(elapsed/1000).toFixed(1)} s, ${Math.round(status.progress*100)}%`)}
    await pause(100);return false
  },'export '+name,1800000)
  const entry={name,edit,seconds:(performance.now()-began)/1000,...result,progress};report.exports.push(entry)
  if(cancel){entry.cancelMs=performance.now()-cancelledAt;assert.ok(entry.cancelMs<2000,`cancel took ${entry.cancelMs} ms`);assert.match(result.error,/取消/);await assert.rejects(()=>stat(join(root,`${name}.mp4`)));assert.equal((await readdir(root)).some(f=>f.startsWith('.bshot-recording-')),false);console.log(`PASS active encoding cancellation and cleanup (${entry.cancelMs.toFixed(0)} ms)`);return}
  assert.ok(!result.error,result.error)
  assert.ok(progress.every((p,i)=>p.value>=0&&p.value<=1&&(i===0||p.value>=progress[i-1].value)),'progress is monotonic')
  assert.equal((await recorder.invoke('recording_status')).progress,1)
  entry.bytes=(await stat(result.path)).size
  const probe=spawnSync(ffprobe,['-v','error','-show_streams','-show_format','-of','json',result.path],{windowsHide:true,encoding:'utf8'});assert.equal(probe.status,0,probe.stderr)
  entry.probe=JSON.parse(probe.stdout);const video=entry.probe.streams.find(s=>s.codec_type==='video')
  assert.equal(video.codec_name,'h264');assert.equal(video.width,Math.ceil(width/2)*2);assert.equal(video.height,Math.ceil(height/2)*2)
  assert.equal(video.pix_fmt,'yuv420p');assert.equal(Number(video.nb_frames),Math.ceil((edit.end-edit.start)/edit.speed*60));assert.ok(Math.abs(Number(video.duration)-(edit.end-edit.start)/edit.speed)<.04)
  console.log(JSON.stringify({name,seconds:entry.seconds,frames:video.nb_frames,bytes:entry.bytes}))
  const decode=spawnSync(ffmpeg,['-v','error','-i',result.path,'-f','null','-'],{windowsHide:true,encoding:'utf8',timeout:120000});assert.equal(decode.status,0,decode.stderr)
  const effectAt=Math.max(0,(report.inputTime+.1-edit.start)/edit.speed)
  for(const time of [...new Set([effectAt,Math.min(5,(edit.end-edit.start)/edit.speed/2),Math.max(0,(edit.end-edit.start)/edit.speed-.1)])].filter(t=>t<(edit.end-edit.start)/edit.speed)){
    const sample=join(root,`${name}-${time.toFixed(2)}.png`)
    const shot=spawnSync(ffmpeg,['-v','error','-y','-ss',String(time),'-i',result.path,'-frames:v','1',sample],{windowsHide:true,encoding:'utf8'});assert.equal(shot.status,0,shot.stderr)
    const sourceTime=edit.start+Math.ceil(time*60)/60*edit.speed
    const bytes=await recorder.evaluate(`(async()=>Array.from(new Uint8Array(await window.__TAURI_INTERNALS__.invoke('recording_frame',${JSON.stringify({time:Math.min(sourceTime,edit.end),edit})}))))()`)
    const reference=join(root,`${name}-${time.toFixed(2)}-reference.png`);await writeFile(reference,Buffer.from(bytes))
    const similarity=spawnSync(ffmpeg,['-hide_banner','-i',sample,'-i',reference,'-filter_complex',`[0:v]crop=${width}:${height}:0:0:exact=1,scale=${Math.min(1280,width)}:${Math.round(height*Math.min(1,1280/width))}[a];[a][1:v]ssim`,'-f','null','-'],{windowsHide:true,encoding:'utf8'});assert.equal(similarity.status,0,similarity.stderr)
    const score=Number(similarity.stderr.match(/All:([\d.]+)/)?.[1]);assert.ok(score>.94,`export differs from source at ${time}: SSIM=${score}`)
    entry.samples??=[];entry.samples.push({time,sourceTime,ssim:score})
  }
}
try{
  fixture=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts/recording-fixture.ps1'),'-Directory',fixtureDir],{windowsHide:true,stdio:'ignore'})
  const fixtureInfo=await until(async()=>{try{return JSON.parse(await readFile(join(fixtureDir,'fixture.json'),'utf8'))}catch{return false}},'fixture')
  ps('window-input-native.ps1',['-ProcessId',fixture.pid,'-WindowHandle',fixtureInfo.handle,'-Action','topmost'])
  host=spawn(build.executable,[],{windowsHide:true,env:{...process.env,BSHOT_DATA_DIR:data,BSHOT_EXPORT_TIMINGS:'1',WEBVIEW2_USER_DATA_FOLDER:join(data,'webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=0'},stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main',60000));pages.push(main);await until(()=>main.evaluate('!!document.querySelector(".dashboard")'),'dashboard')
  await main.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'record-screen'});true`)
  const selection=await pageFor('frozen-screen');await until(()=>selection.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'selection')
  const info=await selection.invoke('get_frozen_screen_info',{id:new URL(selection.target.url).searchParams.get('request')})
  const x=(200-info.origin[0])/info.scale,y=(230-info.origin[1])/info.scale
  for(const [type,x1,y1] of [['mousePressed',x,y],['mouseMoved',x+width/info.scale,y+height/info.scale],['mouseReleased',x+width/info.scale,y+height/info.scale]])await selection.send('Input.dispatchMouseEvent',{type,x:x1,y:y1,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
  recorder=await pageFor('recording');await until(()=>recorder.evaluate('!!document.querySelector(".capture-controls")'),'toolbar')
  await recorder.invoke('recording_action',{action:'start',options:{fps:60,delay:0,recordKeys:true}})
  await until(async()=>(await recorder.invoke('recording_status')).phase==='recording','recording')
  await pause(1500)
  ps('window-input-native.ps1',['-ProcessId',fixture.pid,'-WindowHandle',fixtureInfo.handle,'-Action','activate-click','-X',180,'-Y',160])
  ps('window-input-native.ps1',['-ProcessId',fixture.pid,'-WindowHandle',fixtureInfo.handle,'-Action','keys','-Keys','CTRL+A'])
  report.inputTime=(await recorder.invoke('recording_status')).duration
  const remain=seconds-(await recorder.invoke('recording_status')).duration
  if(remain>0)await pause(remain*1000)
  await recorder.invoke('recording_action',{action:'stop'})
  report.capture=await until(async()=>{const s=await recorder.invoke('recording_status');return s.phase==='playback'&&s},'playback',60000)
  console.log(`Captured ${report.capture.duration.toFixed(2)} s / ${report.capture.frames} frames`)
  const edit={start:0,end:report.capture.duration,speed:1,cursor:true,clicks:true,keys:true,letters:false,cursorSize:24,effectSize:32,color:'#3b9eff'}
  await exportVideo(edit,'high-effects')
  if(process.argv.includes('--matrix')){
    await exportVideo({...edit,cursor:false,clicks:false,keys:false},'high-clean')
    await exportVideo({...edit,start:.5,end:Math.min(6,edit.end),speed:2},'trim-2x')
    await exportVideo({...edit,start:.5,end:1.5,speed:.2,cursor:false,clicks:false,keys:false},'trim-slow-clean')
    await exportVideo({...edit,speed:.2},'cancelled',true)
  }
  report.ok=true
}catch(error){report.error=error.stack;process.exitCode=1;console.error(error)}
finally{
  await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));await writeFile(join(root,'host.log'),log);await writeFile(join(fixtureDir,'stop'),'stop')
  try{await main?.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'});true`)}catch{}
  for(const page of pages)page.socket.close()
  console.log('Report: '+root)
}
