import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile, copyFile, access, open, cp, readdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { writeBrotliResource } from './lib/compressed-resource.mjs'
import { prepareMacosOcr } from './prepare-macos.mjs'
import { prepareWindowsOcr } from './prepare-ocr.mjs'

const root = resolve(import.meta.dirname, '..')
const artifacts = join(root, 'artifacts/ocr-plugin')
const index = process.argv.indexOf('--target')
const requestedTarget = index < 0 ? (process.env.CARGO_BUILD_TARGET ?? process.env.TAURI_ENV_TARGET_TRIPLE) : process.argv[index + 1]
if (index >= 0 && !requestedTarget) throw Error('--target 需要 Rust 目标三元组')
const target = requestedTarget ?? (process.platform === 'win32' ? 'x86_64-pc-windows-msvc' : undefined)
const os = target?.includes('apple-darwin') ? 'macos' : target?.includes('windows') ? 'windows' : process.platform === 'darwin' ? 'macos' : 'windows'
if (!['win32', 'darwin'].includes(process.platform)) throw Error('目前提供 Windows/macOS OCR 插件构建')
const arch = target?.split('-')[0] ?? (process.arch === 'arm64' ? 'aarch64' : 'x86_64')
const platform = `${os}-${arch}`
// Build the worker independently, then embed its package in the host.
const output = join(artifacts, `paddle-ocr-${platform}`)
await mkdir(output, { recursive: true })
const env = { ...process.env }
if (env.CARGO_TARGET_DIR) env.CARGO_TARGET_DIR = resolve(root, env.CARGO_TARGET_DIR)
if (process.platform === 'darwin') Object.assign(env, await prepareMacosOcr(target))
else Object.assign(env, await prepareWindowsOcr(target))
if (process.platform === 'win32') {
  // The pinned MNN archive uses /MT; match it in both Rust and the C++ wrapper.
  // An explicit --target keeps this flag off host proc-macro crates.
  if (env.CARGO_ENCODED_RUSTFLAGS) env.CARGO_ENCODED_RUSTFLAGS += '\x1f-C\x1ftarget-feature=+crt-static'
  else env.RUSTFLAGS = `${env.RUSTFLAGS ?? ''} -C target-feature=+crt-static`.trim()
}
if (process.platform === 'win32' && !env.LIBCLANG_PATH) {
  const clang = join(root, 'artifacts/build-tools/clang')
  try { await access(join(clang, 'libclang.dll')); env.LIBCLANG_PATH = clang } catch {}
}
const log = await open(join(artifacts, 'build.log'), 'w')
try {
  const child = spawn('cargo', ['build', '--profile', 'ocr-release', '--locked', '--manifest-path', join(root, 'plugins/paddle-ocr/Cargo.toml'), ...(target ? ['--target', target] : [])], { cwd: root, env, windowsHide: true, stdio: ['ignore', log.fd, log.fd] })
  const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
  if (code !== 0) throw Error(`OCR 插件构建失败，请查看 ${join(artifacts, 'build.log')}`)
} finally { await log.close() }
const targetRoot = process.env.CARGO_TARGET_DIR ? resolve(root, process.env.CARGO_TARGET_DIR) : join(root, 'target')
const compiled = join(targetRoot, ...(target ? [target] : []), 'ocr-release')
const executable = os === 'windows' ? 'bshot-ocr-paddle.exe' : 'bshot-ocr-paddle'
await copyFile(join(compiled, executable), join(output, executable))
await cp(join(root, 'plugins/paddle-ocr/models'), join(output, 'models'), { recursive: true })
await copyFile(join(root, 'vendor/ocr-rs/LICENSE'), join(output, 'ocr-rs-LICENSE.txt'))
await copyFile(join(root, 'plugins/paddle-ocr/settings.html'), join(output, 'settings.html'))
// macOS copies preserve execute permission. Sign the separate executable locally.
if (os === 'macos') {
  const child = spawn('/usr/bin/codesign', ['--force', '--sign', '-', join(output, executable)], { stdio: 'inherit' })
  const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
  if (code !== 0) throw Error('OCR 插件本地签名失败')
}
const models = (await readdir(join(output, 'models'))).sort().map(name => `models/${name}`)
const manifest = { protocolVersion: 1, id: 'paddle-ocr', name: 'PaddleOCR · PP-OCRv5', version: '0.4.0', platform, executable, files: [executable, 'ocr-rs-LICENSE.txt', 'settings.html', ...models], capabilities: ['text', 'characters'], offline: true, settings: { page: 'settings.html' } }
await writeFile(join(output, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n')
// Embed the independent worker and its resources in the host executable.
const embedded = join(root, 'src-tauri/resources/ocr', platform)
await mkdir(embedded, { recursive: true })
const bundled = []
for (const name of ['plugin.json', ...manifest.files]) {
  const bytes = await readFile(join(output, name))
  const compressed = join(embedded, name.replaceAll('/', '__') + '.br')
  await writeBrotliResource(compressed, bytes)
  bundled.push({ name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), compressed })
}
const table = 'const FILES: &[BundledFile] = &[\n' + bundled.map(file =>
  '    BundledFile { path: ' + JSON.stringify(file.name) + ', size: ' + file.bytes + ', sha256: ' + JSON.stringify(file.sha256) + ', compressed: include_bytes!(' + JSON.stringify(file.compressed) + ') },'
).join('\n') + '\n];\n'
const tablePath = join(embedded, 'bundle.rs')
let oldTable
try { oldTable = await readFile(tablePath, 'utf8') } catch {}
if (oldTable !== table) await writeFile(tablePath, table)
const archive = `${output}.zip`
const pack = os === 'windows'
  ? spawn('powershell.exe', ['-NoProfile', '-Command', "$ErrorActionPreference='Stop'; Compress-Archive -LiteralPath $env:BSHOT_OCR_PACKAGE -DestinationPath $env:BSHOT_OCR_ZIP -Force"], { windowsHide: true, env: { ...process.env, BSHOT_OCR_PACKAGE: output, BSHOT_OCR_ZIP: archive }, stdio: 'inherit' })
  : spawn('/usr/bin/ditto', ['-c', '-k', '--keepParent', output, archive], { stdio: 'inherit' })
const packed = await new Promise((ok, fail) => { pack.once('error', fail); pack.once('exit', ok) })
if (packed !== 0) throw Error('OCR 插件打包失败')
const files = await Promise.all(['plugin.json', ...manifest.files].map(async name => {
  const bytes = await readFile(join(output, name)); return { name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
}))
await writeFile(join(artifacts, 'build.json'), JSON.stringify({ platform, output, archive, files, builtAt: new Date().toISOString() }, null, 2) + '\n')
console.log(`独立 OCR 插件：${archive}`)
