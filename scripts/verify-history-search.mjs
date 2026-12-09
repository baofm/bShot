import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
import {prepareTestOcr} from './lib/ocr-test-plugin.mjs'
const build=await loadVerifiedBuild()
const root=resolve(`artifacts/history-search/run-${Date.now()}`),data=join(root,'data'),records=join(data,'screenshots')
await mkdir(records,{recursive:true})
await prepareTestOcr(data)
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:''}))
const fixture=join(root,'fixture.png'),script=join(root,'fixture.ps1')
await writeFile(script,`param([string]$OutputPath)
Add-Type -AssemblyName System.Drawing
$b=[Drawing.Bitmap]::new(800,200)
$g=[Drawing.Graphics]::FromImage($b);$g.Clear([Drawing.Color]::White)
$f=[Drawing.Font]::new('Arial',32)
$g.DrawString('BShot Invoice 12345',$f,[Drawing.Brushes]::Black,20,60)
$b.Save($OutputPath,[Drawing.Imaging.ImageFormat]::Png)
$f.Dispose();$g.Dispose();$b.Dispose()
`)
const made=spawnSync('powershell.exe',['-NoProfile','-File',script,'-OutputPath',fixture],{windowsHide:true,encoding:'utf8'})
assert.equal(made.status,0,made.stderr)
const png=await readFile(fixture)
for(let i=0;i<6;i++){
  const id=i.toString(16).padStart(32,'0'),header=Buffer.from(JSON.stringify({id,width:800,height:200,updatedAt:Date.now()-i*1000,document:{version:1,revision:0,objects:[]},originalBytes:png.length,renderedBytes:png.length,thumbnailBytes:png.length}))
  const size=Buffer.alloc(4);size.writeUInt32LE(header.length)
  await writeFile(join(records,id+'.bshot'),Buffer.concat([Buffer.from('BTSHOT01'),size,header,png,png,png]))
}
await writeFile(join(records,'f'.repeat(32)+'.bshot'),'broken')
const report={build,checks:[]},pages=[],discover=()=>targets([data])
let host,main,history,log=''
const check=text=>{report.checks.push(text);console.log('PASS '+text)}
const click=text=>history.evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b||b.disabled)throw Error('Missing button');b.click()})()`)
const query=value=>history.evaluate(`(()=>{const i=document.querySelector('input[type=search]');i.value=${JSON.stringify(value)};i.dispatchEvent(new Event('input',{bubbles:true}))})()`)
async function open(){await main.invoke('app_action',{action:'history'});history=await connect(await until(async()=>(await discover()).find(t=>t.url.includes('window=screenshot-history')),'history'));pages.push(history);await until(()=>history.evaluate('!!document.querySelector("article")&&!document.querySelector("header button").disabled'),'history ready')}
async function close(){
  const listed=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action','list'],{windowsHide:true,encoding:'utf8'})
  assert.equal(listed.status,0,listed.stderr)
  const window=[JSON.parse(listed.stdout)].flat().find(w=>w.Title==='截图历史 · bShot')
  const closed=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/close-test-window.ps1'),'-ProcessId',String(host.pid),'-WindowHandle',String(window.Handle)],{windowsHide:true,encoding:'utf8'})
  assert.equal(closed.status,0,closed.stderr)
  await until(async()=>!(await discover()).some(t=>t.url.includes('window=screenshot-history')),'closed');history.socket.close()
}
try{
  host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview'), { BSHOT_OCR_TIMINGS:'1' }),stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
  await until(()=>main.evaluate('!!document.querySelector(".home")'),'main ready');await open()
  assert.equal((await history.invoke('screenshot_history',{query:'Invoice'})).length,0)
  await click('建立文字索引');await until(()=>history.evaluate('document.body.textContent.includes("取消识别")'),'index started')
  await click('取消识别');await until(()=>history.evaluate('document.body.textContent.includes("已取消")&&!document.body.textContent.includes("取消识别")'),'cancelled',30000)
  const cancelled=(await history.invoke('screenshot_history')).filter(e=>e.indexed).length
  assert.ok(cancelled<6)
  await pause(800);assert.equal((await history.invoke('screenshot_history')).filter(e=>e.indexed).length,cancelled)
  check('取消索引停止后续识别，已完成结果保留，损坏记录不进入识别队列')
  await click('建立文字索引');await until(()=>history.evaluate('document.body.textContent.includes("索引完成")'),'index finished',60000)
  assert.equal((await history.invoke('screenshot_history')).filter(e=>e.indexed).length,6)
  await query('invoice');await until(()=>history.evaluate('document.querySelectorAll("article").length===6'),'OCR search')
  const requestCount=log.split('request acquired engine').length
  await query('12345');await until(()=>history.evaluate('document.querySelectorAll("article").length===6&&!document.body.textContent.includes("正在搜索")'),'numeric search')
  assert.equal(log.split('request acquired engine').length,requestCount,'search does not run OCR again')
  await query('does-not-exist');await until(()=>history.evaluate('document.querySelectorAll("article").length===0'),'no results')
  check('真实离线 OCR 可按英文与数字检索，重复搜索只读索引，无新识别请求')
  await close();await open();await query('invoice');await until(()=>history.evaluate('document.querySelectorAll("article").length===6'),'persisted search')
  const entries=await history.invoke('screenshot_history');assert.equal(entries.filter(e=>e.error).length,1)
  check('关闭重开保留索引，损坏历史不影响有效记录搜索')
  report.passed=true
}catch(e){report.passed=false;report.error=e.stack;console.error(e);process.exitCode=1}
finally{
  if(host?.exitCode===null){await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
  pages.forEach(p=>p.socket.close());await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log);console.log('Report: '+join(root,'report.json'))
}
