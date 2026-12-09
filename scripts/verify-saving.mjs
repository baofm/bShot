import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
const build=await loadVerifiedBuild()
const root=resolve(`artifacts/saving/run-${Date.now()}`),data=join(root,'data'),records=join(data,'screenshots'),output=join(root,'saved')
await mkdir(records,{recursive:true});await mkdir(output)
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:''}))
const png=await readFile('src-tauri/icons/Square30x30Logo.png'),width=png.readUInt32BE(16),height=png.readUInt32BE(20),id='a'.repeat(32)
const header=Buffer.from(JSON.stringify({id,width,height,updatedAt:Date.now(),document:{version:1,revision:0,objects:[]},originalBytes:png.length,renderedBytes:png.length,thumbnailBytes:png.length})),size=Buffer.alloc(4);size.writeUInt32LE(header.length)
await writeFile(join(records,id+'.bshot'),Buffer.concat([Buffer.from('BTSHOT01'),size,header,png,png,png]))
const report={build,checks:[]},pages=[],discover=()=>targets([data])
let host,main,log=''
const check=text=>{report.checks.push(text);console.log('PASS '+text)}
async function page(kind){const p=await connect(await until(async()=>(await discover()).find(t=>t.url.includes('window='+kind)),kind));pages.push(p);return p}
function dialog(action,title){return spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action',action,'-DialogTitle',title],{windowsHide:true,encoding:'utf8',timeout:15000})}
async function accept(title,expected){await until(()=>{const r=dialog('inspect-file',title);if(r.status===2)return false;assert.equal(r.status,0,r.stderr);const v=JSON.parse(r.stdout);assert.equal(v.filename,expected);return true},title);const r=dialog('accept-file',title);assert.equal(r.status,0,r.stderr)}
try{
  host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
  await until(()=>main.evaluate('!!document.querySelector(".home")'),'main ready')
  const settings=(await main.invoke('get_app_info')).settings
  await main.invoke('save_settings',{settings:{...settings,save:{directory:output,template:'review_{width}x{height}'}}})
  for(const template of ['../outside','CON','{unknown}'])await assert.rejects(main.invoke('save_settings',{settings:{...settings,save:{directory:output,template}}}))
  await assert.rejects(main.invoke('save_settings',{settings:{...settings,save:{directory:'relative',template:'image'}}}))
  assert.equal((await main.invoke('get_app_info')).settings.save.template,'review_{width}x{height}')
  await main.invoke('app_action',{action:'history'});const history=await page('screenshot-history')
  await history.invoke('screenshot_history_action',{action:'pin',id});const pin=await page('image')
  await until(()=>pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'),'pin ready')
  const name=`review_${width}x${height}.png`
  await pin.evaluate("window.__saved=null;window.__TAURI_INTERNALS__.invoke('preview_image_action',{action:'save'}).then(()=>window.__saved=true);true")
  await accept('保存为图片文件',name);await until(()=>pin.evaluate('window.__saved'),'pin saved')
  assert.deepEqual(await readFile(join(output,name)),png)
  check('默认目录和尺寸命名应用于真实贴图保存对话框，保存 PNG 与原图一致；非法路径和名称不写入设置')
  await history.invoke('screenshot_history_action',{action:'edit',id});const editor=await page('screenshot-editor')
  await until(()=>editor.evaluate('!!document.querySelector(".annotation-surface")'),'editor ready')
  await editor.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'s',code:'KeyS',ctrlKey:true}));true")
  await until(()=>dialog('inspect-file','保存截图').status===0,'editor save dialog')
  assert.equal(JSON.parse(dialog('inspect-file','保存截图').stdout).filename,name)
  const selected=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action','select-file','-DialogTitle','保存截图','-FilePath',join(output,'edited.png')],{windowsHide:true,encoding:'utf8'});assert.equal(selected.status,0,selected.stderr)
  await until(async()=>{try{return(await readFile(join(output,'edited.png'))).length>0}catch{return false}},'editor saved')
  check('截图编辑器使用相同默认目录和文件命名规则，仍可在系统对话框更改目标名称')
  await pin.evaluate("window.__saved=false;window.__TAURI_INTERNALS__.invoke('preview_image_action',{action:'save'}).then(()=>window.__saved=true);true")
  await accept('保存为图片文件',name);await pause(500)
  assert.equal(await pin.evaluate('window.__saved'),false,'existing file waits for overwrite confirmation')
  assert.deepEqual(await readFile(join(output,name)),png)
  // Close only the isolated test process's native dialogs via WM_CLOSE.
  const listed=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action','list'],{windowsHide:true,encoding:'utf8'})
  report.overwriteWindows=JSON.parse(listed.stdout)
  check('同名保存保持原文件并等待系统覆盖确认，未静默覆盖')
  report.passed=true
}catch(error){report.passed=false;report.error=error.stack;console.error(error);process.exitCode=1}
finally{
  if(host?.exitCode===null){await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
  pages.forEach(p=>p.socket.close());await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log);console.log('Report: '+join(root,'report.json'))
}
