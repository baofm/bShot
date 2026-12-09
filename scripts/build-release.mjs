import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, open, readFile, writeFile, copyFile, access } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { homedir } from 'node:os'
import { writeUpdateMetadata } from './lib/updater-release.mjs'
import { parseReleaseOptions, assertRemoteTarget, assertReleaseConfig } from './lib/release-target.mjs'

const options = parseReleaseOptions(process.argv.slice(2))
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('正式安装包构建目前支持 Windows x64')
const root = resolve(import.meta.dirname, '..')
assertRemoteTarget(root, options)
const config = JSON.parse(await readFile(join(root, 'src-tauri/tauri.conf.json'), 'utf8'))
assertReleaseConfig(config, options.repository)
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const cargo = await readFile(join(root, 'src-tauri/Cargo.toml'), 'utf8')
if (config.version !== pkg.version || !cargo.includes(`version = "${pkg.version}"`)) throw Error('应用版本号不一致')
const directory = join(root, 'artifacts/release')
await mkdir(directory, { recursive: true })
const overlay = join(directory, 'tauri.conf.json')
await writeFile(overlay, JSON.stringify({ bundle: { active: true, createUpdaterArtifacts: true } }, null, 2) + '\n')
const env = { ...process.env, CARGO_BUILD_TARGET: 'x86_64-pc-windows-msvc' }
if (!env.TAURI_SIGNING_PRIVATE_KEY) {
  const key = join(homedir(), '.bshot/updater.key')
  await access(key).catch(() => { throw Error('缺少更新签名私钥，请设置 TAURI_SIGNING_PRIVATE_KEY 或恢复 ~/.bshot/updater.key') })
  env.TAURI_SIGNING_PRIVATE_KEY = key
}
env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= ''
const notes = await readFile(join(root, `docs/releases/${config.version}.md`), 'utf8')
if (env.CARGO_TARGET_DIR) env.CARGO_TARGET_DIR = resolve(root, env.CARGO_TARGET_DIR)
const log = await open(join(directory, 'build.log'), 'w')
async function run(args) {
  const child = spawn(process.execPath, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', log.fd, log.fd] })
  const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
  if (code !== 0) throw Error(`正式版构建失败（${code}），请查看 artifacts/release/build.log`)
}
console.log(`构建 bShot ${config.version} Windows x64 安装包，发布仓库：${options.repository}，日志：artifacts/release/build.log`)
try {
  await run([join(root, 'scripts/prepare-recording.mjs')])
  await run([join(root, 'node_modules/@tauri-apps/cli/tauri.js'), 'build', '--target', env.CARGO_BUILD_TARGET, '--bundles', 'nsis', '--config', overlay, '--', '--locked'])
} finally { await log.close() }
const target = env.CARGO_TARGET_DIR ?? join(root, 'target')
const name = `bShot_${config.version}_x64-setup.exe`
const installer = join(directory, name)
await copyFile(join(target, env.CARGO_BUILD_TARGET, 'release/bundle/nsis', name), installer)
await copyFile(join(target, env.CARGO_BUILD_TARGET, 'release/bundle/nsis', `${name}.sig`), `${installer}.sig`)
const bytes = await readFile(installer)
const sha256 = createHash('sha256').update(bytes).digest('hex')
await writeUpdateMetadata({ directory, repository: options.repository, version: config.version, pubkey: config.plugins.updater.pubkey, notes, pubDate: new Date().toISOString() })
await writeFile(join(directory, 'build.json'), JSON.stringify({ repository: options.repository, updaterEndpoint: config.plugins.updater.endpoints[0], updaterPubkey: config.plugins.updater.pubkey, version: config.version, identifier: config.identifier, target: env.CARGO_BUILD_TARGET, installer, bytes: bytes.length, sha256, builtAt: new Date().toISOString() }, null, 2) + '\n')
console.log(`安装包：${installer}（${(bytes.length / 1024 / 1024).toFixed(2)} MiB）`)
