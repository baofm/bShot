import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until, pause } from './lib/webview-test.mjs'

const build=await loadVerifiedBuild()
const root=resolve(`artifacts/watermark/run-${Date.now()}`), data=join(root,'data'), records=join(data,'screenshots'), pages=[]
await mkdir(records,{recursive:true})
await writeFile(join(data,'settings.json'),JSON.stringify({captureShortcut:'',pinShortcut:'',clipboardShortcut:'',theme:'light'}))
const fixtureScript=join(root,'fixture.ps1'), fixture=join(root,'fixture.png')
await writeFile(fixtureScript,`param([string]$OutputPath)
Add-Type -AssemblyName System.Drawing
$bitmap=New-Object System.Drawing.Bitmap(900,500)
$graphics=[System.Drawing.Graphics]::FromImage($bitmap)
$graphics.Clear([System.Drawing.Color]::FromArgb(40,100,200))
$bitmap.Save($OutputPath,[System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose(); $bitmap.Dispose()
`)
const made=spawnSync('powershell.exe',['-NoProfile','-File',fixtureScript,'-OutputPath',fixture],{windowsHide:true,encoding:'utf8'})
assert.equal(made.status,0,made.stderr)
const png=await readFile(fixture), id='c'.repeat(32)
const header=Buffer.from(JSON.stringify({id,width:900,height:500,updatedAt:Date.now(),document:{version:1,revision:0,objects:[]},originalBytes:png.length,renderedBytes:png.length,thumbnailBytes:png.length}))
const size=Buffer.alloc(4);size.writeUInt32LE(header.length)
await writeFile(join(records,id+'.bshot'),Buffer.concat([Buffer.from('BTSHOT01'),size,header,png,png,png]))
let host, main, backdrop, log=''
const report={build,checks:[]}, check=name=>{report.checks.push(name);console.log('PASS '+name)}
const discover=()=>targets([data])
async function pageFor(kind,exclude=[]) {
  const target=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')===kind&&!exclude.includes(t.id)),kind)
  const page=await connect(target);page.target=target;pages.push(page);return page
}
const key=(page,key,options={})=>page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({key,...options})}));true`)
async function click(page,label) {await page.evaluate(`(()=>{const b=Array.from(document.querySelectorAll('button')).find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}||b.textContent.trim()===${JSON.stringify(label)});if(!b||b.disabled)throw Error('Unavailable: '+${JSON.stringify(label)});b.click()})()`)}
async function input(page,label,value,type='input') {await page.evaluate(`(()=>{const i=document.querySelector('[aria-label="${label}"]');if(!i)throw Error('missing ${label}');i.value=${JSON.stringify(value)};i.dispatchEvent(new Event(${JSON.stringify(type)},{bubbles:true}))})()`)}
async function ready(page) {await until(()=>page.evaluate('!!document.querySelector(".annotation-surface canvas") && !!document.querySelector("button[aria-label=更多文本工具]")'),'editor ready')}
const canvas=page=>page.evaluate('document.querySelector(".annotation-surface canvas").toDataURL()')
async function shot(page,name) {const value=await page.send('Page.captureScreenshot',{format:'png'});await writeFile(join(root,name+'.png'),Buffer.from(value.data,'base64'))}
async function edit(page,text,apply=true) {await click(page,'输入水印内容');await until(()=>page.evaluate('!!document.querySelector("textarea[aria-label=水印内容]")'),'watermark input');await input(page,'水印内容',text);if(apply)await click(page,'应用')}
async function capturePayload(page) {
  await page.evaluate("window.__output=null;window.__nativeFetch??=window.fetch.bind(window);window.fetch=(url,options,...rest)=>String(url).endsWith('/output_screenshot')?(()=>{const b=new Uint8Array(options.body);window.__output=JSON.parse(new TextDecoder().decode(b.slice(4,4+new DataView(b.buffer).getUint32(0,true))));return Promise.resolve(new Response(JSON.stringify({cancelled:true}),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}}))})():window.__nativeFetch(url,options,...rest);true")
  await click(page,'完成截图')
  const output=await until(()=>page.evaluate('window.__output'),'composed output')
  await until(()=>page.evaluate('!document.querySelector(".annotation-done").disabled'),'output ready')
  await page.evaluate('window.fetch=window.__nativeFetch;true')
  return output
}
async function changes(page) {
  return page.evaluate(`(()=>{const c=document.querySelector('.annotation-surface canvas'),a=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let minX=c.width,minY=c.height,maxX=-1,maxY=-1,count=0;for(let i=0;i<a.length;i+=4)if(a[i]!==40||a[i+1]!==100||a[i+2]!==200){const x=i/4%c.width,y=Math.floor(i/4/c.width);minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);count++}return {minX,minY,maxX,maxY,count}})()`)
}
async function saveFile(path) {
  await until(()=>{
    const result=spawnSync('powershell.exe',['-NoProfile','-File',resolve('scripts/window-test-native.ps1'),'-ProcessId',String(host.pid),'-Action','select-file','-DialogTitle','保存截图','-FilePath',path],{windowsHide:true,encoding:'utf8',timeout:10000})
    if(result.status===2)return false
    assert.equal(result.status,0,result.stderr||result.stdout);return true
  },'save dialog')
}
try {
  host=spawn(build.executable,[],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  main=await connect(await until(async()=>(await discover()).find(t=>t.url==='http://tauri.localhost/'),'main'));pages.push(main)
  await until(()=>main.evaluate('!!document.querySelector(".home")'),'home')
  await main.invoke('app_action',{action:'history'})
  const history=await pageFor('screenshot-history')
  await history.invoke('screenshot_history_action',{action:'edit',id})
  const editor=await pageFor('screenshot-editor');await ready(editor)
  const original=await canvas(editor)
  await click(editor,'更多文本工具');await click(editor,'水印')
  assert.equal(await editor.evaluate('document.querySelector("select[aria-label=水印位置]").value'),'tile')
  await click(editor,'水印样式')
  assert.deepEqual(await editor.evaluate('["水印不透明度","水印大小","水印间距"].map(label=>Number(document.querySelector(`input[aria-label="${label}"]`).value))'),[30,18,20])
  await edit(editor,'仅供内部使用\n$yyyy-MM-dd HH:mm:ss$',false)
  assert.notEqual(await canvas(editor),original)
  await shot(editor,'live-preview')
  await click(editor,'取消');assert.equal(await canvas(editor),original)
  assert.equal(await editor.evaluate('document.querySelector("button[aria-label=撤销]").disabled'),true)
  await edit(editor,'AB',false)
  await editor.evaluate('document.querySelector("textarea").setSelectionRange(1,1);true')
  await click(editor,'插入时间')
  assert.equal(await editor.evaluate('document.querySelector("textarea").value'),'A$yyyy-MM-dd HH:mm:ss$B')
  await input(editor,'水印时间格式','date','change')
  assert.equal(await editor.evaluate('document.querySelector("textarea").value'),'A$yyyy-MM-dd HH:mm:ss$$yyyy-MM-dd$B')
  await click(editor,'取消')
  await edit(editor,'工具切换应取消',false);await click(editor,'更多文本工具');await click(editor,'文本')
  assert.equal(await canvas(editor),original)
  await key(editor,'_',{code:'Minus',shiftKey:true})
  await edit(editor,'仅供内部使用\n$yyyy-MM-dd HH:mm:ss$')
  const applied=await canvas(editor), output=await capturePayload(editor), mark=output.document.objects[0]
  assert.equal(mark.kind,'watermark');assert.equal(output.document.objects.length,1)
  assert.match(mark.text,/仅供内部使用\n\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
  assert.equal(mark.watermark.content,'仅供内部使用\n$yyyy-MM-dd HH:mm:ss$')
  await click(editor,'撤销');assert.equal(await canvas(editor),original)
  await click(editor,'重做');assert.equal(await canvas(editor),applied)
  const surface=await editor.evaluate('(()=>{const r=document.querySelector(".annotation-surface canvas").getBoundingClientRect();return {x:r.x,y:r.y}})()')
  for(const [type,x,y] of [['mousePressed',50,30],['mouseMoved',200,100],['mouseReleased',200,100]])await editor.send('Input.dispatchMouseEvent',{type,x:surface.x+x,y:surface.y+y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
  assert.equal(await canvas(editor),applied)
  await edit(editor,'CANCEL ME',false)
  await editor.evaluate('document.querySelector("textarea").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:true}));true')
  assert.equal(await canvas(editor),applied)
  await edit(editor,'未应用不导出',false)
  const cancelledOutput=await capturePayload(editor)
  assert.equal(cancelledOutput.document.objects[0].text,mark.text)
  check('文本展开入口，30/18/20 默认样式，多行时间模板，实时预览取消 / Esc 完整恢复，应用作为一步撤销与重做')
  await edit(editor,'CONFIDENTIAL')
  for (const position of ['topLeft','topRight','topCenter','bottomLeft','bottomRight','bottomCenter','center']) {
    await input(editor,'水印位置',position,'change')
    const box=await changes(editor);assert.ok(box.count>100)
    if(position.startsWith('top'))assert.ok(box.maxY<60,JSON.stringify({position,box}))
    if(position.startsWith('bottom'))assert.ok(box.minY>440,JSON.stringify({position,box}))
    if(position.endsWith('Left'))assert.ok(box.maxX<300)
    if(position.endsWith('Right'))assert.ok(box.minX>600)
    if(position==='center')assert.ok(box.minY>200&&box.maxY<300)
  }
  await click(editor,'水印样式');assert.equal(await editor.evaluate('!!document.querySelector("input[aria-label=水印间距]")'),false)
  await input(editor,'水印位置','tile','change');await click(editor,'水印样式')
  await input(editor,'水印大小',32);await input(editor,'水印大小',40);await input(editor,'水印大小',40,'change')
  await click(editor,'撤销');await click(editor,'水印样式');assert.equal(await editor.evaluate('document.querySelector("input[aria-label=水印大小]").value'),'18')
  await click(editor,'重做');await click(editor,'水印样式');assert.equal(await editor.evaluate('document.querySelector("input[aria-label=水印大小]").value'),'40')
  await input(editor,'水印不透明度',65);await input(editor,'水印不透明度',65,'change')
  await input(editor,'水印间距',55);await input(editor,'水印间距',55,'change')
  await input(editor,'水印颜色','#ffd23f');await click(editor,'水印描边')
  await until(()=>editor.evaluate('document.querySelector("select[aria-label=水印字体]").options.length>1'),'system fonts')
  await input(editor,'水印字体','Arial','change')
  const styled=await capturePayload(editor)
  assert.equal(styled.document.objects[0].watermark.outline,true);assert.equal(styled.document.objects[0].watermark.family,'Arial')
  assert.equal(styled.document.objects[0].watermark.color,'#ffd23f')
  await shot(editor,'tiled-style')
  const beforeClear=await canvas(editor)
  await click(editor,'清除水印');assert.equal(await canvas(editor),original)
  assert.equal(await editor.evaluate('JSON.parse(localStorage.getItem("annotation.watermark")).style.content'),'')
  await click(editor,'撤销');assert.equal(await canvas(editor),beforeClear)
  await click(editor,'更多文本工具');await click(editor,'水印')
  assert.match(await editor.evaluate('document.querySelector("button[aria-label=输入水印内容]").textContent'),/CONFIDENTIAL/)
  check('七种固定位置像素边界、平铺、间距按位置显隐、滑条合并撤销、字体 / 颜色 / 对比色描边、清除与撤销恢复')
  await edit(editor,'bShot 水印\n$yyyy-MM-dd HH:mm:ss$')
  await input(editor,'水印位置','bottomRight','change')
  const saved=await capturePayload(editor)
  await click(editor,'保存 PNG');await saveFile(join(root,'watermark.png'))
  await until(()=>editor.evaluate('document.querySelector(".shot-message").textContent.includes("图片已保存")'),'PNG saved')
  assert.ok((await readFile(join(root,'watermark.png'))).length>png.length)
  const exported=await readFile(join(root,'watermark.png'))
  assert.equal(await editor.evaluate(`(async()=>{const image=new Image();image.src='data:image/png;base64,${exported.toString('base64')}';await image.decode();const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);const preview=document.querySelector('.annotation-surface canvas');if(canvas.width!==preview.width||canvas.height!==preview.height)return false;const a=ctx.getImageData(0,0,canvas.width,canvas.height).data,b=preview.getContext('2d').getImageData(0,0,preview.width,preview.height).data;return a.every((v,i)=>v===b[i])})()`),true,'PNG pixels match preview exactly')
  await click(editor,'更多操作');await click(editor,'保存 JPEG');await saveFile(join(root,'watermark.jpg'))
  await until(()=>editor.evaluate('document.querySelector(".shot-message").textContent.includes("图片已保存")'),'JPEG saved')
  assert.ok((await readFile(join(root,'watermark.jpg'))).length>1000)
  await click(editor,'贴图')
  const pin=await pageFor('image');await until(()=>pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'),'pin rendered')
  await key(pin,' ',{code:'Space'})
  const floating=await pageFor('pin-toolbar')
  await until(()=>floating.evaluate('!!document.querySelector("button[aria-label=更多文本工具]")'),'floating toolbar')
  await click(floating,'更多文本工具');await click(floating,'水印')
  await until(()=>floating.evaluate('document.querySelector("button[aria-label=输入水印内容]")?.textContent.includes("bShot 水印")'),'restored watermark')
  await click(floating,'输入水印内容');await until(()=>floating.evaluate('!!document.querySelector("textarea")'),'floating editor')
  await input(floating,'水印内容','贴图水印预览');await shot(floating,'pin-content-editor')
  assert.ok(await floating.evaluate('document.querySelector("textarea").getBoundingClientRect().bottom<innerHeight'))
  await click(floating,'取消')
  await until(()=>floating.evaluate('!document.querySelector("textarea") && !document.querySelector("button[aria-label=水印样式]").disabled'),'floating preview cancelled')
  await click(floating,'水印样式');await pause(200);await shot(floating,'pin-style-popup')
  assert.ok(await floating.evaluate('document.querySelector(".watermark-popup").getBoundingClientRect().bottom<=innerHeight'))
  await input(floating,'水印位置','topLeft','change')
  await until(()=>floating.evaluate('document.querySelector("select[aria-label=水印位置]").value==="topLeft"'),'floating style changed')
  await key(pin,' ',{code:'Space'});await until(()=>pin.evaluate('!document.querySelector(".image-preview.editing") && document.querySelector(".image-preview").getAttribute("aria-busy")==="false"'),'pin saved')
  await key(pin,' ',{code:'Space'})
  await until(()=>floating.evaluate('!!document.querySelector("button[aria-label=更多文本工具]") && !document.querySelector("button[aria-label=更多文本工具]").disabled'),'pin reedit')
  await click(floating,'更多文本工具');await click(floating,'水印')
  await until(()=>floating.evaluate('!!document.querySelector("select[aria-label=水印位置]")'),'pin watermark options')
  assert.equal(await floating.evaluate('document.querySelector("select[aria-label=水印位置]").value'),'topLeft')
  let savedId
  for(const file of await readdir(records)) {
    if(!file.endsWith('.bshot'))continue
    const bytes=await readFile(join(records,file)), record=JSON.parse(bytes.subarray(12,12+bytes.readUInt32LE(8)))
    if(record.document.objects[0]?.watermark?.position==='bottomRight' && record.document.objects[0].text===saved.document.objects[0].text)savedId=record.id
  }
  assert.ok(savedId,'saved editable history record')
  await history.invoke('screenshot_history_action',{action:'edit',id:savedId})
  const reopened=await pageFor('screenshot-editor',[editor.target.id]);await ready(reopened)
  const reopenedDoc=(await reopened.invoke('get_screenshot_editor')).document
  assert.equal(reopenedDoc.objects.filter(o=>o.kind==='watermark').length,1)
  assert.equal(reopenedDoc.objects[0].text,saved.document.objects[0].text)
  check('实际 PNG / JPEG 导出、贴图浮动文字及样式面板不裁切、贴图继续编辑和历史重开保留模板与已解析时间')
  await click(main,'截图与贴图');await until(()=>main.evaluate('!!document.querySelector("button[aria-label=截图时自动添加水印]")'),'auto setting')
  assert.equal(await main.evaluate('document.querySelector("button[aria-label=截图时自动添加水印]").getAttribute("aria-checked")'),'false')
  await click(main,'截图时自动添加水印')
  const backdropDir=join(root,'backdrop')
  backdrop=spawn('powershell.exe',['-NoProfile','-File',resolve('scripts/screen-selection-native.ps1'),'-Action','backdrop','-OutputDirectory',backdropDir],{windowsHide:true,stdio:'ignore'})
  await until(async()=>{try{return await readFile(join(backdropDir,'ready.json'))}catch{return false}},'backdrop')
  await main.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'screenshot'}).catch(()=>{});true")
  const capture=await pageFor('frozen-screen')
  await until(()=>capture.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'capture ready')
  for(const [type,x,y] of [['mousePressed',180,160],['mouseMoved',900,560],['mouseReleased',900,560]])await capture.send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
  await ready(capture)
  assert.equal(await capture.evaluate('document.querySelector("button[aria-label=撤销]").disabled'),false)
  await key(capture,'_',{code:'Minus',shiftKey:true})
  assert.match(await capture.evaluate('document.querySelector("button[aria-label=输入水印内容]").textContent'),/bShot 水印/)
  await shot(capture,'automatic-watermark')
  await click(capture,'撤销');await click(capture,'重做')
  await click(capture,'取消截图')
  await writeFile(join(backdropDir,'stop'),'stop')
  check('自动添加默认关闭，设置跨窗口生效，新截图选区出现后自动加水印，可撤销重做，Shift+- 直接进入水印')
  report.passed=true
} catch(error) {
  report.passed=false;report.error=error.stack;process.exitCode=1;console.error(error)
  for(const page of pages){await shot(page,'failure-'+(page.target?.id??'main')).catch(()=>{});const text=await page.evaluate('document.body.innerText').catch(()=>null);if(text)(report.failureUi??=[]).push(text)}
} finally {
  if(backdrop?.exitCode===null)await writeFile(join(root,'backdrop/stop'),'stop').catch(()=>backdrop.kill())
  if(host?.exitCode===null){await main?.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
  pages.forEach(page=>page.socket.close())
  await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log)
  console.log('Report: '+join(root,'report.json'))
}
