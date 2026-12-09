import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { writeUpdateMetadata } from './lib/updater-release.mjs'
import { parseReleaseOptions, assertRemoteTarget, assertBuildTarget } from './lib/release-target.mjs'

const root = resolve(import.meta.dirname, '..')
const options = parseReleaseOptions(process.argv.slice(2), { allowNotes: true })
assertRemoteTarget(root, options)
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const tag = `v${pkg.version}`
const notes = resolve(root, options.notes ?? `docs/releases/${pkg.version}.md`)
const notesText = await readFile(notes, 'utf8')
if (!notesText.trim()) throw Error('发行说明不能为空')
const directory = join(root, 'artifacts/release')
const manifest = JSON.parse(await readFile(join(directory, 'build.json'), 'utf8'))
const config = JSON.parse(await readFile(join(root, 'src-tauri/tauri.conf.json'), 'utf8'))
assertBuildTarget(manifest, config, options.repository)
if (manifest.version !== pkg.version || config.version !== pkg.version || manifest.target !== 'x86_64-pc-windows-msvc') throw Error('安装包版本或构建配置不匹配，请重新构建')
const installer = join(directory, `bShot_${pkg.version}_x64-setup.exe`)
const bytes = await readFile(installer)
const sha256 = createHash('sha256').update(bytes).digest('hex')
if (sha256 !== manifest.sha256 || bytes.length !== manifest.bytes) throw Error('安装包校验失败，请重新构建')
const checksums = join(directory, 'SHA256SUMS.txt')
function run(program, args, capture = false) {
  const result = spawnSync(program, args, { cwd: root, windowsHide: true, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(`${program} 执行失败：${result.stderr ?? result.status}`)
  return result.stdout?.trim()
}
if (run('git', ['status', '--porcelain'], true)) throw Error('请先提交并推送工作区改动')
const head = run('git', ['rev-parse', 'HEAD'], true)
if (run('git', ['rev-parse', `${tag}^{commit}`], true) !== head) throw Error('版本标签未指向当前提交')
let gh = process.env.GH_PATH || 'gh'
if (!process.env.GH_PATH && process.platform === 'win32') {
  const installed = join(process.env.ProgramFiles ?? 'C:/Program Files', 'GitHub CLI/gh.exe')
  try { await access(installed); gh = installed } catch {}
}
if (run(gh, ['api', `repos/${options.repository}/commits/${tag}`, '--hostname', 'github.com', '--jq', '.sha'], true) !== head) throw Error('远程版本标签与本地提交不一致，请先推送正确的标签')
const assets = await writeUpdateMetadata({ directory, repository: options.repository, version: pkg.version, pubkey: config.plugins.updater.pubkey, notes: notesText, pubDate: manifest.builtAt })
console.log(`发布到 ${options.repository}：${tag}`)
run(gh, ['release', 'create', tag, ...assets, checksums, '--repo', `https://github.com/${options.repository}`, '--verify-tag', '--title', `bShot ${pkg.version}`, '--notes-file', notes, '--latest'])
