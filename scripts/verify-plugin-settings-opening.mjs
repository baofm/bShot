import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createReviewSession } from './lib/review-harness.mjs'
import { connect, until } from './lib/webview-test.mjs'

const session = await createReviewSession('plugin-settings-opening')
const fixtures = join(session.data, 'ocr/plugins')
await mkdir(fixtures, { recursive: true })
await writeFile(join(session.data, 'settings.json'), JSON.stringify({ captureShortcut: '', pinShortcut: '', clipboardShortcut: '', closeAllPinsShortcut: '', theme: 'dark' }))
async function fixture(id, ready = true) {
  const directory = join(fixtures, id)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'worker.exe'), 'not executed by this settings test')
  await writeFile(join(directory, 'plugin.json'), JSON.stringify({ protocolVersion: 1, id, name: id, version: '1.0.0', platform: 'windows-x86_64', executable: 'worker.exe', files: ['worker.exe', 'settings.html'], offline: true, capabilities: ['text'], settings: { page: 'settings.html' } }))
  await writeFile(join(directory, 'settings.html'), `<!doctype html><html><head><style>html{background:#f7f9fd;color:#20314a}html[data-theme=dark]{background:#151d2b;color:#e8eef7}</style></head><body><input id="value"><script>
const send = data => parent.postMessage({channel:'bshot-plugin-settings',...data}, '*');
addEventListener('message', event => { if (event.source !== parent || event.data?.channel !== 'bshot-plugin-settings') return; const data = event.data;
if (data.theme) document.documentElement.dataset.theme = data.theme;
if (data.type === 'init') { document.querySelector('#value').value = data.values.value ?? 'loaded'; document.body.dataset.initialized = 'true'; }
});
window.finishOpening = () => send({type:'initialized'});
send({type:'ready',renderReady:${ready}});
</script></body></html>`)
}
function windows() {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts/window-test-native.ps1'), '-ProcessId', String(session.host.pid), '-Action', 'list'], { windowsHide: true, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return [JSON.parse(result.stdout)].flat()
}
const nativeWindow = name => windows().find(window => window.Title === `${name} 设置 · bShot`)
async function frame(protocol, id) {
  const page = await connect(await until(async () => (await session.discover()).find(target => target.type === 'iframe' && target.url === `http://${protocol}.localhost/${id}`), 'plugin iframe'))
  session.pages.push(page)
  return page
}
async function close(page) {
  await page.evaluate("document.querySelector('header button').click(); true")
  await until(async () => !(await session.discover()).some(target => target.id === page.target.id), 'settings closed')
}
try {
  await fixture('fixture-opening')
  await fixture('fixture-legacy', false)
  const { main } = await session.launch()
  await assert.rejects(main.invoke('plugin_settings_ready'))
  await main.invoke('open_ocr_plugin_settings', { id: 'fixture-opening' })
  let shell = await session.pageFor('ocr-plugin-settings')
  let embedded = await frame('ocr-settings', 'fixture-opening')
  await until(() => embedded.evaluate('document.body.dataset.initialized === "true"'), 'fixture initialized')
  assert.equal(nativeWindow('fixture-opening').Visible, false, 'unprepared settings must stay hidden')
  await main.invoke('open_ocr_plugin_settings', { id: 'fixture-opening' })
  assert.equal(nativeWindow('fixture-opening').Visible, false, 'repeat open must not reveal a loading window')
  assert.equal((await session.discover()).filter(target => target.url.includes('window=ocr-plugin-settings')).length, 1)
  await embedded.evaluate('finishOpening(); true')
  await until(() => nativeWindow('fixture-opening')?.Visible, 'fixture shown')
  assert.equal(await embedded.evaluate('document.documentElement.dataset.theme'), 'dark')
  assert.equal(await embedded.evaluate('document.querySelector("#value").value'), 'loaded')
  session.check('准备完成前原生窗口不可见，重复打开仍等待；初始化后按深色主题一次显示')
  await close(shell)

  await main.invoke('open_ocr_plugin_settings', { id: 'fixture-legacy' })
  shell = await session.pageFor('ocr-plugin-settings')
  embedded = await frame('ocr-settings', 'fixture-legacy')
  await until(() => nativeWindow('fixture-legacy')?.Visible, 'legacy shown')
  assert.equal(await embedded.evaluate('document.body.dataset.initialized'), 'true')
  session.check('旧版第三方插件无需新增初始化消息，仍能显示设置')
  await close(shell)

  await mkdir(join(session.data, 'ocr/plugin-settings'), { recursive: true })
  await writeFile(join(session.data, 'ocr/plugin-settings/fixture-opening.json'), 'invalid json')
  await main.invoke('open_ocr_plugin_settings', { id: 'fixture-opening' })
  shell = await session.pageFor('ocr-plugin-settings')
  await until(() => shell.evaluate('!!document.querySelector("[role=alert]")'), 'load error')
  assert.equal(nativeWindow('fixture-opening').Visible, true)
  await writeFile(join(session.data, 'ocr/plugin-settings/fixture-opening.json'), '{"value":"recovered"}')
  await shell.evaluate("document.querySelector('[role=alert] button').click(); true")
  embedded = await frame('ocr-settings', 'fixture-opening')
  await until(() => embedded.evaluate('document.querySelector("#value").value === "recovered"'), 'error retry')
  await embedded.evaluate('finishOpening(); true')
  session.check('设置读取失败仍显示可关闭的错误页，修复后可重试')
  await close(shell)

  await fixture('fixture-timeout')
  await main.invoke('open_ocr_plugin_settings', { id: 'fixture-timeout' })
  shell = await session.pageFor('ocr-plugin-settings')
  await until(() => shell.evaluate('document.querySelector("[role=alert]")?.textContent.includes("加载超时")'), 'readiness timeout', 12000)
  assert.equal(nativeWindow('fixture-timeout').Visible, true)
  session.check('插件未完成初始化时会显示超时提示，窗口不会一直隐藏')
  await close(shell)

  for (const theme of ['dark', 'light']) {
    await main.invoke('save_settings', { settings: { ...(await main.invoke('get_app_info')).settings, theme } })
    for (const [kind, id, name, protocol, predicate] of [
      ['ocr', 'paddle-ocr', 'PaddleOCR · PP-OCRv5', 'ocr-settings', 'document.querySelectorAll(".model-row").length > 0 && !document.querySelector("#fields").disabled'],
      ['translation', 'online-translation', '在线翻译', 'translate-settings', 'document.querySelectorAll("#accounts section").length === 2'],
    ]) {
      await main.invoke(`open_${kind}_plugin_settings`, { id })
      const pageKind = kind === 'ocr' ? 'ocr-plugin-settings' : 'translate-plugin-settings'
      shell = await session.pageFor(pageKind)
      embedded = await frame(protocol, id)
      await until(() => embedded.evaluate(predicate), 'built-in settings ready')
      const title = (await shell.invoke(`get_${kind}_plugin_settings`)).name
      await until(() => nativeWindow(title)?.Visible, `${name} visible`)
      assert.equal(await shell.evaluate('document.documentElement.dataset.theme'), theme)
      assert.equal(await embedded.evaluate('document.documentElement.dataset.theme'), theme)
      if (theme === 'dark') {
        await embedded.evaluate(kind === 'ocr'
          ? 'document.querySelector("#threads").value = "2"; document.querySelector("form").requestSubmit(); true'
          : 'document.querySelector("#baidu-app-id").value = "settings-opening-test"; document.querySelector("form").requestSubmit(); true')
      }
      await until(async () => {
        const { values } = await shell.invoke(`get_${kind}_plugin_settings`)
        return kind === 'ocr' ? values.threads === 2 : values.baiduAppId === 'settings-opening-test'
      }, 'settings save and reopen persistence')
      const handle = nativeWindow(title).Handle
      await main.invoke(`open_${kind}_plugin_settings`, { id })
      assert.equal(nativeWindow(title).Handle, handle, 'ready window must be reused')
      const screenshot = await shell.send('Page.captureScreenshot', { format: 'png' })
      await writeFile(join(session.root, `${kind}-${theme}.png`), Buffer.from(screenshot.data, 'base64'))
      await close(shell)
    }
  }
  session.check('OCR 与翻译内置设置在深浅色下正常显示、保存、复用窗口，重开后配置保留')
  await session.saveReport({ passed: true })
} catch (error) {
  await session.saveReport({ passed: false, error: error.stack }); throw error
} finally {
  await session.stop()
  console.log(`Report: ${session.root}`)
}
