import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createReviewSession } from './lib/review-harness.mjs'
import { until } from './lib/webview-test.mjs'

const baseline = process.argv.includes('--expect-distortion')
const session = await createReviewSession('capture-layout')
assert.equal(session.build.identifier, 'dev.baofm.bshot.review')
const { root, data, report, check } = session
report.observations = []
const desktopState = join(root, 'desktop.json')
let prepared = false
function ps(file, args) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts', file), ...args], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout
}
const windows = () => [JSON.parse(ps('window-test-native.ps1', ['-ProcessId', String(session.host.pid), '-Action', 'list']))].flat()
const overlays = () => windows().filter(w => w.Title === 'bShot 屏幕选择')
const native = (handle, bounds) => JSON.parse(ps('capture-layout-native.ps1', ['-ProcessId', String(session.host.pid), '-WindowHandle', String(handle), ...(bounds ? ['-Place', '-X', String(bounds[0]), '-Y', String(bounds[1]), '-Width', String(bounds[2]), '-Height', String(bounds[3])] : [])]))
const state = page => page.evaluate(`(() => {
  const c=document.querySelector('.frozen-background'),r=c.getBoundingClientRect();
  return {viewport:[innerWidth*devicePixelRatio,innerHeight*devicePixelRatio],scale:devicePixelRatio,pixels:[c.width,c.height],canvas:[r.x*devicePixelRatio,r.y*devicePixelRatio,r.width*devicePixelRatio,r.height*devicePixelRatio]}
})()`)
async function cancel(page) {
  const id = await page.evaluate('new URLSearchParams(location.search).get("request")')
  await page.invoke('finish_screen_selection', { id, rectangle: null })
  await until(async () => !(await session.discover()).some(t => t.id === page.target.id), 'capture closes')
}
async function begin(display, gate, cold = false) {
  let page = await session.pageFor('capture-standby')
  if (cold) {
    for (const w of overlays()) ps('close-test-window.ps1', ['-ProcessId', String(session.host.pid), '-WindowHandle', String(w.Handle)])
    await until(async () => !(await session.discover()).some(t => t.id === page.target.id), 'standby closes')
  } else if (gate) {
    await page.evaluate(`(() => {
      const original=window.fetch.bind(window);let blocked=false;
      window.fetch=async(url,options)=>{
        if(!blocked && String(url)==='http://ipc.localhost/'+${JSON.stringify(gate)}) {
          blocked=true;window.layoutBlocked=true;
          await new Promise(resolve=>{window.layoutRelease=resolve});
        }
        return original(url,options);
      };return true;
    })()`)
  }
  ps('desktop-selection-native.ps1', ['-Action', 'cursor', '-StatePath', desktopState, '-X', String(Math.round(display[0]+display[2]*.65)), '-Y', String(Math.round(display[1]+display[3]*.55))])
  const main = windows().find(w => w.Title === 'bShot · 截图与贴图')
  ps('global-shortcut-test.ps1', ['-ProcessId', String(session.host.pid), '-WindowHandle', String(main.Handle), '-FunctionKey', '10'])
  if(cold) page = await session.pageFor('frozen-screen')
  if(gate) await until(() => page.evaluate('window.layoutBlocked===true'), 'capture initialization gated')
  return page
}
async function verify(page, name) {
  await until(() => page.evaluate('performance.getEntriesByName("screenshot:shown").length===1'), 'capture shown')
  const id = await page.evaluate('new URLSearchParams(location.search).get("request")')
  const visible = overlays().filter(w => w.Visible)
  assert.equal(visible.length, 1)
  const observation = { name, native: native(visible[0].Handle), renderer: await state(page) }
  report.observations.push(observation)
  // Observe the visible window first: a metadata request may prepare its bounds.
  const info = await page.invoke('get_frozen_screen_info', { id })
  const expected = [...info.origin, info.width, info.height]
  if (baseline) {
    assert.notDeepEqual(observation.native.bounds, expected)
    assert.ok(Math.abs(observation.renderer.canvas[2]-info.width)>100, 'baseline must exhibit compression')
    check('baseline: full desktop bitmap is compressed into a single-monitor window')
  } else {
    assert.deepEqual(observation.native.bounds, expected)
    observation.renderer.viewport.forEach((v,i) => assert.ok(Math.abs(v-expected[i+2])<=observation.renderer.scale, `viewport ${observation.renderer.viewport} != ${expected.slice(2)}`))
    observation.renderer.canvas.forEach((v,i) => assert.ok(Math.abs(v-[0,0,info.width,info.height][i])<.1, 'canvas must preserve physical pixel geometry'))
    assert.deepEqual(observation.renderer.pixels, expected.slice(2))
    check(name)
  }
  if(name.includes('show_frozen_screen')) {
    const shot = await page.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(root, baseline ? 'baseline.png' : 'repaired.png'), Buffer.from(shot.data, 'base64'))
  }
  await cancel(page)
}
try {
  await writeFile(join(data,'settings.json'), JSON.stringify({captureShortcut:'Ctrl+Alt+Shift+F10',pinShortcut:'Ctrl+Alt+Shift+F11',clipboardShortcut:'',closeAllPinsShortcut:''}))
  report.displays=JSON.parse(ps('desktop-selection-native.ps1',['-Action','prepare','-StatePath',desktopState])).screens
  prepared=true
  assert.ok(report.displays.length>=2, 'Requires two real monitors')
  await session.launch({ BSHOT_SCREENSHOT_TIMINGS: '1' })
  assert.deepEqual((await session.main.invoke('get_app_info')).shortcutErrors, [])
  await session.main.invoke('app_action',{action:'hide-main'})
  const cases=baseline ? [['show_frozen_screen',report.displays[0]]] : [
    ['get_frozen_screen_info',report.displays[0]],
    ['read_frozen_screen',report.displays[0]],
    ['show_frozen_screen',report.displays[0]],
    ['show_frozen_screen',report.displays[1]],
  ]
  for(const [gate,forcedDisplay] of cases) {
    const page=await begin(report.displays[0],gate)
    const overlay=overlays()[0]
    assert.ok(overlay && !overlay.Visible)
    const forced=native(overlay.Handle,forcedDisplay)
    assert.equal(forced.visible,false)
    await until(async()=>Math.abs((await page.evaluate('innerWidth*devicePixelRatio'))-forcedDisplay[2])<2,'single-screen viewport injected')
    report.observations.push({name:`injected at ${gate}`,native:forced})
    if(!baseline && gate==='show_frozen_screen') {
      const before=await state(page)
      assert.ok(Math.abs(before.canvas[2]-before.pixels[0])<.1, 'even a wrong viewport must not stretch the bitmap')
      const id=await page.evaluate('new URLSearchParams(location.search).get("request")')
      const stale={id,viewport:[before.viewport[0]/before.scale,before.viewport[1]/before.scale,before.scale]}
      assert.equal(await page.invoke('show_frozen_screen',stale),false,'repair frame before revealing')
      assert.equal(await page.invoke('show_frozen_screen',stale),false,'reject a stale renderer viewport after native repair')
      assert.equal(native(overlay.Handle).visible,false,'remain hidden while renderer catches up')
      check('native repair and stale renderer handshake stay hidden; bitmap never compresses')
    }
    await page.evaluate('window.layoutRelease();true')
    await verify(page,`restores full desktop after single-monitor size at ${gate}`)
  }
  if(!baseline) {
    // Move the warm window to each monitor before activation to exercise DPI transitions.
    for(const display of report.displays) {
      await session.pageFor('capture-standby')
      report.observations.push({name:'standby moved to monitor',native:native(overlays()[0].Handle,display)})
      await verify(await begin(display),`warm capture from desktop ${display.join(',')}`)
      await verify(await begin(display,undefined,true),`cold capture from desktop ${display.join(',')}`)
    }
    for(let i=0;i<6;i++) await verify(await begin(report.displays[i%report.displays.length]),`repeated desktop capture ${i+1}`)
  }
  report.passed=true
} catch(error) { report.passed=false;report.error=error.stack;process.exitCode=1;console.error(error) }
finally {
  await session.stop()
  if(prepared) ps('desktop-selection-native.ps1',['-Action','restore','-StatePath',desktopState])
  console.log('Report: '+await session.saveReport())
}
