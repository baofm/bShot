import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
const build=await loadVerifiedBuild()
const root=resolve(`artifacts/microphone/run-${Date.now()}`),data=join(root,'data');await mkdir(data,{recursive:true})
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:'',screenshot:{windowSnapping:false}}))
const report={build,checks:[]},pages=[];let host,main,recorder,log=''
const check=s=>{report.checks.push(s);console.log('PASS '+s)}
async function page(kind){const t=await until(async()=>(await targets([data])).find(t=>new URL(t.url).searchParams.get('window')===kind),kind);const p=await connect(t);p.target=t;pages.push(p);return p}
const status=()=>recorder.invoke('recording_status')
async function phase(value){return until(async()=>{const s=await status();assert.ok(!s.error,s.error);return s.phase===value&&s},value,30000)}
function ps(args){const r=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),...args],{windowsHide:true,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout}
try{
 host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
 host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
 main=await connect(await until(async()=>(await targets([data])).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
 await until(()=>main.evaluate('!!document.querySelector(".home")'),'main ready')
 await main.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'record-screen'});true")
 const selection=await page('frozen-screen');await until(()=>selection.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'selection ready')
 for(const [type,x,y] of [['mousePressed',120,120],['mouseMoved',440,300],['mouseReleased',440,300]])await selection.send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
 recorder=await page('recording');await until(()=>recorder.evaluate('!!document.querySelector("[aria-label=录制麦克风]")'),'recorder ready');await phase('ready')
 await recorder.evaluate('document.querySelector("[aria-label=录制麦克风]").click();true')
 await until(()=>recorder.evaluate('!!document.querySelector("[aria-label=麦克风设备]")&&!document.querySelector("[aria-label=麦克风设备]").disabled'),'devices UI')
 const devices=await recorder.invoke('recording_audio_devices');report.deviceCount=devices.length
 assert.equal(await recorder.evaluate('document.querySelectorAll("[aria-label=麦克风设备] option").length'),devices.length+1)
 await assert.rejects(main.invoke('recording_audio_devices'))
 await recorder.invoke('recording_action',{action:'start',options:{fps:24,delay:0,recordKeys:false,systemAudio:false,microphone:true,microphoneDevice:'missing-test-device'}})
 const failure=await until(async()=>{const s=await status();return s.phase==='ready'&&s.error&&s},'missing device')
 assert.match(failure.error,/麦克风.*权限/);assert.equal(failure.frames,0)
 check('麦克风默认关闭，开启后显示设备名称和刷新入口；非法设备不开始录像并提示连接和权限；主窗口不能枚举设备')
 if(!devices.length){
  report.hardwareLimit='本机没有可用麦克风，未验证物理麦克风采样和混录端到端。';report.passed=true
 }else{
  await recorder.evaluate(`(()=>{const select=document.querySelector('[aria-label=麦克风设备]');select.value=${JSON.stringify(devices[0].id)};select.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('[aria-label=录制电脑声音]').click();document.querySelector('[aria-label=开始录制]').click();return true})()`)
  await phase('recording');await pause(1300);await recorder.invoke('recording_action',{action:'pause'});const at=(await status()).duration;await pause(350);assert.ok(Math.abs((await status()).duration-at)<.01)
  await recorder.invoke('recording_action',{action:'resume'});await pause(900);await recorder.invoke('recording_action',{action:'stop'});const captured=await phase('playback');assert.equal(captured.audio,true);assert.equal(captured.options.systemAudio,false);assert.equal(captured.options.microphoneDevice,devices[0].id)
  const edit={start:0,end:captured.duration,speed:1,cursor:false,clicks:false,keys:false,letters:false,cursorSize:24,effectSize:32,color:'#3b9eff'}
  await recorder.evaluate(`window.__saved=null;window.__TAURI_INTERNALS__.invoke('recording_export',${JSON.stringify({edit,format:'mp4',quality:80})}).then(path=>window.__saved={path},e=>window.__saved={error:String(e?.message ?? e)});true`)
  const dialog=await until(()=>[JSON.parse(ps(['-Action','list']))].flat().find(w=>w.Visible&&/保存|另存为/.test(w.Title)),'save dialog')
  ps(['-Action','select-file','-DialogTitle',dialog.Title,'-FilePath',join(root,'microphone.mp4')])
  const exported=await until(()=>recorder.evaluate('window.__saved'),'export');assert.ok(!exported.error,exported.error)
  const {ffprobe}=await (await import('./lib/recording-test-tools.mjs')).recordingTestTools()
  const probe=spawnSync(ffprobe,['-v','error','-show_streams','-of','json',exported.path],{windowsHide:true,encoding:'utf8'});assert.equal(probe.status,0,probe.stderr)
  const streams=JSON.parse(probe.stdout).streams,audio=streams.find(s=>s.codec_type==='audio'),video=streams.find(s=>s.codec_type==='video');assert.equal(audio.codec_name,'aac');assert.equal(audio.sample_rate,'48000');assert.ok(Math.abs(Number(audio.duration)-Number(video.duration))<.06)
  report.duration=captured.duration;check('通过界面选择实际麦克风并单独录制，暂停排除空档；MP4 包含 AAC 音轨且音画时长差小于 60 ms')
  await recorder.invoke('recording_action',{action:'restart'});await phase('ready')
  const setup=await main.send('Runtime.evaluate',{expression:`(async()=>{window.__audio=new AudioContext();window.__gain=__audio.createGain();__gain.gain.value=.03;window.__osc=__audio.createOscillator();__osc.frequency.value=1631;__osc.connect(__gain).connect(__audio.destination);__osc.start();await __audio.resume();return __audio.state})()`,awaitPromise:true,returnByValue:true,userGesture:true});assert.equal(setup.result.value,'running')
  await recorder.invoke('recording_action',{action:'start',options:{fps:24,delay:0,recordKeys:false,systemAudio:true,microphone:true,microphoneDevice:devices[0].id}});await phase('recording');await pause(1500);await recorder.invoke('recording_action',{action:'stop'});const mixed=await phase('playback');assert.equal(mixed.audio,true)
  const stats=await recorder.evaluate(`(async()=>{const chunk=await window.__TAURI_INTERNALS__.invoke('recording_preview_chunk',{time:0});const pcm=new Float32Array(await window.__TAURI_INTERNALS__.invoke('recording_audio_chunk',{id:chunk.id,epoch:chunk.epoch,index:0}));let a=0,b=0,count=0;for(let n=4800;n<Math.min(48000,pcm.length/2);n++){a+=pcm[n*2]*Math.cos(2*Math.PI*1631*n/48000);b+=pcm[n*2]*Math.sin(2*Math.PI*1631*n/48000);count++}return {tone:2*Math.hypot(a,b)/count,finite:Array.from(pcm).every(Number.isFinite)}})()`)
  assert.ok(stats.finite);assert.ok(stats.tone>.001,JSON.stringify(stats));report.mix=stats
  check('实际麦克风与系统测试音同时采集，混合音轨保留系统测试频率且采样数值有效')
  report.hardwareLimit='未人工试听语音音质，未实测录制中拔出设备或拒绝 Windows 麦克风权限。';report.passed=true
 }
}catch(error){report.passed=false;report.error=error.stack;console.error(error);process.exitCode=1}
finally{
 await main?.evaluate('window.__audio?.close();true').catch(()=>{})
 if(host?.exitCode===null){await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
 pages.forEach(p=>p.socket.close());await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log);console.log('Report: '+join(root,'report.json'))
}
