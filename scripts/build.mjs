import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile, copyFile, open, cp, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'
import { prepareMacos } from './prepare-macos.mjs'

if (process.argv.includes('--debug') && process.argv.includes('--release')) throw Error('--debug 和 --release 不能同时使用')
const release = !process.argv.includes('--debug')
const macos = process.platform === 'darwin'
const review = process.argv.includes('--review')
const targetIndex = process.argv.indexOf('--target')
const triple = targetIndex < 0 ? process.env.CARGO_BUILD_TARGET : process.argv[targetIndex + 1]
if (targetIndex >= 0 && !triple) throw Error('--target 需要 Rust 目标三元组')
const root = resolve(import.meta.dirname, '..')
const artifacts = join(root, 'artifacts/debug-test')
const output = join(root, 'debug-review')
await mkdir(artifacts, { recursive: true })
await mkdir(output, { recursive: true })
const config = JSON.parse(await readFile(join(root, 'src-tauri/tauri.conf.json'), 'utf8'))
const identifier = `${config.identifier}.review`
const overlay = join(artifacts, 'tauri.conf.json')
await writeFile(overlay, JSON.stringify({ identifier, ...(review ? { plugins: { updater: { dangerousInsecureTransportProtocol: true } } } : {}) }, null, 2) + '\n')
const env = { ...process.env }
if (env.CARGO_TARGET_DIR) env.CARGO_TARGET_DIR = resolve(root, env.CARGO_TARGET_DIR)
if (macos) Object.assign(env, await prepareMacos(triple))
const log = await open(join(artifacts, 'build.log'), 'w')
try {
  const prepare = spawn(process.execPath, [join(root, 'scripts/prepare-recording.mjs')], { cwd: root, env, stdio: ['ignore', log.fd, log.fd] })
  const prepared = await new Promise((resolve, reject) => { prepare.once('error', reject); prepare.once('exit', resolve) })
  if (prepared !== 0) throw Error(`资源准备失败，请查看 ${join(artifacts, 'build.log')}`)
  const child = spawn(process.execPath, [join(root, 'node_modules/@tauri-apps/cli/tauri.js'), 'build', ...(release ? [] : ['--debug']), ...(review ? ['--features', 'desktop-review'] : []), ...(triple ? ['--target', triple] : []), ...(macos ? ['--bundles', 'app'] : ['--no-bundle']), '--config', overlay], { cwd: root, env, windowsHide: true, stdio: ['ignore', log.fd, log.fd] })
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
  if (code !== 0) throw Error(`构建失败（${code}），请查看 ${join(artifacts, 'build.log')}`)
} finally { await log.close() }
const profile = release ? 'release' : 'debug'
const target = process.env.CARGO_TARGET_DIR ? resolve(root, process.env.CARGO_TARGET_DIR) : join(root, 'target')
const compiled = triple ? join(target, triple, profile) : join(target, profile)
const application = macos ? join(output, 'debug-test.app') : undefined
const executable = macos ? join(application, 'Contents/MacOS/bshot') : join(output, 'debug-test.exe')
if (macos) {
  await rm(application, { recursive: true, force: true })
  await cp(join(compiled, 'bundle/macos/bShot.app'), application, { recursive: true })
  // Give local debug bundles a valid code identity for macOS privacy settings.
  // Keep an existing Developer ID signature; otherwise use local ad-hoc signing.
  const signingLog = await open(join(artifacts, 'signing.log'), 'w')
  const codesign = async args => {
    const child = spawn('/usr/bin/codesign', args, { stdio: ['ignore', signingLog.fd, signingLog.fd] })
    return await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
  }
  try {
    if (await codesign(['--verify', '--deep', '--strict', application]) !== 0) {
      if (await codesign(['--force', '--sign', '-', application]) !== 0) throw Error('测试程序本地签名失败，请查看 artifacts/debug-test/signing.log')
    }
    if (await codesign(['--verify', '--deep', '--strict', '--verbose=2', application]) !== 0) throw Error('测试程序签名校验失败，请查看 artifacts/debug-test/signing.log')
  } finally { await signingLog.close() }
} else await copyFile(join(compiled, 'bshot.exe'), executable)
if (process.platform === 'win32') {
  const iconLog = await open(join(artifacts, 'icon-check.log'), 'w')
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts/update-exe-icon.ps1'), '-Executable', executable, '-Icon', join(root, 'src-tauri/icons/icon.ico'), '-Artifacts', artifacts], { cwd: root, windowsHide: true, stdio: ['ignore', iconLog.fd, iconLog.fd] })
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
    if (code !== 0) throw Error(`图标检查失败（${code}），请查看 ${join(artifacts, 'icon-check.log')}`)
  } finally { await iconLog.close() }
}
for (const [source, name] of [['src-tauri/resources/ffmpeg/LICENSE.txt', 'FFmpeg-LICENSE.txt'], ['src-tauri/resources/ffmpeg/NOTICE.txt', 'FFmpeg-NOTICE.txt'], ['licenses/reqwest/LICENSE-MIT', 'reqwest-LICENSE-MIT.txt'], ['licenses/reqwest/LICENSE-APACHE', 'reqwest-LICENSE-APACHE.txt'], ['licenses/md-5/LICENSE-MIT', 'md-5-LICENSE-MIT.txt'], ['licenses/md-5/LICENSE-APACHE', 'md-5-LICENSE-APACHE.txt']]) {
  if (macos && source.startsWith('src-tauri/resources/ffmpeg/')) continue
  await copyFile(join(root, source), join(output, name))
}
if (macos) {
  const architecture = triple?.startsWith('aarch64') ? 'arm64' : triple?.startsWith('x86_64') ? 'x64' : process.arch
  await copyFile(join(root, `src-tauri/resources/ffmpeg/macos-${architecture}-LICENSE.txt`), join(output, 'FFmpeg-LICENSE.txt'))
  await copyFile(join(root, 'src-tauri/resources/ffmpeg/MACOS-NOTICE.txt'), join(output, 'FFmpeg-NOTICE.txt'))
  await copyFile(join(root, `src-tauri/resources/ffmpeg/macos-${architecture}-THIRD-PARTY-LICENSES.txt`), join(output, 'FFmpeg-THIRD-PARTY-LICENSES.txt'))
}
if (process.platform === 'win32') await copyFile(join(root, 'src-tauri/resources/ffmpeg/THIRD_PARTY_LICENSES.txt'), join(output, 'FFmpeg-THIRD-PARTY-LICENSES.txt'))
const binary = await readFile(executable)
await writeFile(join(artifacts, 'build.json'), JSON.stringify({ version: config.version, identifier, executable, application, platform: process.platform, arch: process.arch, target: triple, review, profile, bytes: binary.length, sha256: createHash('sha256').update(binary).digest('hex'), builtAt: new Date().toISOString() }, null, 2) + '\n')
console.log(`测试程序：${application ?? executable}（${profile}，主程序 ${(binary.length / 1024 / 1024).toFixed(2)} MiB）`)
