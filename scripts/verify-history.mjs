import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile, readdir, rename, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until } from './lib/webview-test.mjs'

const build = await loadVerifiedBuild()
assert.equal(build.identifier,'dev.baofm.bshot.review')
const root=resolve(`artifacts/history/run-${Date.now()}`), data=join(root,'data'), records=join(data,'screenshots')
await mkdir(records,{recursive:true})
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',screenshot:{historyLimit:1000}}))
const png=await readFile('src-tauri/icons/Square30x30Logo.png'), width=png.readUInt32BE(16), height=png.readUInt32BE(20)
for(let offset=0;offset<1000;offset+=50) await Promise.all(Array.from({length:50},async(_,j)=>{
  const i=offset+j, id=i.toString(16).padStart(32,'0')
  const metadata=Buffer.from(JSON.stringify({id,width,height,updatedAt:Date.now()-i*1000,document:{version:1,revision:0,objects:[]},originalBytes:png.length,renderedBytes:png.length,thumbnailBytes:png.length}))
  const length=Buffer.alloc(4);length.writeUInt32LE(metadata.length)
  await writeFile(join(records,id+'.bshot'),Buffer.concat([Buffer.from('BTSHOT01'),length,metadata,png,png,png]))
}))
const report={build,checks:[]}, pages=[]
let host,main,browser,log=''
const discover=()=>targets([data])
const check=name=>{report.checks.push(name);console.log('PASS '+name)}
function nativeHistory() {
  const result=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action','list'],{windowsHide:true,encoding:'utf8'})
  assert.equal(result.status,0,result.stderr)
  return [JSON.parse(result.stdout)].flat().filter(window=>window.Title==='截图历史 · bShot')
}
async function closeHistory(page) {
  const [window]=nativeHistory()
  const result=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/close-test-window.ps1'),'-ProcessId',String(host.pid),'-WindowHandle',String(window.Handle)],{windowsHide:true,encoding:'utf8'})
  assert.equal(result.status,0,result.stderr)
  page.socket.close();pages.splice(pages.indexOf(page),1)
  await until(async()=>!(await discover()).some(target=>target.url.includes('window=screenshot-history')),'history closed')
}
async function reopenHistory() {
  await main.invoke('app_action',{action:'history'})
  const page=await connect(await until(async()=>(await discover()).find(target=>target.url.includes('window=screenshot-history')),'reopened history'));pages.push(page)
  await until(()=>page.evaluate('!!document.querySelector(".shot-history")&&!document.querySelector("header button").disabled'),'reopened list ready')
  await until(()=>nativeHistory()[0]?.Visible,'reopened history visible')
  return page
}
const probe=`(()=>{
  const fetch=window.fetch.bind(window), create=URL.createObjectURL.bind(URL), revoke=URL.revokeObjectURL.bind(URL), live=new Set();
  const p=window.__historyProbe={reads:0,active:0,maxActive:0,live:0,peak:0};
  URL.createObjectURL=blob=>{const url=create(blob);live.add(url);p.live=live.size;p.peak=Math.max(p.peak,p.live);return url};
  URL.revokeObjectURL=url=>{live.delete(url);p.live=live.size;revoke(url)};
  window.fetch=async(url,...args)=>{
    if(!String(url).includes('/read_screenshot_thumbnail'))return fetch(url,...args);
    p.reads++;p.active++;p.maxActive=Math.max(p.maxActive,p.active);
    try{await new Promise(resolve=>setTimeout(resolve,120));return await fetch(url,...args)}finally{p.active--}
  };
})()`
try {
  host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  const mainTarget=await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main')
  main=await connect(mainTarget);pages.push(main)
  await until(()=>main.evaluate('!!document.querySelector(".home")'),'home')
  // Pause each new page before its startup scripts run. This makes exposing an
  // uninitialized native window deterministic, even on a fast development PC.
  const endpoint=new URL(mainTarget.webSocketDebuggerUrl)
  browser=await connect(await (await fetch(`http://${endpoint.host}/json/version`)).json())
  await browser.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true,filter:[{type:'page'}]})
  // Record even brief disabled-state transitions: the global busy style used to
  // dim the whole launcher while the separate history window was being built.
  await main.evaluate(`(()=>{
    window.__historyLauncherChanges=[];
    window.__historyLauncherObserver=new MutationObserver(records=>{
      window.__historyLauncherChanges.push(...records.map(record=>record.target.textContent.trim()));
    });
    window.__historyLauncherObserver.observe(document.querySelector('.home'),{subtree:true,attributes:true,attributeFilter:['disabled']});
  })()`)
  await main.evaluate(`(()=>{const button=Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('浏览截图历史'));button.click();button.click()})()`)
  const history=await connect(await until(async()=>(await discover()).find(t=>t.url.includes('window=screenshot-history')),'history'));pages.push(history)
  const opening=nativeHistory()
  assert.equal(opening.length,1)
  assert.equal(opening[0].Visible,false,'history must stay hidden while its page is initializing')
  await main.invoke('app_action',{action:'history'})
  assert.equal(nativeHistory()[0].Visible,false,'repeated open must not expose an uninitialized page')
  await history.send('Runtime.runIfWaitingForDebugger')
  await browser.send('Target.setAutoAttach',{autoAttach:false,waitForDebuggerOnStart:false,flatten:true})
  browser.socket.close();browser=undefined
  await until(()=>history.evaluate('document.querySelectorAll("article").length===1000&&!document.querySelector("header button").disabled'),'initial history list')
  await until(()=>nativeHistory()[0]?.Visible,'history visible after initialization')
  await main.invoke('app_action',{action:'history'})
  await until(()=>history.evaluate('document.hasFocus()'),'history receives focus')
  assert.deepEqual(nativeHistory().map(window=>window.Handle),opening.map(window=>window.Handle))
  const launcherChanges=await main.evaluate('window.__historyLauncherObserver.disconnect();window.__historyLauncherChanges')
  assert.deepEqual(launcherChanges,[],'opening history must not dim and restore the launcher controls')
  check('打开历史时主界面按钮保持原有外观，不再短暂变灰后恢复')
  check('从浏览截图历史入口打开时，页面初始化前保持隐藏，重复点击复用窗口，准备完成后显示')
  await history.evaluate(probe)
  await history.evaluate('document.querySelector("header button").click()')
  const interactive=await until(()=>history.evaluate(`(()=>{const p=window.__historyProbe;return document.querySelectorAll('article').length===1000&&p?.active>0&&!document.querySelector('.history-actions button').disabled&&{...p}})()`).catch(()=>false),'interactive before thumbnails finish')
  report.interactive=interactive
  await until(()=>history.evaluate(`document.querySelector('.history-thumbnail img')?.naturalWidth>0&&window.__historyProbe.active===0`),'visible thumbnails')
  report.firstScreen=await history.evaluate('({...window.__historyProbe, images:document.querySelectorAll(".history-thumbnail img").length})')
  assert.ok(report.firstScreen.reads>0&&report.firstScreen.reads<40)
  assert.ok(report.firstScreen.maxActive<=4)
  check('1000 条记录在缩略图完成前可操作，初屏只读取附近缩略图且并发不超过 4')
  await history.evaluate('document.querySelector(".shot-history").scrollTop=1e9')
  await until(()=>history.evaluate('document.querySelector("article:last-child img")?.naturalWidth>0&&window.__historyProbe.active===0'),'last thumbnail')
  report.lastScreen=await history.evaluate('({...window.__historyProbe, images:document.querySelectorAll(".history-thumbnail img").length})')
  assert.ok(report.lastScreen.live<40&&report.lastScreen.images<40&&report.lastScreen.reads<80)
  check('滚动到末尾按需读取，离开可见范围的 Blob 和图片已回收')
  await history.evaluate('document.querySelector(".shot-history").scrollTop=0')
  await until(()=>history.evaluate('document.querySelector("article:first-child img")?.naturalWidth>0'),'return to first thumbnail')
  const favoriteId=await history.evaluate('document.querySelector("article").dataset.historyId')
  await history.evaluate(`(()=>{
    const inputs=document.querySelectorAll('.history-note input');
    inputs[0].value='项目参考图';inputs[0].dispatchEvent(new Event('input',{bubbles:true}));
    inputs[1].value='尚未保存的草稿';inputs[1].dispatchEvent(new Event('input',{bubbles:true}));
  })()`)
  await history.evaluate('document.querySelector(".history-note button").click()')
  await until(async()=>(await history.invoke('screenshot_history')).find(e=>e.id===favoriteId)?.note==='项目参考图','note saved')
  await until(()=>history.evaluate('!document.querySelector("header button").disabled'),'note refresh')
  assert.equal(await history.evaluate('document.querySelectorAll(".history-note input")[1].value'),'尚未保存的草稿')
  await history.evaluate('document.querySelector(".favorite").click()')
  await until(()=>history.evaluate('document.querySelector(".favorite").getAttribute("aria-pressed")==="true"&&!document.querySelector("header button").disabled'),'favorite saved')
  await assert.rejects(history.invoke('screenshot_history_action',{action:'metadata',id:favoriteId,note:'字'.repeat(501)}))
  const filter=async(label,value)=>history.evaluate(`(()=>{const i=document.querySelector('input[aria-label=${JSON.stringify(label)}]');i.value=${JSON.stringify(value)};i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}))})()`)
  await filter('搜索截图文字或备注','项目')
  await until(()=>history.evaluate('document.querySelectorAll("article").length===1'),'note search')
  assert.equal(await history.evaluate('document.querySelector("article").dataset.historyId'),favoriteId)
  await filter('搜索截图文字或备注','')
  await history.evaluate('document.querySelector(".history-filters input[type=checkbox]").click()')
  await until(()=>history.evaluate('document.querySelectorAll("article").length===1'),'favorites filter')
  await filter('开始日期','2099-01-01')
  await until(()=>history.evaluate('document.querySelectorAll("article").length===0'),'date excludes record')
  await history.evaluate('document.querySelector(".history-filters button").click()')
  await until(()=>history.evaluate('document.querySelectorAll("article").length===1000'),'reset filters')
  assert.equal((await history.invoke('screenshot_history')).find(e=>e.id===favoriteId).favorite,true)
  check('备注、收藏持久保存；备注搜索、仅收藏与日期筛选可组合；保存一项不会丢失另一项草稿')
  await history.evaluate(`document.querySelector('article .history-actions button:last-child').click()`)
  await until(()=>history.evaluate('document.querySelectorAll("article").length===999&&!document.querySelector(".history-actions button").disabled'),'delete and refresh')
  const broken='f'.repeat(32)
  await writeFile(join(records,broken+'.bshot'),Buffer.from('broken history'))
  await history.evaluate('document.querySelector("header button").click()')
  await until(()=>history.evaluate('document.querySelectorAll("article").length===1000&&!document.querySelector("header button").disabled'),'refresh corruption')
  await history.evaluate('document.querySelector(".shot-history").scrollTop=1e9')
  const damaged=await history.evaluate(`(()=>{const card=document.querySelector('[data-history-id="${broken}"]');return {disabled:card.querySelector('button').disabled,error:!!card.querySelector('.history-error')}})()`)
  assert.deepEqual(damaged,{disabled:true,error:true})
  await history.evaluate(`document.querySelector('[data-history-id="${broken}"] .history-actions button:last-child').click()`)
  await until(()=>history.evaluate('document.querySelectorAll("article").length===999&&!document.querySelector("header button").disabled'),'remove corrupt record')
  await history.evaluate(`document.querySelector('header button:last-child').click()`)
  await history.evaluate(`document.querySelector('.history-confirm button:last-child').click()`)
  await until(()=>history.evaluate('document.querySelectorAll("article").length===0&&window.__historyProbe.active===0&&window.__historyProbe.live===0'),'clear with pending thumbnails')
  assert.equal((await readdir(records)).length,0)
  check('删除、刷新、损坏记录移除和清空正常，过期缩略图请求不会重新创建 Blob')
  await closeHistory(history)
  const info=await main.invoke('get_app_info')
  await main.invoke('save_settings',{settings:{...info.settings,theme:'dark'}})
  const empty=await reopenHistory()
  assert.equal(await empty.evaluate('document.documentElement.dataset.theme'),'dark')
  assert.ok(await empty.evaluate('document.querySelector(".history-empty").textContent.includes("尚无截图历史")'))
  check('关闭后可重新打开，深色主题和空历史页面正常显示')
  await closeHistory(empty)
  // Make the isolated history directory unreadable as a directory, then verify
  // initialization errors still reveal a usable window with a retry button.
  await rename(records,records+'-backup')
  await writeFile(records,'not a directory')
  try {
    const failed=await reopenHistory()
    assert.ok(await failed.evaluate('document.querySelector(".history-error")?.textContent'))
    await unlink(records);await rename(records+'-backup',records)
    await failed.evaluate('document.querySelector("header button").click()')
    await until(()=>failed.evaluate('!document.querySelector(".history-error")&&!document.querySelector("header button").disabled'),'history retry recovered')
    check('首次读取失败仍显示错误页面，恢复数据目录后可刷新重试')
  } finally {
    if((await readdir(data)).includes('screenshots-backup')) {
      await unlink(records).catch(()=>{});await rename(records+'-backup',records)
    }
  }
  report.passed=true
} catch(error) {
  report.passed=false;report.error=error.stack;console.error(error);process.exitCode=1
  report.failure=await Promise.all(pages.map(page=>page.evaluate('({url:location.href,probe:window.__historyProbe,articles:document.querySelectorAll("article").length,text:document.body.innerText.slice(0,1200)})').catch(()=>null)))
}
finally {
  browser?.socket.close()
  if(host?.exitCode===null){await main?.invoke('app_action',{action:'exit'}).catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
  pages.forEach(page=>page.socket.close())
  await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log)
  console.log('Report: '+join(root,'report.json'))
}
