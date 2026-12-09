import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile,stat,readdir} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
import {recordingTestTools} from './lib/recording-test-tools.mjs'
const root=resolve(`artifacts/recording-audio/run-${Date.now()}`),data=join(root,'data'),fixtureDir=join(root,'fixture')
await mkdir(data,{recursive:true});await mkdir(fixtureDir)
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:'',screenshot:{windowSnapping:false}}))
const build=await loadVerifiedBuild(),report={build,checks:[],exports:[]},pages=[]
let main,recorder,host,fixture,log=''
const {ffmpeg,ffprobe}=await recordingTestTools()
function ps(file,args=[]){const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts',file),...args.map(String)],{windowsHide:true,encoding:'utf8',timeout:20000});assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout}
const discover=()=>targets([data])
async function pageFor(kind){const t=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')===kind),kind,60000);const p=await connect(t);p.target=t;pages.push(p);return p}
const check=text=>{report.checks.push(text);console.log('PASS '+text)}
async function shot(name){const s=await recorder.send('Page.captureScreenshot',{format:'png'});await writeFile(join(root,name+'.png'),Buffer.from(s.data,'base64'))}
const status=()=>recorder.invoke('recording_status')
async function phase(value){return until(async()=>{const s=await status();assert.ok(!s.error,s.error);return s.phase===value&&s},value,60000)}
async function tone(frequency,phase){
  await main.evaluate(`window.__osc.frequency.value=${frequency};window.__gain.gain.value=${frequency?'.035':'0'};true`)
  if(phase)await writeFile(join(fixtureDir,'phase'),phase)
  return (await status()).duration
}
function samples(bytes){return new Float32Array(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength))}
function analyze(pcm,start,end){
  const a=Math.max(0,Math.round(start*48000)),b=Math.min(pcm.length,Math.round(end*48000));let sum=0
  for(let i=a;i<b;i++)sum+=pcm[i]**2
  const energy={}
  for(const f of [1631,2357,3181]){let x=0,y=0;for(let i=a;i<b;i++){const phase=2*Math.PI*f*(i-a)/48000;x+=pcm[i]*Math.cos(phase);y+=pcm[i]*Math.sin(phase)}energy[f]=2*Math.hypot(x,y)/(b-a)}
  return {rms:Math.sqrt(sum/(b-a)),energy}
}
function expectTone(pcm,start,end,f){const result=analyze(pcm,start,end);assert.ok(result.energy[f]>.001,JSON.stringify({start,end,f,...result}));for(const other of [1631,2357,3181].filter(v=>v!==f))assert.ok(result.energy[f]>result.energy[other]*8,JSON.stringify({f,...result}));return result}
async function exportFile(format,edit,name,hasAudio=true,cancel=false){
  await recorder.evaluate(`window.__result=null;window.__TAURI_INTERNALS__.invoke('recording_export',${JSON.stringify({format,quality:80,edit})}).then(path=>window.__result={path},e=>window.__result={error:String(e?.message ?? e)});true`)
  const dialog=await until(()=>[JSON.parse(ps('window-test-native.ps1',['-ProcessId',host.pid,'-Action','list']))].flat().find(w=>w.Visible&&/另存为|保存/.test(w.Title)),'save dialog')
  ps('window-test-native.ps1',['-ProcessId',host.pid,'-Action','select-file','-DialogTitle',dialog.Title,'-FilePath',root]);await pause(250)
  const began=performance.now();ps('window-test-native.ps1',['-ProcessId',host.pid,'-Action','select-file','-DialogTitle',dialog.Title,'-FilePath',`${name}.${format}`])
  let cancelledAt
  if(cancel){await until(async()=>(await status()).progress>.02,'AAC encoding began',60000);cancelledAt=performance.now();await recorder.invoke('recording_action',{action:'cancel-export'})}
  const result=await until(()=>recorder.evaluate('window.__result'),'export '+name,180000)
  if(cancel){report.cancelMs=performance.now()-cancelledAt;assert.ok(report.cancelMs<2000);assert.match(result.error,/取消/);await assert.rejects(()=>stat(join(root,`${name}.${format}`)));assert.ok(!(await readdir(root)).some(f=>f.startsWith('.bshot-recording-')));return}
  assert.ok(!result.error,result.error)
  const entry={name,format,edit,seconds:(performance.now()-began)/1000,path:result.path};report.exports.push(entry)
  const probe=spawnSync(ffprobe,['-v','error','-show_streams','-show_format','-of','json',result.path],{windowsHide:true,encoding:'utf8'});assert.equal(probe.status,0,probe.stderr);entry.probe=JSON.parse(probe.stdout)
  const audio=entry.probe.streams.find(s=>s.codec_type==='audio'),video=entry.probe.streams.find(s=>s.codec_type==='video')
  assert.equal(!!audio,hasAudio&&format==='mp4')
  if(format==='mp4')assert.ok(Math.abs(Number(video.duration)-(edit.end-edit.start)/edit.speed)<.06)
  if(audio){
    assert.equal(audio.codec_name,'aac');assert.equal(audio.channels,2);assert.equal(audio.sample_rate,'48000')
    assert.ok(Math.abs(Number(audio.duration)-Number(video.duration))<.06,JSON.stringify({audio:audio.duration,video:video.duration}))
    const path=join(root,name+'.f32');const decoded=spawnSync(ffmpeg,['-v','error','-y','-i',result.path,'-vn','-ac','1','-ar','48000','-f','f32le',path],{windowsHide:true,encoding:'utf8'});assert.equal(decoded.status,0,decoded.stderr)
    entry.pcm=path;return samples(await readFile(path))
  }
}
async function seek(time){await recorder.evaluate(`(()=>{const el=document.querySelector('.seek');el.value=${JSON.stringify(String(time))};el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);await until(()=>recorder.evaluate(`Math.abs(Number(document.querySelector('.playback-canvas').dataset.time)-${time})<.02`),'seek')}
async function userClick(selector){
  const point=await recorder.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  for(const type of ['mousePressed','mouseReleased'])await recorder.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1})
}
try{
  fixture=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',resolve('scripts/recording-fixture.ps1'),'-Directory',fixtureDir],{windowsHide:true,stdio:'ignore'})
  const info=await until(async()=>{try{return JSON.parse(await readFile(join(fixtureDir,'fixture.json'),'utf8'))}catch{return false}},'fixture')
  ps('window-input-native.ps1',['-ProcessId',fixture.pid,'-WindowHandle',info.handle,'-Action','topmost']);await writeFile(join(fixtureDir,'phase'),'B')
  host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']});host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main',60000));pages.push(main);await until(()=>main.evaluate('!!document.querySelector(".dashboard")'),'dashboard')
  const audioSetup=await main.send('Runtime.evaluate',{expression:`(async()=>{window.__audio=new AudioContext();window.__gain=__audio.createGain();__gain.gain.value=0;window.__osc=__audio.createOscillator();__osc.connect(__gain).connect(__audio.destination);__osc.start();await __audio.resume();return __audio.state})()`,awaitPromise:true,returnByValue:true,userGesture:true});assert.equal(audioSetup.result.value,'running')
  await main.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'record-screen'});true`)
  const selection=await pageFor('frozen-screen');await until(()=>selection.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'selection')
  const screen=await selection.invoke('get_frozen_screen_info',{id:new URL(selection.target.url).searchParams.get('request')}),x=(200-screen.origin[0])/screen.scale,y=(230-screen.origin[1])/screen.scale
  for(const [type,x1,y1] of [['mousePressed',x,y],['mouseMoved',x+960/screen.scale,y+540/screen.scale],['mouseReleased',x+960/screen.scale,y+540/screen.scale]])await selection.send('Input.dispatchMouseEvent',{type,x:x1,y:y1,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
  recorder=await pageFor('recording');await until(()=>recorder.evaluate('!!document.querySelector("[aria-label=录制电脑声音]")'),'audio control')
  assert.equal(await recorder.evaluate('document.querySelector("[aria-label=录制电脑声音]").getAttribute("aria-pressed")'),'true')
  report.toolbar=await recorder.evaluate(`(()=>{const r=document.querySelector('.capture-controls').getBoundingClientRect();return {width:r.width,overflow:document.querySelector('.annotation-primary').scrollWidth>r.width+1}})()`);assert.equal(report.toolbar.overflow,false)
  await shot('toolbar-audio')
  // Start through the UI to verify the new default is actually submitted.
  await until(()=>recorder.evaluate('document.querySelector("[aria-label=开始录制]")?.disabled===false'),'start enabled')
  await recorder.evaluate(`(()=>{const el=document.querySelector('[aria-label=帧率]');el.value='60';el.dispatchEvent(new Event('change',{bubbles:true}));return true})()`)
  await userClick('[aria-label="开始录制"]')
  await phase('recording');assert.equal((await status()).options.systemAudio,true);await pause(1000)
  report.toneStart=await tone(1631,'A');await pause(3500)
  await recorder.invoke('recording_action',{action:'pause'});report.pauseAt=(await status()).duration
  await tone(2357,'B');await pause(2200);assert.ok(Math.abs((await status()).duration-report.pauseAt)<.01)
  await tone(3181,'C');await pause(150);await recorder.invoke('recording_action',{action:'resume'})
  await until(async()=>(await status()).duration>=33.5,'long recording',45000)
  report.silenceAt=await tone(0,'B');await pause(500)
  await recorder.invoke('recording_action',{action:'stop'});report.capture=await phase('playback');assert.equal(report.capture.audio,true)
  check('工具栏默认开启电脑声音，录制/暂停/继续正常，停止后音轨可用')
  const chunk=await recorder.invoke('recording_preview_chunk',{time:0})
  await assert.rejects(()=>main.invoke('recording_audio_chunk',{id:chunk.id,epoch:chunk.epoch,index:0}))
  for(const args of [{id:'bad',epoch:chunk.epoch,index:0},{id:chunk.id,epoch:chunk.epoch+1,index:0},{id:chunk.id,epoch:chunk.epoch,index:999}])await assert.rejects(()=>recorder.invoke('recording_audio_chunk',args))
  check('音轨读取校验窗口来源、会话、代次和范围')
  await until(()=>recorder.evaluate('Array.from(document.querySelectorAll("audio.recording-audio")).some(a=>a.readyState>=3)'),'preview audio loaded')
  await shot('preview-audio')
  await seek(.5);await userClick('[aria-label="播放回放"]');await pause(900)
  report.preview=await recorder.evaluate(`(()=>{const a=Array.from(document.querySelectorAll('audio.recording-audio')).find(a=>!a.paused),c=document.querySelector('.playback-canvas');return {audio:a?.currentTime,video:Number(c.dataset.time),pitch:a?.preservesPitch}})()`)
  assert.ok(Math.abs(report.preview.audio-report.preview.video)<.15,JSON.stringify(report.preview));assert.equal(report.preview.pitch,true)
  await userClick('[aria-label="暂停回放"]');await pause(120);assert.equal(await recorder.evaluate('Array.from(document.querySelectorAll("audio.recording-audio")).every(a=>a.paused)'),true)
  await seek(15.5);await recorder.evaluate(`(()=>{const e=document.querySelector('.playback-controls select');e.value='2';e.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);await userClick('[aria-label="播放回放"]');await pause(650)
  report.boundary=await recorder.evaluate(`(()=>{const a=Array.from(document.querySelectorAll('audio.recording-audio')).find(a=>!a.paused);return {index:Number(a?.dataset.chunk),audio:a?Number(a.dataset.chunk)*16+a.currentTime:null,video:Number(document.querySelector('.playback-canvas').dataset.time),rate:a?.playbackRate}})()`)
  assert.equal(report.boundary.index,1);assert.equal(report.boundary.rate,2);assert.ok(Math.abs(report.boundary.audio-report.boundary.video)<.18,JSON.stringify(report.boundary))
  await userClick('[aria-label="静音回放"]');await pause(100);assert.equal(await recorder.evaluate('Array.from(document.querySelectorAll("audio.recording-audio")).every(a=>a.paused)'),true)
  await until(()=>recorder.evaluate('!!document.querySelector("[aria-label=播放回放]")'),'playback ended')
  await seek(33);await pause(200)
  // Tauri's invoke property is read-only; observe the underlying fetch transport.
  await recorder.evaluate(`(()=>{window.__audioPending=0;window.__audioMaxPending=0;const original=window.fetch;window.__restoreAudioFetch=()=>window.fetch=original;window.fetch=async function(url,...args){if(!String(url).endsWith('/recording_audio_chunk'))return original.call(this,url,...args);window.__audioMaxPending=Math.max(window.__audioMaxPending,++window.__audioPending);try{await new Promise(resolve=>setTimeout(resolve,120));return await original.call(this,url,...args)}finally{window.__audioPending--}};return true})()`)
  // Let each seek render so events cannot all collapse into one animation frame.
  // Delay audio IPC to exercise overlapping requests even on a fast local SSD.
  for(const time of [1,33,3,16.5,2,33.1,.5])await seek(time)
  await until(()=>recorder.evaluate('window.__audioPending===0'),'audio requests settled');report.seek=await recorder.evaluate('({maxPending:window.__audioMaxPending,elements:document.querySelectorAll("audio.recording-audio").length})');assert.ok(report.seek.maxPending>0&&report.seek.maxPending<=2&&report.seek.elements<=3,JSON.stringify(report.seek));await recorder.evaluate('window.__restoreAudioFetch();true')
  check('预览可听、暂停止声、2× 保持音调，跨 16 秒预取边界音画同步，静音正常')
  const edit={start:0,end:report.capture.duration,speed:1,cursor:true,clicks:true,keys:true,letters:false,cursorSize:24,effectSize:32,color:'#3b9eff'}
  const pcm=await exportFile('mp4',edit,'full')
  report.tones=[expectTone(pcm,report.toneStart+.4,report.pauseAt-.2,1631),expectTone(pcm,report.pauseAt+.4,report.silenceAt-.2,3181)]
  report.pauseLeak=0;for(let t=report.pauseAt-.4;t<report.pauseAt+2.8;t+=.1)report.pauseLeak=Math.max(report.pauseLeak,analyze(pcm,t,t+.1).energy[2357])
  assert.ok(report.pauseLeak<report.tones[0].energy[1631]*.35,JSON.stringify({pauseLeak:report.pauseLeak,reference:report.tones[0].energy[1631]}))
  assert.ok(analyze(pcm,.1,.7).energy[1631]<report.tones[0].energy[1631]*.35);assert.ok(analyze(pcm,report.silenceAt+.2,edit.end-.05).energy[3181]<report.tones[1].energy[3181]*.35)
  // Search 20 ms windows around the transition to check the shared clock.
  let onset=0;for(let t=.5;t<2;t+=.02){if(analyze(pcm,t,t+.04).energy[1631]>report.tones[0].energy[1631]*.65){onset=t;break}}
  assert.ok(Math.abs(onset-report.toneStart)<.15,JSON.stringify({onset,toneStart:report.toneStart}));report.onset=onset
  const visual=await recorder.evaluate(`(async()=>{for(let t=${report.toneStart-.15};t<${report.toneStart+.25};t+=.025){const bytes=await window.__TAURI_INTERNALS__.invoke('recording_frame',{time:t,edit:${JSON.stringify({...edit,cursor:false,clicks:false,keys:false})}});const b=await createImageBitmap(new Blob([bytes],{type:'image/png'}));const c=document.createElement('canvas');c.width=b.width;c.height=b.height;const x=c.getContext('2d');x.drawImage(b,0,0);b.close();const p=x.getImageData(50,120,1,1).data;if(p[2]>180&&p[0]<100)return t}return null})()`)
  assert.ok(visual!==null&&Math.abs(visual-onset)<.15,JSON.stringify({visual,onset}));report.visualOnset=visual
  check('MP4 包含 48 kHz 立体声 AAC，测试音起止正确，音画起点误差小于 150 ms，暂停期间的 2357 Hz 未混入')
  for(const speed of [2,.2]){
    const trimmed={...edit,start:report.toneStart+.4,end:Math.min(report.pauseAt-.2,report.toneStart+1.4),speed}
    const audio=await exportFile('mp4',trimmed,'trim-'+speed)
    expectTone(audio,.1,Math.min(.3,(trimmed.end-trimmed.start)/speed-.05),1631)
  }
  check('2× 和 0.2× 剪辑同时处理声音，保留原音调，音频/视频时长差小于 60 ms')
  await exportFile('gif',{...edit,end:1},'silent-gif',false);check('GIF 导出保留动图行为，不加入音轨')
  await exportFile('mp4',{...edit,speed:.2},'cancelled',true,true);check('包含 AAC 音轨的导出可及时取消并清理临时文件')
  await recorder.invoke('recording_action',{action:'restart'});await phase('ready');await pause(200)
  assert.equal(await recorder.evaluate('document.querySelectorAll("audio.recording-audio").length'),0)
  await assert.rejects(()=>recorder.invoke('recording_audio_chunk',{id:chunk.id,epoch:chunk.epoch,index:0}))
  await recorder.invoke('recording_action',{action:'start',options:{fps:24,delay:5,recordKeys:false,systemAudio:true}});await pause(100);await recorder.invoke('recording_action',{action:'stop'});const aborted=await phase('ready');assert.equal(aborted.audio,false);assert.equal(aborted.frames,0)
  await tone(1631,'A');await recorder.invoke('recording_action',{action:'start',options:{fps:24,delay:0,recordKeys:false,systemAudio:false}});await phase('recording');await pause(1000);await recorder.invoke('recording_action',{action:'stop'});const silent=await phase('playback');await tone(0)
  assert.equal(silent.audio,false);await exportFile('mp4',{...edit,end:silent.duration},'audio-disabled',false)
  check('重录释放音频预取和旧会话，关闭电脑声音后导出的 MP4 没有音轨')
  report.ok=true
}catch(error){report.error=error.stack;process.exitCode=1;console.error(error);try{report.state=await status();report.text=await recorder.evaluate('document.body.innerText')}catch{}}
finally{
  try{await main?.evaluate('window.__audio?.close();true')}catch{}
  await writeReviewReport(root, report);await writeFile(join(root,'host.log'),log);await writeFile(join(fixtureDir,'stop'),'stop')
  try{await main?.evaluate(`window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'});true`)}catch{}
  for(const page of pages)page.socket.close();console.log('Report: '+root)
}
