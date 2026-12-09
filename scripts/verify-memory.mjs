import { loadVerifiedBuild, reviewEnvironment, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until, pause } from './lib/webview-test.mjs'
import { prepareTestOcr } from './lib/ocr-test-plugin.mjs'

const build = await loadVerifiedBuild()
assert.equal(build.profile, 'release', 'Measure the optimized build')
assert.equal(build.identifier, 'dev.baofm.bshot.review')
const root = resolve(process.argv[2] ?? `artifacts/memory/run-${Date.now()}`)
const data = join(root, 'data'), clip = join(root, 'clipboard')
await mkdir(root, { recursive: true })
// Refuse to reuse stale receiver commands or a previous browser profile.
await mkdir(data); await mkdir(clip)
await prepareTestOcr(data)
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: '', pinShortcut: '', clipboardShortcut: '' }))
const report = { build, samples: [], captures: [] }
const baseline = process.argv.includes('--baseline')
const pages = new Set()
let host, main, receiver, serial = 0, log = ''
const discover = () => targets([data])
async function clipboard(op) {
  const id = String(++serial)
  await writeFile(join(clip, `command-${id}.json`), JSON.stringify({ id, op }))
  return until(async () => {
    try {
      const response = JSON.parse(await readFile(join(clip, `response-${id}.json`), 'utf8'))
      if (response.error) throw Error(response.error)
      return response.value
    } catch (error) { if (error.code === 'ENOENT') return false; throw error }
  }, op)
}
async function sample(stage) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts/process-memory.ps1'), '-RootProcessId', String(host.pid)], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr)
  const processes = JSON.parse(result.stdout)
  assert.ok(processes.some(p => p.role === 'host'))
  const sum = key => processes.reduce((total, p) => total + p[key], 0)
  const views = (await discover()).map(t => new URL(t.url).searchParams.get('window') ?? 'main')
  const value = { stage, processes, views, workingSet: sum('workingSet'), privateWorkingSet: sum('privateWorkingSet'), privateBytes: sum('privateBytes') }
  report.samples.push(value)
  const hostMemory = processes.find(p => p.role === 'host')
  console.log(`${stage}: host private ${(hostMemory.privateBytes / 1048576).toFixed(1)} MiB; tree private ${(value.privateBytes / 1048576).toFixed(1)} MiB; tree private working set ${(value.privateWorkingSet / 1048576).toFixed(1)} MiB; views ${views.join(', ')}`)
  await writeReviewReport(root, report)
}
async function capture(index, action, mode = 'screenshot') {
  const started = Date.now()
  await main.evaluate(`window.__captureResult=null;window.__TAURI_INTERNALS__.invoke('app_action',{action:${JSON.stringify(mode)}}).then(value=>window.__captureResult={value},error=>window.__captureResult={error:String(error?.message ?? error)});true`)
  const target = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === 'frozen-screen'), 'capture target')
  const page = await connect(target); pages.add(page)
  await until(() => page.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready === "true"'), 'capture ready')
  const readyMs = Date.now() - started
  const size = await page.evaluate('({width:document.querySelector(".frozen-background").width,height:document.querySelector(".frozen-background").height})')
  if (index === 1) await sample('capture-active')
  if (action !== 'cancel') {
    await page.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'a',ctrlKey:true}));true")
    await until(() => page.evaluate(mode === 'screenshot-pin'
      ? '!!document.querySelector(".frozen-rect")'
      : '!!document.querySelector(".annotation-done")&&!document.querySelector(".annotation-done").disabled'), 'selection ready')
    await page.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));true")
  } else {
    await page.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true")
  }
  await until(async () => !(await discover()).some(t => t.id === target.id), 'capture window destroyed')
  page.socket.close(); pages.delete(page)
  const outcome = await until(() => main.evaluate('window.__captureResult'), 'capture returned')
  assert.ok(!outcome.error, outcome.error)
  assert.equal(outcome.value.kind, action === 'cancel' ? 'cancelled' : 'completed')
  if (action === 'copy') {
    const copied = await clipboard('checkClipboard')
    assert.ok(copied.imageWidth > 0 && copied.imageHeight > 0)
  }
  if (action.startsWith('pin-close')) {
    const pinTarget = await until(async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === 'image'), 'pin target')
    const pin = await connect(pinTarget); pages.add(pin)
    await until(() => pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'), 'pin ready')
    if (action !== 'pin-close-immediate') {
      await pause(5000)
      await sample(`pin-${index}-visible`)
    }
    if (index === 3) {
      await pin.invoke('show_image_preview_menu', {x:30,y:30})
      const menuTarget=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')==='pin-menu'),'pin menu')
      const menu=await connect(menuTarget);pages.add(menu)
      await until(()=>menu.evaluate('!!document.querySelector("[role=menu]")'),'menu ready')
      const state=await menu.invoke('image_preview_menu',{action:'ready'})
      await pause(200)
      await menu.invoke('image_preview_menu',{action:'dismiss',generation:state.generation})
      await pin.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:' ',code:'Space'}));true")
      await until(()=>pin.evaluate('!!document.querySelector(".annotation-surface")'),'pin editor')
      await pin.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true")
      await until(()=>pin.evaluate('!document.querySelector(".annotation-surface")'),'pin editor closed')
      await pause(6000)
      await sample('pin-hidden-controls')
      if(!baseline)assert.ok(!(await discover()).some(t=>['pin-menu','pin-toolbar'].includes(new URL(t.url).searchParams.get('window'))),'hidden pin controls were not released')
      // A recycled menu/tool bar must reopen with fresh state.
      await pin.invoke('show_image_preview_menu',{x:30,y:30})
      const reopenedTarget=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')==='pin-menu'),'reopened menu')
      const reopened=await connect(reopenedTarget);pages.add(reopened)
      await until(()=>reopened.evaluate('!!document.querySelector("[role=menu]")'),'reopened menu ready')
      await pause(300)
      const reopenedState=await reopened.invoke('image_preview_menu',{action:'ready'})
      await reopened.invoke('image_preview_menu',{action:'edit',generation:reopenedState.generation})
      await until(()=>pin.evaluate('!!document.querySelector(".annotation-surface")'),'reopened pin editor')
      await until(async()=>(await discover()).some(t=>new URL(t.url).searchParams.get('window')==='pin-toolbar'),'reopened toolbar')
      await pin.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true")
      await until(()=>pin.evaluate('!document.querySelector(".annotation-surface")'),'reopened pin editor closed')
    }
    if (index === 5) {
      // A visible pin must keep its text layer after native sessions expire,
      // and another OCR request must reload the engine successfully.
      const lines = await pin.invoke('recognize_pin_text')
      await pause(6500)
      await sample('pin-idle-after-ocr')
      const reloaded = await pin.invoke('recognize_pin_text')
      assert.deepEqual(reloaded, lines, 'OCR result changes after engine reload')
    }
    await pin.evaluate("window.__TAURI_INTERNALS__.invoke('preview_image_action',{action:'close'}).catch(()=>{});true")
    await until(async () => !(await discover()).some(t => t.id === pinTarget.id), 'pin destroyed')
    pin.socket.close(); pages.delete(pin)
  }
  report.captures.push({ index, action, mode, readyMs, size })
  await pause(3000)
  await sample(`after-${index}-${action}`)
}
async function recording(index) {
  const started=Date.now()
  await main.evaluate("void window.__TAURI_INTERNALS__.invoke('app_action',{action:'record-screen'});true")
  const target=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')==='frozen-screen'),'record selection')
  const selection=await connect(target);pages.add(selection)
  await until(()=>selection.evaluate('document.querySelector(".frozen-overlay")?.dataset.ready==="true"'),'record selection ready')
  const selectionMs=Date.now()-started
  const info=await selection.invoke('get_frozen_screen_info',{id:new URL(target.url).searchParams.get('request')})
  const x=(200-info.origin[0])/info.scale,y=(220-info.origin[1])/info.scale
  await selection.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1})
  await pause(300)
  await selection.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+600/info.scale,y:y+350/info.scale,button:'left',buttons:1})
  const released=Date.now()
  await selection.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+600/info.scale,y:y+350/info.scale,button:'left',buttons:0,clickCount:1})
  const recTarget=await until(async()=>(await discover()).find(t=>new URL(t.url).searchParams.get('window')==='recording'),'recording')
  const rec=await connect(recTarget);pages.add(rec)
  await until(()=>rec.evaluate('!!document.querySelector(".capture-controls")'),'recording UI')
  const readyMs=Date.now()-released
  if(index===1) {
    await rec.invoke('recording_action',{action:'start',options:{fps:30,delay:0,recordKeys:false,systemAudio:false}})
    await pause(1800)
    await rec.invoke('recording_action',{action:'stop'})
    const result=await until(async()=>{const s=await rec.invoke('recording_status');return s.phase==='playback'&&s},'recording playback')
    assert.ok(result.frames>10);assert.ok(!result.error,result.error)
    await until(()=>rec.evaluate('!!document.querySelector(".playback-canvas[data-frame]")'),'playback rendered')
    await sample('recording-playback')
  }
  await rec.evaluate("void window.__TAURI_INTERNALS__.invoke('recording_action',{action:'close'});true")
  await until(async()=>!(await discover()).some(t=>['recording','recording-border'].includes(new URL(t.url).searchParams.get('window'))),'recording windows closed')
  report.recordings??=[];report.recordings.push({index,selectionMs,readyMs})
  await pause(3000);await sample(`after-recording-${index}`)
}
try {
  receiver = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/desktop-test-receiver.ps1'), '-Directory', clip], { windowsHide: true, stdio: 'ignore' })
  await until(async () => { try { return await readFile(join(clip, 'ready.json')) } catch { return false } }, 'clipboard backup')
  host = spawn(build.executable, [], { windowsHide: true, env: reviewEnvironment(data, join(data, 'webview'), { BSHOT_OCR_TIMINGS: '1' }), stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', b => log += b); host.stderr.on('data', b => log += b)
  const target = await until(async () => {
    if (host.exitCode !== null) throw Error(`Application exited: ${host.exitCode}`)
    return (await discover()).find(t => t.url === 'http://tauri.localhost/')
  }, 'main window')
  main = await connect(target); pages.add(main)
  await until(() => main.evaluate('!!document.querySelector(".dashboard")'), 'main ready')
  if(!baseline)await assert.rejects(()=>main.invoke('prepare_screen_recording',{id:'invalid'}),'only a live selection may warm recorder windows')
  // Hide exactly as closing the main window to the tray, without trimming memory.
  const listed = spawnSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts/window-test-native.ps1'), '-ProcessId', String(host.pid), '-Action', 'list'], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(listed.status, 0, listed.stderr)
  const owner = [JSON.parse(listed.stdout)].flat().find(w => w.Title === 'bShot · 截图与贴图')
  assert.ok(owner)
  const closed = spawnSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts/close-test-window.ps1'), '-ProcessId', String(host.pid), '-WindowHandle', String(owner.Handle)], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(closed.status, 0, closed.stderr)
  await pause(3000)
  await sample('idle-before')
  await capture(1, 'cancel')
  await capture(2, 'cancel', 'screenshot-pin')
  for (let i = 3; i <= 5; i++) await capture(i, 'pin-close', 'screenshot-pin')
  await capture(6, 'pin-close-immediate', 'screenshot-pin')
  await pause(20000)
  await sample('idle-after-20s')
  for(let index=1;index<=3;index++)await recording(index)
  // Attribute the cost of the optional spare separately from captured pixels.
  const settings = (await main.invoke('get_app_info')).settings
  await main.invoke('save_settings', { settings: { ...settings, screenshot: { ...settings.screenshot, enabled: false } } })
  await pause(3000)
  await sample('capture-disabled')
  const hostBytes = sample => sample.processes.find(p => p.role === 'host').privateBytes
  const before = hostBytes(report.samples[0])
  for (const entry of report.samples.filter(s => s.stage.includes('pin-close') || s.stage === 'pin-idle-after-ocr' || s.stage === 'idle-after-20s')) {
    assert.ok(hostBytes(entry) < before + 64 * 1048576, `${entry.stage}: OCR native buffers remained allocated`)
  }
  for (const entry of report.samples.filter(s => s.stage.startsWith('after-'))) {
    const expected=baseline?['main','capture-standby','recording','recording-border']:['main','capture-standby']
    assert.ok(entry.views.every(kind => expected.includes(kind)), `${entry.stage}: capture or pin window leaked`)
    assert.ok(entry.processes.filter(p => p.role === 'renderer').length <= (baseline?4:2), `${entry.stage}: renderer process leaked`)
  }
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error)
} finally {
  if (host?.exitCode === null && main) {
    await main.evaluate("window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'}).catch(()=>{});true").catch(() => {})
    await until(() => host.exitCode !== null, 'app exit', 5000).catch(() => host.kill())
  }
  for (const page of pages) page.socket.close()
  if (receiver?.exitCode === null) await clipboard('close').catch(() => receiver.kill())
  await writeReviewReport(root, report)
  await writeFile(join(root, 'app.log'), log)
  console.log('Report: ' + join(root, 'report.json'))
}
