import { loadVerifiedBuild } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { macosRecordingTestTools } from './lib/macos-recording-test-tools.mjs'
import { prepareTestOcr } from './lib/ocr-test-plugin.mjs'

assert.equal(process.platform, 'darwin', '此验收需要 macOS 桌面')
const pluginsOnly = process.argv.includes('--plugins-only')
const offlinePlugins = process.argv.includes('--offline-plugins')
const requireNative = process.argv.includes('--require-native-input') || !!process.env.BSHOT_REVIEW_REQUIRE_NATIVE_INPUT
assert.ok(!(pluginsOnly && requireNative), '--plugins-only 不能声明原生拖选验收')
assert.ok(!(offlinePlugins && requireNative), '严格验收要求所有检查通过，不能跳过在线插件测试')
const build = await loadVerifiedBuild()
assert.equal(build.review, true, '请先使用 desktop:build -- --review 构建')
const directory = resolve(`artifacts/macos-review/run-${Date.now()}`)
const data = join(directory, `data-${Date.now()}`)
await mkdir(data, { recursive: true })
await prepareTestOcr(data)
const referenceFfmpeg = pluginsOnly ? undefined : (await macosRecordingTestTools()).ffmpeg
// This feature is compiled only by desktop:build -- --review.
const rounds = Math.min(20, Math.max(1, Number.parseInt(process.env.BSHOT_REVIEW_CAPTURE_ROUNDS ?? '3', 10) || 3))
const stdout = join(directory, 'stdout.log'), stderr = join(directory, 'stderr.log')
// Launch the bundle through LaunchServices so privacy checks use bShot's own
// identity, rather than inheriting the terminal's permissions.
const child = spawn('/usr/bin/open', ['-n', '-W', '-a', build.application,
  '--env', `BSHOT_DATA_DIR=${data}`, '--env', `BSHOT_REVIEW_DIR=${directory}`,
  ...(referenceFfmpeg ? ['--env', `BSHOT_REVIEW_REFERENCE_FFMPEG=${referenceFfmpeg}`] : []),
  '--env', 'BSHOT_OCR_TIMINGS=1',
  ...(pluginsOnly ? ['--env', 'BSHOT_REVIEW_PLUGINS_ONLY=1'] : []),
  ...(offlinePlugins ? ['--env', 'BSHOT_REVIEW_OFFLINE_PLUGINS=1'] : []),
  '--env', `BSHOT_REVIEW_CAPTURE_ROUNDS=${rounds}`,
  ...(requireNative ? ['--env', 'BSHOT_REVIEW_REQUIRE_NATIVE_INPUT=1'] : []),
  '--stdout', stdout, '--stderr', stderr,
], { stdio: ['ignore','pipe','pipe'] })
console.log(`桌面验收报告：${join(directory, 'report.json')}`)
let output = ''
child.stdout.on('data',bytes=>output+=bytes)
child.stderr.on('data',bytes=>output+=bytes)
let timedOut = false
let stopLauncher
// Extended capture runs get the same per-round allowance as the default run.
const timer = setTimeout(async () => {
  timedOut = true
  // open -W is only the waiter. Signal the test app so its existing SIGTERM
  // handler can restore the clipboard before exiting.
  try {
    const { pid } = JSON.parse(await readFile(join(directory, 'process.json'), 'utf8'))
    if (Number.isInteger(pid) && pid > 1) process.kill(pid, 'SIGTERM')
  } catch { /* The app may have failed before creating its test session. */ }
  if (child.exitCode === null && child.signalCode === null) stopLauncher = setTimeout(() => child.kill('SIGTERM'), 3000)
}, 300000 + rounds * 30000)
let code
try { code = await new Promise((ok,fail)=>{child.once('error',fail);child.once('exit',ok)}) }
finally { clearTimeout(timer); clearTimeout(stopLauncher) }
const logs = await Promise.all([stdout, stderr].map(path => readFile(path, 'utf8').catch(error => {
  if (error.code === 'ENOENT') return ''
  throw error
})))
await writeFile(join(directory,'run.log'),output + logs.join(''))
assert.equal(timedOut,false,'桌面验收超时，请确认使用 --review 构建')
assert.equal(code,0,`桌面验收失败，查看 ${join(directory,'report.json')} 与 run.log`)
const report = JSON.parse(await readFile(join(directory,'report.json'),'utf8').catch(error => {
  if (error.code === 'ENOENT') throw Error(`验收未生成报告，请完全退出已运行的 bShot 后重试：${directory}`)
  throw error
}))
report.build = build
report.mode = pluginsOnly ? 'plugins-only' : requireNative ? 'full-native' : 'full'
report.offlinePlugins = offlinePlugins
report.referenceFfmpeg = referenceFfmpeg
await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
assert.equal(report.passed,true,typeof report.error === 'string' ? report.error : report.error?.message ?? JSON.stringify(report.error))
if (requireNative) {
  assert.equal(report.checks.filter(check => check.nativeInput === true && check.passed).length, rounds, '原生鼠标拖选轮数不完整')
  assert.equal(report.checks.some(check => check.skipped), false, '原生输入验收不允许跳过')
}
const passed = report.checks.filter(check => check.passed).length
const skipped = report.checks.filter(check => check.skipped).length
console.log(`${passed} 项 macOS 桌面检查通过，${skipped} 项跳过：${join(directory,'report.json')}`)
