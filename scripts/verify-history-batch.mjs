import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile,readdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
const build=await loadVerifiedBuild()
const root=resolve(`artifacts/history-batch/run-${Date.now()}`),data=join(root,'data'),records=join(data,'screenshots'),output=join(root,'exported')
await mkdir(records,{recursive:true});await mkdir(output)
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:'',save:{directory:output,template:'batch'}}))
const png=await readFile('src-tauri/icons/Square30x30Logo.png'),ids=['a','b','c'].map(c=>c.repeat(32))
for(const id of ids.slice(0,2)){
 const header=Buffer.from(JSON.stringify({id,width:30,height:30,updatedAt:Date.now(),favorite:true,document:{version:1,revision:0,objects:[]},originalBytes:png.length,renderedBytes:png.length,thumbnailBytes:png.length})),size=Buffer.alloc(4);size.writeUInt32LE(header.length)
 await writeFile(join(records,id+'.bshot'),Buffer.concat([Buffer.from('BTSHOT01'),size,header,png,png,png]))
}
await writeFile(join(records,ids[2]+'.bshot'),'broken')
await writeFile(join(output,'batch.png'),'existing')
let host,main,history,log='';const report={build,checks:[]},pages=[]
const check=s=>{report.checks.push(s);console.log('PASS '+s)}
const click=text=>history.evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}).click();true`)
try{
 host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
 host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
 main=await connect(await until(async()=>(await targets([data])).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
 await until(()=>main.evaluate('!!document.querySelector(".home")'),'main ready')
 await main.invoke('app_action',{action:'history'})
 history=await connect(await until(async()=>(await targets([data])).find(t=>t.url.includes('window=screenshot-history')),'history'));pages.push(history)
 await until(()=>history.evaluate('document.querySelectorAll("[data-history-id]").length===3'),'records')
 await assert.rejects(history.invoke('screenshot_history_batch',{action:'delete',ids:[ids[0],ids[0]]}))
 await assert.rejects(history.invoke('screenshot_history_batch',{action:'delete',ids:['../outside']}))
 await click('选择当前结果');await until(()=>history.evaluate('document.querySelectorAll(".history-select input:checked").length===3'),'selection')
 await click('导出所选')
 await until(()=>{
  const r=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action','accept-folder','-DialogTitle','选择批量导出目录'],{windowsHide:true,encoding:'utf8',timeout:15000})
  if(r.status===2)return false;assert.equal(r.status,0,r.stderr);return true
 },'export directory')
 await until(()=>history.evaluate('document.body.textContent.includes("导出完成：2 条成功，1 条失败")'),'export complete')
 assert.deepEqual((await readdir(output)).sort(),['batch (1).png','batch (2).png','batch.png'])
 assert.equal(await readFile(join(output,'batch.png'),'utf8'),'existing')
 for(const name of ['batch (1).png','batch (2).png'])assert.deepEqual(await readFile(join(output,name)),png)
 assert.match(await history.evaluate('document.querySelector("details").textContent'),new RegExp(ids[2]))
 check('真实目录对话框批量导出，两张图内容一致；同名自动编号不覆盖；损坏记录单独反馈且其他记录继续')
 await click('删除所选');await until(()=>history.evaluate('!!document.querySelector(".history-confirm")'),'confirmation')
 assert.match(await history.evaluate('document.querySelector(".history-confirm").textContent'),/收藏/)
 await click('取消');await pause(100);assert.equal((await readdir(records)).length,3)
 await click('删除所选');await click('确认删除所选')
 await until(()=>history.evaluate('document.querySelectorAll("[data-history-id]").length===0'),'deleted')
 assert.equal((await readdir(records)).length,0)
 check('多选计数、删除确认及取消有效，确认后可删除收藏与损坏记录；重复和非法标识被拒绝')
 report.passed=true
}catch(error){report.passed=false;report.error=error.stack;console.error(error);process.exitCode=1}
finally{
 if(host?.exitCode===null){await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
 pages.forEach(p=>p.socket.close());await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log);console.log('Report: '+join(root,'report.json'))
}
