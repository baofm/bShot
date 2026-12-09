import { createReviewSession, createSolidPng, writeHistoryRecord } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { until, pause } from './lib/webview-test.mjs'

const session = await createReviewSession('pin-auto-ocr')
const { root, data, report, discover, check, pageFor, stop } = session
const plugin = join(data, 'ocr/plugins/fixture-auto-ocr'), records = join(data, 'screenshots')
await mkdir(plugin, { recursive: true }); await mkdir(records, { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ captureShortcut: '', pinShortcut: '', clipboardShortcut: '', closeAllPinsShortcut: '' }))
await writeFile(join(data, 'ocr/settings.json'), JSON.stringify({ active: 'fixture-auto-ocr' }))
const worker = join(root, 'worker.rs')
await writeFile(worker, String.raw`use std::{fs,io::Write,time::Duration};
fn main(){
 let args=std::env::args().collect::<Vec<_>>();
 let input=fs::read_to_string(&args[2]).unwrap();
 let automatic=input.contains("\"characters\":true");
 let mut log=fs::OpenOptions::new().create(true).append(true).open("requests.jsonl").unwrap();
 writeln!(log,"{{\"pid\":{},\"automatic\":{}}}",std::process::id(),automatic).unwrap();
 if automatic&&fs::metadata("slow-auto").is_ok(){std::thread::sleep(Duration::from_secs(60));}
 if !automatic&&fs::metadata("slow-manual").is_ok(){std::thread::sleep(Duration::from_secs(2));}
 fs::write(&args[4],br#"{"protocolVersion":1,"text":"fixture OCR text","lines":[[{"text":"A","points":[[10,10],[30,10],[30,30],[10,30]]}]]}"#).unwrap();
}`)
const compiled = spawnSync('rustc', ['--edition=2024', worker, '-o', join(plugin, 'worker.exe')], { windowsHide: true, encoding: 'utf8' })
assert.equal(compiled.status, 0, compiled.stderr)
await writeFile(join(plugin, 'plugin.json'), JSON.stringify({ protocolVersion: 1, id: 'fixture-auto-ocr', name: '自动识别测试插件', version: '1.0.0', platform: 'windows-x86_64', executable: 'worker.exe', files: ['worker.exe'], capabilities: ['text', 'characters'], offline: true }))
const png = await createSolidPng(root, { width: 240, height: 120, color: 'White' }), id = 'd'.repeat(32)
await writeHistoryRecord(records, { id, width: 240, height: 120, png })
let host, main, history
const requests = async () => { try { return (await readFile(join(plugin, 'requests.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse) } catch (error) { if (error.code === 'ENOENT') return []; throw error } }
const automaticCount = async () => (await requests()).filter(item => item.automatic).length
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
async function start() {
  ;({ host, main } = await session.launch())
  await main.evaluate("Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.trim()==='截图与贴图').click();true")
  await main.invoke('app_action', { action: 'history' }); history = await pageFor('screenshot-history')
}

const settings = async () => (await main.invoke('get_app_info')).settings
async function toggle(enabled) {
  await until(() => main.evaluate('!document.querySelector("[aria-label=贴图时自动识别文字]").disabled'), 'toggle ready')
  assert.equal(await main.evaluate('document.querySelector("[aria-label=贴图时自动识别文字]").getAttribute("aria-checked")'), String(!enabled))
  await main.evaluate('document.querySelector("[aria-label=贴图时自动识别文字]").click();true')
  await until(async () => (await settings()).pinAutoOcr === enabled, 'toggle saved')
  await until(() => main.evaluate(`document.querySelector('[aria-label=贴图时自动识别文字]').getAttribute('aria-checked')==='${enabled}' && !document.querySelector('[aria-label=贴图时自动识别文字]').disabled`), 'toggle rendered')
}
async function newPin() {
  const existing = (await discover()).map(t => t.id)
  await history.invoke('screenshot_history_action', { action: 'pin', id })
  const pin = await pageFor('image', existing)
  await until(() => pin.evaluate('document.querySelector(".image-preview")?.getAttribute("aria-busy")==="false"'), 'pin ready')
  return pin
}
const lines = pin => pin.evaluate('document.querySelectorAll(".pin-text-line").length')
try {
  await start()
  assert.equal((await settings()).pinAutoOcr, true)
  const pin = await newPin()
  await until(async () => await lines(pin) > 0, 'default auto OCR')
  check('旧设置缺少开关时默认开启，新贴图自动识别并显示文字层')
  await toggle(false)
  await until(() => pin.evaluate('!document.querySelector(".pin-text-layer")'), 'existing text layer cleared')
  const count = await automaticCount(), second = await newPin()
  assert.deepEqual(await second.invoke('recognize_pin_text'), [])
  await pin.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'1',code:'Digit1'}));true")
  await until(async () => (await pin.invoke('get_image_preview')).width === 120, 'rotate while disabled')
  await main.invoke('select_ocr_plugin', { id: 'fixture-auto-ocr' })
  await pause(600)
  assert.equal(await automaticCount(), count)
  assert.equal(await lines(second), 0)
  check('关闭后已有与新贴图均不启动自动识别，旋转、引擎变更与直接请求也不会绕过开关')
  await writeFile(join(plugin, 'slow-manual'), '')
  const manualCount = (await requests()).filter(item => !item.automatic).length
  await second.invoke('preview_image_action', { action: 'ocr' })
  const ocr = await pageFor('screenshot-ocr')
  await until(async () => (await requests()).filter(item => !item.automatic).length > manualCount, 'manual recognition running')
  await toggle(true); await pause(350); await toggle(false)
  await until(() => ocr.evaluate('document.querySelector("textarea")?.value==="fixture OCR text"'), 'manual OCR survives toggles')
  await rm(join(plugin, 'slow-manual'))
  await pause(300); assert.equal(await automaticCount(), count)
  check('关闭自动识别时手动 OCR 仍可使用，切换开关不取消手动任务，队列中的自动任务被取消')
  await toggle(true)
  await until(async () => await lines(pin) > 0 && await lines(second) > 0, 'existing pins resume')
  await toggle(false)
  await writeFile(join(plugin, 'slow-auto'), '')
  const beforeSlow = await automaticCount()
  await toggle(true)
  const running = await until(async () => { const entries = (await requests()).filter(item => item.automatic); return entries.length > beforeSlow && entries.at(-1) }, 'slow auto worker started')
  await toggle(false)
  await until(() => !alive(running.pid), 'automatic worker terminated', 5000)
  await pause(500)
  assert.equal(await automaticCount(), beforeSlow + 1)
  assert.equal(await lines(pin), 0); assert.equal(await lines(second), 0)
  await rm(join(plugin, 'slow-auto'))
  await toggle(true)
  await until(async () => await lines(pin) > 0 && await lines(second) > 0, 'cancelled worker can restart')
  check('重新开启为已打开贴图恢复识别，关闭会结束正在运行的自动 OCR 进程且不会显示迟到结果')
  await toggle(false)
  await stop(); await start()
  assert.equal((await settings()).pinAutoOcr, false)
  assert.equal(await main.evaluate('document.querySelector("[aria-label=贴图时自动识别文字]").getAttribute("aria-checked")'), 'false')
  const beforeRestartPin = await automaticCount(), restartedPin = await newPin()
  await pause(600)
  assert.equal(await automaticCount(), beforeRestartPin); assert.equal(await lines(restartedPin), 0)
  check('关闭状态持久化，重启后新贴图仍不自动识别')
  await main.evaluate('document.querySelector("[aria-label=贴图时自动识别文字]").scrollIntoView({block:"center"});true')
  const shot = await main.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(root, 'settings.png'), Buffer.from(shot.data, 'base64'))
  report.passed = true
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error)
} finally {
  try { await stop() } finally { await session.saveReport() }
  console.log('Report: ' + join(root, 'report.json'))
}
