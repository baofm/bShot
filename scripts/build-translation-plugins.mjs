import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile, copyFile, open } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { writeBrotliResource } from './lib/compressed-resource.mjs'

const root = resolve(import.meta.dirname, '..')
const artifacts = join(root, 'artifacts/translation-plugins')
const index = process.argv.indexOf('--target')
const target = index < 0 ? (process.env.CARGO_BUILD_TARGET ?? process.env.TAURI_ENV_TARGET_TRIPLE) : process.argv[index + 1]
if (index >= 0 && !target) throw Error('--target 需要 Rust 目标三元组')
if (!['win32', 'darwin'].includes(process.platform)) throw Error('目前提供 Windows/macOS 翻译插件构建')
const os = target?.includes('apple-darwin') ? 'macos' : target?.includes('windows') ? 'windows' : process.platform === 'darwin' ? 'macos' : 'windows'
const arch = target?.split('-')[0] ?? (process.arch === 'arm64' ? 'aarch64' : 'x86_64')
const platform = `${os}-${arch}`
await mkdir(artifacts, { recursive: true })
const log = await open(join(artifacts, 'build.log'), 'w')
const env = { ...process.env }
if (env.CARGO_TARGET_DIR) env.CARGO_TARGET_DIR = resolve(root, env.CARGO_TARGET_DIR)
async function run(program, args, options = {}) {
  const child = spawn(program, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', log.fd, log.fd], ...options })
  const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
  if (code !== 0) throw Error(`翻译插件构建失败，请查看 ${join(artifacts, 'build.log')}`)
}
const packages = []
try {
  await run('cargo', ['build', '--release', '--locked', '--manifest-path', join(root, 'plugins/translation/Cargo.toml'), ...(target ? ['--target', target] : [])])
  const targetRoot = process.env.CARGO_TARGET_DIR ? resolve(root, process.env.CARGO_TARGET_DIR) : join(root, 'target')
  const executable = os === 'windows' ? 'bshot-translation.exe' : 'bshot-translation'
  const compiled = join(targetRoot, ...(target ? [target] : []), 'release', executable)
  const embedded = join(root, 'src-tauri/resources/translation', platform)
  await mkdir(embedded, { recursive: true })
  const bundled = []
  for (const [id, name] of [['online-translation', '在线翻译']]) {
    const output = join(artifacts, `${id}-${platform}`)
    await mkdir(output, { recursive: true })
    await copyFile(compiled, join(output, executable))
    if (os === 'macos') await run('/usr/bin/codesign', ['--force', '--sign', '-', join(output, executable)])
    for (const page of ['settings.html', 'translation.html']) await copyFile(join(root, 'plugins/translation', page), join(output, page))
    const licenses = []
    for (const library of ['reqwest', 'md-5']) for (const license of ['MIT', 'APACHE']) {
      const file = `${library}-LICENSE-${license}.txt`
      await copyFile(join(root, 'licenses', library, `LICENSE-${license}`), join(output, file)); licenses.push(file)
    }
    const manifest = { protocolVersion: 2, kind: 'translation', id, name, version: '0.2.0', platform, executable, files: [executable, 'settings.html', 'translation.html', ...licenses], offline: false,
      window: { page: 'translation.html', width: 640, height: 560, minWidth: 420, minHeight: 420 },
      settings: { page: 'settings.html', secretFields: ['baiduSecret', 'youdaoSecret'], requiredFields: [] } }
    await writeFile(join(output, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n')
    for (const name of ['plugin.json', ...manifest.files]) {
      const bytes = await readFile(join(output, name))
      // Content-addressed resources reuse the existing compression cache.
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const compressed = join(embedded, `${sha256}.br`)
      await writeBrotliResource(compressed, bytes)
      bundled.push({ plugin: id, name, bytes: bytes.length, sha256, compressed })
    }
    const archive = `${output}.zip`
    if (os === 'windows') await run('powershell.exe', ['-NoProfile', '-Command', "$ErrorActionPreference='Stop'; Compress-Archive -LiteralPath $env:BSHOT_TRANSLATION_PACKAGE -DestinationPath $env:BSHOT_TRANSLATION_ZIP -Force"], { env: { ...process.env, BSHOT_TRANSLATION_PACKAGE: output, BSHOT_TRANSLATION_ZIP: archive } })
    else await run('/usr/bin/ditto', ['-c', '-k', '--keepParent', output, archive])
    packages.push({ id, output, archive })
  }
  const table = 'const FILES: &[BundledFile] = &[\n' + bundled.map(file =>
    `    BundledFile { plugin: ${JSON.stringify(file.plugin)}, path: ${JSON.stringify(file.name)}, size: ${file.bytes}, sha256: ${JSON.stringify(file.sha256)}, compressed: include_bytes!(${JSON.stringify(file.compressed)}) },`
  ).join('\n') + '\n];\n'
  const tablePath = join(embedded, 'bundle.rs')
  let previous
  try { previous = await readFile(tablePath, 'utf8') } catch {}
  if (previous !== table) await writeFile(tablePath, table)
  await writeFile(join(artifacts, 'build.json'), JSON.stringify({ platform, packages, files: bundled, builtAt: new Date().toISOString() }, null, 2) + '\n')
} finally { await log.close() }
console.log(`翻译插件：${packages.map(p => p.archive).join('、')}`)
