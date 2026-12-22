import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { connect, targets, until } from './webview-test.mjs'

export async function loadVerifiedBuild(manifestPath = 'artifacts/debug-test/build.json') {
  const build = JSON.parse(await readFile(manifestPath, 'utf8'))
  const actual = await sha256File(build.executable)
  assert.equal(actual, build.sha256, `构建摘要不匹配：${build.executable}`)
  return build
}

export async function sha256File(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

export function reviewEnvironment(data, webview = join(data, 'webview'), extra = {}) {
  return {
    ...process.env,
    ...extra,
    BSHOT_DATA_DIR: data,
    WEBVIEW2_USER_DATA_FOLDER: webview,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0',
  }
}

export async function writeReviewReport(root, report) {
  await mkdir(root, { recursive: true })
  const path = join(root, 'report.json')
  await writeFile(path, JSON.stringify(report, null, 2) + '\n')
  return path
}

export async function createSolidPng(root, { width, height, color = 'White', name = 'fixture.png' }) {
  const output = join(root, name)
  const script = join(root, `${name}.ps1`)
  await writeFile(
    script,
    `param([string]$OutputPath)
Add-Type -AssemblyName System.Drawing
$bitmap = New-Object System.Drawing.Bitmap(${width},${height})
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.Clear([System.Drawing.Color]::${color})
$bitmap.Save($OutputPath,[System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose(); $bitmap.Dispose()
`,
  )
  const made = spawnSync('powershell.exe', ['-NoProfile', '-File', script, '-OutputPath', output], {
    windowsHide: true,
    encoding: 'utf8',
  })
  assert.equal(made.status, 0, made.stderr)
  return await readFile(output)
}

export async function writeHistoryRecord(recordsDir, { id, width, height, png }) {
  await mkdir(recordsDir, { recursive: true })
  const header = Buffer.from(
    JSON.stringify({
      id,
      width,
      height,
      updatedAt: Date.now(),
      document: { version: 1, revision: 0, objects: [] },
      originalBytes: png.length,
      renderedBytes: png.length,
      thumbnailBytes: png.length,
    }),
  )
  const size = Buffer.alloc(4)
  size.writeUInt32LE(header.length)
  await writeFile(
    join(recordsDir, `${id}.bshot`),
    Buffer.concat([Buffer.from('BTSHOT01'), size, header, png, png, png]),
  )
}

export function forceStopReviewHost(host) {
  if (!host?.pid || host.exitCode !== null || host.signalCode !== null) return
  if (process.platform === 'win32') {
    // WebView2 and plugin workers may still hold the isolated profile open.
    const result = spawnSync('taskkill.exe', ['/PID', String(host.pid), '/T', '/F'], {
      windowsHide: true, timeout: 5000, encoding: 'utf8',
    })
    if (result.status === 0) return
  }
  host.kill()
}

export async function createReviewSession(name, { manifestPath } = {}) {
  const build = await loadVerifiedBuild(manifestPath)
  const directory = resolve('artifacts', name)
  await mkdir(directory, { recursive: true })
  const root = await mkdtemp(join(directory, 'run-'))
  const data = join(root, 'data')
  await mkdir(data, { recursive: true })

  const report = { build, checks: [] }
  const pages = []
  let host = null
  let main = null
  let launches = 0
  let log = ''
  let launchError

  const discover = () => {
    if (launchError) throw launchError
    if (host && (host.exitCode !== null || host.signalCode !== null)) {
      throw new Error(`测试程序提前退出：${host.exitCode ?? host.signalCode}\n${log}`)
    }
    return targets([data])
  }
  const check = text => {
    report.checks.push(text)
    console.log('PASS ' + text)
  }

  async function pageFor(kind, excluded = [], { waitForIpc = true } = {}) {
    const target = await until(
      async () => (await discover()).find(t => new URL(t.url).searchParams.get('window') === kind && !excluded.includes(t.id)),
      kind,
    )
    const page = await connect(target)
    page.target = target
    pages.push(page)
    if (waitForIpc) {
      await until(() => page.evaluate('!!window.__TAURI_INTERNALS__?.invoke'), 'IPC ready')
    }
    return page
  }

  async function launch(extraEnv = {}) {
    assert.ok(!host || host.exitCode !== null || host.signalCode !== null, '测试程序仍在运行')
    launchError = undefined
    host = spawn(build.executable, [], {
      windowsHide: true,
      env: reviewEnvironment(data, join(data, `webview-${++launches}`), extraEnv),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    host.once('error', error => { launchError = error })
    host.stdout.on('data', chunk => { log += chunk })
    host.stderr.on('data', chunk => { log += chunk })
    main = await connect(
      await until(async () => (await discover()).find(t => t.url === 'http://tauri.localhost/'), 'main'),
    )
    pages.push(main)
    await until(() => main.evaluate('!!document.querySelector(".dashboard")'), 'main ready')
    return { host, main }
  }

  async function stop() {
    try {
      if (host?.pid && host.exitCode === null && host.signalCode === null) {
        await main?.evaluate("void window.__TAURI_INTERNALS__.invoke('app_action',{action:'exit'});true").catch(() => {})
        try {
          await until(() => host.exitCode !== null || host.signalCode !== null, 'host exit', 5000)
        } catch {
          forceStopReviewHost(host)
          await until(() => host.exitCode !== null || host.signalCode !== null, 'forced host exit', 5000)
        }
      }
    } finally {
      for (const page of pages.splice(0)) page.close()
      main = null
    }
  }

  async function saveReport(extra = {}) {
    const payload = { ...report, ...extra, log }
    await writeFile(join(root, 'app.log'), log)
    return writeReviewReport(root, payload)
  }

  return {
    build,
    root,
    data,
    report,
    pages,
    get host() { return host },
    get main() { return main },
    get log() { return log },
    discover,
    check,
    pageFor,
    launch,
    stop,
    saveReport,
  }
}
