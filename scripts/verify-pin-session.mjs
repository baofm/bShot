import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdir,readFile,writeFile,readdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {connect,targets,until,pause} from './lib/webview-test.mjs'
const build=await loadVerifiedBuild()
const root=resolve(`artifacts/pin-session/run-${Date.now()}`),data=join(root,'data'),records=join(data,'screenshots'),session=join(data,'pin-session','session.json')
await mkdir(records,{recursive:true})
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:'',restorePins:true}))
const png=await readFile('src-tauri/icons/Square30x30Logo.png'),id='a'.repeat(32),header=Buffer.from(JSON.stringify({id,width:30,height:30,updatedAt:Date.now(),document:{version:1,revision:0,objects:[]},originalBytes:png.length,renderedBytes:png.length,thumbnailBytes:png.length})),size=Buffer.alloc(4);size.writeUInt32LE(header.length)
await writeFile(join(records,id+'.bshot'),Buffer.concat([Buffer.from('BTSHOT01'),size,header,png,png,png]))
const report={build,checks:[]},pages=[];let host,main,log=''
const check=s=>{report.checks.push(s);console.log('PASS '+s)}
async function launch(){
 host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
 host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
 main=await connect(await until(async()=>(await targets([data])).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
 await until(()=>main.evaluate('!!document.querySelector(".home")'),'main ready')
}
async function stop(force=false){
 if(host?.exitCode===null&&host.signalCode===null){if(force)host.kill();else await main.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true");await until(()=>host.exitCode!==null||host.signalCode!==null,'exit',10000)}
 pages.splice(0).forEach(p=>p.socket.close());await pause(400)
}
async function pins(count){
 const found=await until(async()=>{const list=(await targets([data])).filter(t=>t.url.includes('window=image'));return list.length===count&&list},'pin count')
 const result=[];for(const target of found){const p=await connect(target);pages.push(p);await until(()=>p.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'),'pin ready');result.push(p)}return result
}
async function manifest(){try{return JSON.parse(await readFile(session,'utf8'))}catch{return null}}
try{
 await launch();await main.invoke('app_action',{action:'history'})
 const history=await connect(await until(async()=>(await targets([data])).find(t=>t.url.includes('window=screenshot-history')),'history'));pages.push(history)
 await history.invoke('screenshot_history_action',{action:'pin',id});await history.invoke('screenshot_history_action',{action:'pin',id})
 const [one,two]=await pins(2)
 await one.invoke('preview_image_action',{action:'toggle-lock'});await one.invoke('preview_image_action',{action:'toggle-collapse'});await one.invoke('pin_opacity',{value:.6})
 await two.invoke('preview_image_action',{action:'toggle-click-through'})
 await main.invoke('app_action',{action:'toggle-pins'})
 const saved=await until(async()=>{const m=await manifest();return m?.entries.length===2&&m.entries.every(e=>e.hidden)&&m.entries.some(e=>e.opacity===.6)&&m},'saved')
 assert.equal((await readdir(join(data,'pin-session'))).filter(n=>n.endsWith('.png')).length,1,'same image deduplicated')
 await stop(true)
 saved.entries.push({...saved.entries[0],image:'0'.repeat(64)+'.png'})
 await writeFile(session,JSON.stringify(saved))
 await launch();const restored=await pins(2)
 const states=await Promise.all(restored.map(p=>p.invoke('preview_image_action',{action:'window-state'})))
 assert.ok(states.some(s=>s.windowState.locked&&s.windowState.collapsed));assert.ok(states.some(s=>s.windowState.clickThrough))
 const opacities=await Promise.all(restored.map(p=>p.evaluate('document.querySelector(".image-preview-content").style.opacity')));assert.ok(opacities.includes('0.6'))
 const current=await until(async()=>{const m=await manifest();return m?.entries.length===2&&m},'restored manifest')
 for(const e of saved.entries.slice(0,2)){const actual=current.entries.find(x=>x.state.locked===e.state.locked);assert.deepEqual(actual.position,e.position);assert.deepEqual(actual.size,e.size);assert.equal(actual.hidden,true)}
 check('强制结束进程后恢复两张图片、位置尺寸、透明度、锁定、折叠、穿透与隐藏；相同图片只存一份；损坏条目跳过')
 await main.invoke('app_action',{action:'toggle-pins'});await main.invoke('app_action',{action:'restore-pin-input'})
 await restored[0].evaluate("window.__TAURI_INTERNALS__.invoke('preview_image_action',{action:'close'}).catch(()=>{});true")
 await until(async()=>(await manifest())?.entries.length===1,'closed removed')
 await stop();await launch();await pins(1)
 check('关闭一张后从恢复清单移除，正常退出再启动仅恢复剩余图片')
 const settings=(await main.invoke('get_app_info')).settings;await main.invoke('save_settings',{settings:{...settings,restorePins:false}})
 await until(async()=>{try{await readFile(session);return false}catch{return true}},'disabled cleaned')
 assert.equal((await readdir(join(data,'pin-session'))).length,0)
 await stop();await launch();await pause(1200)
 assert.equal((await targets([data])).filter(t=>t.url.includes('window=image')).length,0)
 assert.equal((await readdir(records)).length,1)
 check('关闭恢复选项清除恢复数据，重启不打开贴图，截图历史保留')
 report.passed=true
}catch(error){report.passed=false;report.error=error.stack;console.error(error);process.exitCode=1}
finally{
 await stop().catch(()=>host?.kill());await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log);console.log('Report: '+join(root,'report.json'))
}
