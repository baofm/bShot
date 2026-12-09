import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until, pause } from './lib/webview-test.mjs'

const build = await loadVerifiedBuild()
assert.equal(build.identifier, 'dev.baofm.bshot.review')
const root = resolve(`artifacts/desktop-selection/run-${Date.now()}`), data = join(root, 'data'), desktopState = join(root, 'desktop.json')
await mkdir(data, { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: 'Ctrl+Alt+Shift+F10', pinShortcut: 'Ctrl+Alt+Shift+F11', clipboardShortcut: '', closeAllPinsShortcut: '', screenshot: { borderWidth: 0 } }))
const report = { build, checks: [], observations: [] }, pages = []
let host, main, prepared = false, log = ''
function ps(script, args) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts', script), ...args], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout
}
const discover = () => targets([data])
const native = (action, args = []) => ps('desktop-selection-native.ps1', ['-Action', action, '-StatePath', desktopState, ...args])
const check = text => { report.checks.push(text); console.log('PASS ' + text) }
const key = (page, key, options = {}) => page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key, ...options })}));true`)
async function pageFor(kind) {
  const target = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === kind), kind)
  const page = await connect(target); page.target = target; pages.push(page); return page
}
async function begin(display, number = 10) {
  const [x,y,w,h] = display
  native('cursor', ['-X', String(Math.round(x+w*.65)), '-Y', String(Math.round(y+h*.55))])
  const windows = JSON.parse(ps('window-test-native.ps1', ['-ProcessId', String(host.pid), '-Action', 'list']))
  const owner = windows.find(w => w.Title === 'bShot · 截图与贴图')
  ps('global-shortcut-test.ps1', ['-ProcessId', String(host.pid), '-WindowHandle', String(owner.Handle), '-FunctionKey', String(number)])
  const page = await pageFor('frozen-screen')
  await until(() => page.evaluate('performance.getEntriesByName("screenshot:shown").length>0'), 'capture ready')
  page.info = await page.invoke('get_frozen_screen_info', { id: new URL(page.target.url).searchParams.get('request') })
  return page
}
const selection = page => page.evaluate('(() => {const e=document.querySelector(".frozen-rect");if(!e)return null;const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()')
function expected(page, display) { const s=page.info; return [(display[0]-s.origin[0])/s.scale,(display[1]-s.origin[1])/s.scale,display[2]/s.scale,display[3]/s.scale] }
async function assertSelection(page, display) {
  const actual = await selection(page), want = expected(page, display)
  assert.ok(actual, 'desktop has a visible selection without dragging')
  actual.forEach((v,i) => assert.ok(Math.abs(v-want[i])<.05, `selection ${actual} must equal current display ${want}`))
}
async function border(page, name) {
  const shot = await page.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(root, name+'.png'), Buffer.from(shot.data, 'base64'))
  const colors = await page.evaluate(`(async()=>{
    const image=new Image();image.src='data:image/png;base64,${shot.data}';await image.decode();
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const context=canvas.getContext('2d');context.drawImage(image,0,0);
    const r=document.querySelector('.frozen-rect').getBoundingClientRect(),sx=image.width/innerWidth,sy=image.height/innerHeight;
    const points=[[r.x+1,r.y+r.height*.4],[r.right-1,r.y+r.height*.4],[r.x+r.width*.4,r.y+1],[r.x+r.width*.4,r.bottom-1]];
    return points.map(([x,y])=>Array.from(context.getImageData(Math.min(image.width-1,Math.floor(x*sx)),Math.min(image.height-1,Math.floor(y*sy)),1,1).data));
  })()`)
  for (const color of colors) assert.deepEqual(color, [99,172,255,255], 'all four selection edges must remain visible inside the screen')
  report.observations.push({ name, colors, selection: await selection(page) })
}
async function closed(page) { await until(async () => !(await discover()).some(t => t.id === page.target.id), 'capture closed') }
async function cancel(page) {
  for (let n=0;n<3;n++) {
    if (!(await discover()).some(t => t.id === page.target.id)) break
    await key(page,'Escape').catch(()=>{})
  }
  await closed(page)
}
async function pin(page, display) {
  await key(page,'Enter')
  const pinned = await pageFor('image'); await closed(page)
  await until(() => pinned.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'), 'pin loaded')
  assert.deepEqual(await pinned.invoke('get_image_preview'), { width: display[2], height: display[3] })
  const files=(await readdir(join(data,'screenshots'))).filter(f=>f.endsWith('.bshot'))
  const records=await Promise.all(files.map(async file=>{const bytes=await readFile(join(data,'screenshots',file)),length=bytes.readUInt32LE(8);return JSON.parse(bytes.subarray(12,12+length))}))
  const latest=records.sort((a,b)=>b.updatedAt-a.updatedAt)[0]
  assert.deepEqual([latest.width,latest.height],[display[2],display[3]])
  await pinned.evaluate('window.__TAURI_INTERNALS__.invoke("preview_image_action",{action:"close"}).catch(()=>{});true')
  await closed(pinned)
}
try {
  report.displays = JSON.parse(native('prepare')).screens; prepared=true
  assert.ok(report.displays.length >= 2, 'This regression requires two real displays')
  await pause(400)
  host=spawn(build.executable,['--background'],{windowsHide:true,env:reviewEnvironment(data, join(data,'webview')),stdio:['ignore','pipe','pipe']})
  host.stdout.on('data',b=>log+=b);host.stderr.on('data',b=>log+=b)
  const target=await until(async()=>{if(host.exitCode!==null)throw Error('Test application exited');return (await discover()).find(t=>t.url==='http://tauri.localhost/')},'main')
  main=await connect(target);pages.push(main)
  await until(()=>main.evaluate('!!document.querySelector(".home")'),'main ready')
  assert.deepEqual((await main.invoke('get_app_info')).shortcutErrors,[])
  for (let i=0;i<report.displays.length;i++) {
    const display=report.displays[i],page=await begin(display,11)
    await assertSelection(page,display)
    await pause(550);await assertSelection(page,display)
    await border(page,`monitor-${i}-hover`)
    await page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:expected(page,display)[0]+display[2]/page.info.scale*.65,y:expected(page,display)[1]+display[3]/page.info.scale*.55,deltaX:0,deltaY:-120})
    await assertSelection(page,display)
    await pin(page,display)
    check(`monitor ${i}: stationary cursor selects only ${display[2]}×${display[3]}, all edges visible, Enter exports one display`)
  }
  let page=await begin(report.displays[0])
  for (const display of report.displays) {
    const [x,y,w,h]=expected(page,display)
    await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+w*.65,y:y+h*.55})
    await assertSelection(page,display)
  }
  const last=report.displays.at(-1),[x,y,w,h]=expected(page,last)
  for (const type of ['mousePressed','mouseReleased']) await page.send('Input.dispatchMouseEvent',{type,x:x+w*.65,y:y+h*.55,button:'left',clickCount:1})
  await until(()=>page.evaluate('!!document.querySelector(".annotation-done")&&!document.querySelector(".annotation-done").disabled'),'editor')
  await assertSelection(page,last);await border(page,'selected-monitor')
  await cancel(page)
  check('hover follows the cursor between displays; single-click selection keeps the border above the editor')
  page=await begin(report.displays[0])
  await key(page,'a',{ctrlKey:true});await assertSelection(page,report.displays[0])
  await key(page,'a',{ctrlKey:true})
  await assertSelection(page,[...page.info.origin,page.info.width,page.info.height])
  await border(page,'explicit-all-displays');await cancel(page)
  check('Ctrl+A selects the current monitor; pressing again explicitly selects all displays with visible edges')
  page=await begin(report.displays[0])
  const a=expected(page,report.displays[0]),b=expected(page,report.displays[1]),from=[a[0]+a[2]*.5,a[1]+a[3]*.5],to=[b[0]+b[2]*.5,b[1]+b[3]*.5]
  for (const [type,p] of [['mousePressed',from],['mouseMoved',to],['mouseReleased',to]]) await page.send('Input.dispatchMouseEvent',{type,x:p[0],y:p[1],button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1})
  const actual=await selection(page)
  assert.ok(Math.abs(actual[2]-Math.abs(from[0]-to[0]))<2 && Math.abs(actual[3]-Math.abs(from[1]-to[1]))<2)
  await cancel(page)
  check('manual selection can still span displays')
  report.passed=true
} catch(error) { report.passed=false;report.error=error.stack;process.exitCode=1;console.error(error) }
finally {
  if(host?.exitCode===null){await main?.evaluate('window.__TAURI_INTERNALS__.invoke("app_action",{action:"exit"}).catch(()=>{});true').catch(()=>{});await until(()=>host.exitCode!==null,'exit',5000).catch(()=>host.kill())}
  for(const page of pages)page.socket.close()
  if(prepared)native('restore')
  await writeReviewReport(root, report);await writeFile(join(root,'app.log'),log)
  console.log('Report: '+join(root,'report.json'))
}
