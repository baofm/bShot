import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {connect,targets,until} from './lib/webview-test.mjs'
const build=await loadVerifiedBuild()
const root=resolve(`artifacts/collage/run-${Date.now()}`),data=join(root,'data'),records=join(data,'screenshots')
await mkdir(records,{recursive:true})
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',closeAllPinsShortcut:''}))
await writeFile(join(root,'fixture.ps1'),`param([string]$Directory)
Add-Type -AssemblyName System.Drawing
foreach($spec in @(@(2,3,'Red','a'),@(3,1,'Lime','b'))){$b=[Drawing.Bitmap]::new($spec[0],$spec[1]);$g=[Drawing.Graphics]::FromImage($b);$g.Clear([Drawing.Color]::FromName($spec[2]));$b.Save((Join-Path $Directory ($spec[3]+'.png')),[Drawing.Imaging.ImageFormat]::Png);$g.Dispose();$b.Dispose()}
`)
const made=spawnSync('powershell.exe',['-NoProfile','-File',join(root,'fixture.ps1'),'-Directory',root],{windowsHide:true,encoding:'utf8'});assert.equal(made.status,0,made.stderr)
const ids=['a','b'].map(c=>c.repeat(32))
for(const [index,c] of ['a','b'].entries()){
 const png=await readFile(join(root,c+'.png')),header=Buffer.from(JSON.stringify({id:ids[index],width:png.readUInt32BE(16),height:png.readUInt32BE(20),updatedAt:Date.now()-index,document:{version:1,revision:0,objects:[]},originalBytes:png.length,renderedBytes:png.length,thumbnailBytes:png.length})),size=Buffer.alloc(4);size.writeUInt32LE(header.length)
 await writeFile(join(records,ids[index]+'.bshot'),Buffer.concat([Buffer.from('BTSHOT01'),size,header,png,png,png]))
}
const report={build,checks:[]},pages=[];let host,main,history,log=''
const check=s=>{report.checks.push(s);console.log('PASS '+s)}
const click=text=>history.evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}).click();true`)
try{
 host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
 host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
 main=await connect(await until(async()=>(await targets([data])).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
 await until(()=>main.evaluate('!!document.querySelector(".home")'),'main ready');await main.invoke('app_action',{action:'history'})
 history=await connect(await until(async()=>(await targets([data])).find(t=>t.url.includes('window=screenshot-history')),'history'));pages.push(history)
 await until(()=>history.evaluate('document.querySelectorAll("[data-history-id]").length===2'),'records')
 await click('选择当前结果');await click('拼接所选（2–20 张）')
 await until(()=>history.evaluate('document.querySelectorAll(".collage-order li").length===2'),'sources loaded')
 await history.evaluate(`(()=>{const s=document.querySelectorAll('.collage-controls select');s[0].selectedIndex=1;s[0].dispatchEvent(new Event('change',{bubbles:true}));const gap=document.querySelector('.collage-controls input');gap.value=2;gap.dispatchEvent(new Event('input',{bubbles:true}))})()`)
 await until(()=>history.evaluate('document.querySelector(".collage-dialog").textContent.includes("输出 7 × 3")'),'dimensions')
 await click('后移')
 await until(()=>history.evaluate('document.querySelector(".collage-order li span").textContent.includes("3 × 1")'),'reordered')
 check('历史多选进入拼接，横纵切换和间距即时更新输出尺寸，顺序调整同步预览')
 await click('生成并编辑')
 const editor=await connect(await until(async()=>(await targets([data])).find(t=>t.url.includes('window=screenshot-editor')),'editor'));pages.push(editor)
 await until(()=>editor.evaluate('!!document.querySelector(".annotation-surface")'),'editor ready')
 const info=await editor.invoke('get_screenshot_editor');assert.equal(info.width,7);assert.equal(info.height,3)
 const pixels=await editor.evaluate(`(async()=>{const bytes=await window.__TAURI_INTERNALS__.invoke('read_screenshot_image');const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));const c=document.createElement('canvas');c.width=bitmap.width;c.height=bitmap.height;const x=c.getContext('2d');x.drawImage(bitmap,0,0);return [Array.from(x.getImageData(0,1,1,1).data),Array.from(x.getImageData(3,1,1,1).data),Array.from(x.getImageData(5,0,1,1).data)]})()`)
 assert.deepEqual(pixels,[[0,255,0,255],[0,0,0,0],[255,0,0,255]])
 await assert.rejects(history.invoke('screenshot_collage',{action:'create',ids,layout:{vertical:true,align:'bad',gap:0,background:'white'}}))
 check('生成后的编辑器尺寸、排序、居中、间距透明像素正确；非法布局被拒绝')
 report.passed=true
}catch(error){report.passed=false;report.error=error.stack;console.error(error);process.exitCode=1}
finally{
 if(host?.exitCode===null){await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
 pages.forEach(p=>p.socket.close());await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log);console.log('Report: '+join(root,'report.json'))
}
