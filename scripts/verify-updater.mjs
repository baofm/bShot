import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createReviewSession } from './lib/review-harness.mjs'
import { until } from './lib/webview-test.mjs'
import { writeUpdateMetadata } from './lib/updater-release.mjs'

const session = await createReviewSession('updater')
assert.equal(session.build.review, true, '需要 pnpm desktop:build --review')
const key = join(session.root, 'fixture.key'), payloadFile = join(session.root, 'bShot_0.2.0_x64-setup.exe')
const payload = randomBytes(2 * 1024 * 1024)
await writeFile(payloadFile, payload)
function sign(args) {
  const result = spawnSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'signer', ...args], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, '测试签名命令失败')
}
sign(['generate', '--ci', '--write-keys', key])
sign(['sign', '--private-key-path', key, '--app-version', '0.2.0', payloadFile])
const pubkey = (await readFile(`${key}.pub`, 'utf8')).trim()
const signature = (await readFile(`${payloadFile}.sig`, 'utf8')).trim()
const configuredEndpoint = new URL(JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8')).plugins.updater.endpoints[0])
const repository = configuredEndpoint.pathname.split('/').slice(1, 3).join('/')
await writeUpdateMetadata({ directory: session.root, repository, version: '0.2.0', pubkey, notes: '测试中文更新说明\n支持应用内更新。', pubDate: new Date().toISOString() })
const published = JSON.parse(await readFile(join(session.root, 'latest.json'), 'utf8'))
let mode = 'available', installerRequests = 0, origin, redirectedOrigin
const proxyRequests = [], directRequests = [], tunnels = []
const server = createServer((request, response) => {
  const target = new URL(request.url, origin)
  if (request.url.startsWith('http://')) proxyRequests.push(target.href)
  else directRequests.push(target.href)
  if (target.pathname === '/latest.json') {
    if (mode === 'missing') { response.writeHead(404).end(); return }
    if (mode === 'offline') { response.writeHead(503).end(); return }
    const version = mode === 'current' ? session.build.version : mode === 'older' ? '0.0.9' : mode === 'prerelease' ? '0.2.0-beta.1' : mode === 'wrong-version' ? '0.3.0' : '0.2.0'
    const manifest = { ...published, version, platforms: { 'windows-x86_64': { signature, url: `${origin}/installer.exe` } } }
    if (mode === 'wrong-platform') manifest.platforms = { 'darwin-aarch64': manifest.platforms['windows-x86_64'] }
    if (mode === 'unsafe-url') manifest.platforms['windows-x86_64'].url = 'https://example.com/installer.exe'
    if (mode === 'https-download') manifest.platforms = published.platforms
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(manifest)); return
  }
  if (target.pathname === '/installer.exe') {
    installerRequests++
    if (mode === 'proxy-failure') { response.writeHead(502).end(); return }
    response.writeHead(302, { Location: `${redirectedOrigin}/payload.exe` }).end(); return
  }
  if (target.pathname === '/payload.exe') {
    const bytes = mode === 'tampered' ? Buffer.from('corrupted installer') : payload
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length })
    if (mode !== 'slow') { response.end(bytes); return }
    let offset = 0
    const timer = setInterval(() => {
      response.write(bytes.subarray(offset, offset + 32768)); offset += 32768
      if (offset >= bytes.length) { clearInterval(timer); response.end() }
    }, 80)
    response.on('close', () => clearInterval(timer)); return
  }
  response.writeHead(404).end()
})
server.on('connect', (request, socket) => {
  tunnels.push(request.url)
  socket.on('error', () => {})
  socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
origin = `http://127.0.0.1:${server.address().port}`
// Nothing listens on 127.0.0.2: reaching this URL requires the test proxy.
redirectedOrigin = `http://127.0.0.2:${server.address().port}`
await writeFile(join(session.data, 'settings.json'), JSON.stringify({ captureShortcut: '', pinShortcut: '', clipboardShortcut: '', closeAllPinsShortcut: '', theme: 'light' }))
try {
  const proxyEnv = {
    HTTP_PROXY: origin, HTTPS_PROXY: origin, ALL_PROXY: '', NO_PROXY: 'unused.invalid',
    http_proxy: origin, https_proxy: origin, all_proxy: '', no_proxy: 'unused.invalid',
  }
  const { main } = await session.launch({
    BSHOT_UPDATE_REVIEW_ENDPOINT: `${origin}/latest.json`, BSHOT_UPDATE_REVIEW_PUBKEY: pubkey, ...proxyEnv,
  })
  const click = label => main.evaluate(`(()=>{const button=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!button||button.disabled)throw Error('button unavailable');button.click();return true})()`)
  await click('关于 bShot')
  await until(() => main.evaluate('!!document.querySelector(".app-updater button:not(:disabled)")'), 'updater ready')
  for (const scenario of ['current', 'older', 'prerelease']) {
    mode = scenario
    const status = await main.invoke('check_app_update')
    assert.equal(status.phase, 'current')
  }
  session.check('相同版本、旧版本、预览版均不触发正式版升级')
  mode = 'available'
  await click('检查更新')
  await until(() => main.evaluate('document.querySelector(".release-notes")?.textContent.includes("测试中文更新说明")'), 'release notes')
  assert.equal(installerRequests, 0, 'checking must not download')
  mode = 'slow'
  await click('下载更新')
  await until(async () => (await main.invoke('app_update_status')).downloaded > 0, 'download progress')
  await click('通用设置'); await click('关于 bShot')
  await until(() => main.evaluate('!!document.querySelector("progress")'), 'progress after navigation')
  await click('取消下载')
  await until(async () => (await main.invoke('app_update_status')).phase === 'available', 'cancelled download')
  session.check('检查只显示说明，下载显示进度，切换页面后保留状态并可取消')
  mode = 'tampered'
  let status = await main.invoke('download_app_update')
  assert.equal(status.phase, 'available'); assert.match(status.message, /签名校验失败/)
  mode = 'wrong-version'
  await main.invoke('check_app_update')
  status = await main.invoke('download_app_update')
  assert.equal(status.phase, 'available'); assert.match(status.message, /签名校验失败/)
  session.check('安装包被篡改或清单版本与签名不符时阻止安装')
  mode = 'https-download'
  await main.invoke('check_app_update')
  status = await main.invoke('download_app_update')
  assert.equal(status.phase, 'available'); assert.match(status.message, /网络或系统代理/)
  assert.ok(tunnels.includes('github.com:443'), 'HTTPS installer download must connect through the proxy')
  mode = 'available'
  await main.invoke('check_app_update')
  mode = 'proxy-failure'
  status = await main.invoke('download_app_update')
  assert.equal(status.phase, 'available'); assert.match(status.message, /网络或系统代理/)
  assert.equal(directRequests.length, 0, 'proxy errors must not fall back to direct requests')
  mode = 'available'
  status = await main.invoke('download_app_update')
  assert.equal(status.phase, 'ready')
  for (const url of [`${origin}/latest.json`, `${origin}/installer.exe`, `${redirectedOrigin}/payload.exe`]) {
    assert.ok(proxyRequests.includes(url), `request must pass through proxy: ${url}`)
  }
  assert.equal(directRequests.length, 0, 'all updater requests must follow the configured proxy')
  session.check('检查、下载和重定向均经过代理；代理失败不会改为直连，恢复后可重试')
  assert.match(status.installDisabledReason, /测试版本/)
  await assert.rejects(main.invoke('install_app_update'), /测试版本/)
  await until(() => main.evaluate('document.querySelector(".app-updater")?.textContent.includes("通过签名校验")'), 'verified download UI')
  assert.equal(await main.evaluate('Array.from(document.querySelectorAll("button")).some(b=>b.textContent.trim()==="安装并重启")'), false)
  const screenshot = await main.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(session.root, 'updater-ready.png'), Buffer.from(screenshot.data, 'base64'))
  session.check('下载重试与真实签名校验通过，测试版本从界面和原生接口均禁止安装')
  for (const scenario of ['missing', 'offline', 'wrong-platform', 'unsafe-url']) {
    mode = scenario; status = await main.invoke('check_app_update')
    assert.equal(status.phase, 'idle'); assert.ok(status.message); assert.equal(status.release, null)
  }
  session.check('清单缺失、服务失败、平台不支持、非项目下载地址均显示错误且清理旧更新')
  await main.invoke('app_action', { action: 'history' })
  const history = await session.pageFor('screenshot-history')
  await assert.rejects(history.invoke('check_app_update'))
  await assert.rejects(history.invoke('install_app_update'))
  session.check('历史等其他窗口无权检查或安装应用更新')
  await session.stop()
  const previousTunnels = tunnels.length
  const productionEndpoint = await session.launch({ ...proxyEnv, BSHOT_UPDATE_REVIEW_ENDPOINT: '', BSHOT_UPDATE_REVIEW_PUBKEY: '' })
  status = await productionEndpoint.main.invoke('check_app_update')
  assert.equal(status.phase, 'idle'); assert.match(status.message, /网络或系统代理/)
  assert.ok(tunnels.slice(previousTunnels).includes('github.com:443'), 'production HTTPS update check must connect through the proxy')
  session.check('正式 HTTPS 更新地址与安装包地址均通过代理 CONNECT 连接，连接失败如实报错')
  await session.saveReport({ passed: true })
} catch (error) {
  await session.saveReport({ passed: false, error: error.stack }); throw error
} finally {
  await session.stop()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  console.log(`Report: ${session.root}`)
}
