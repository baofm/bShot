import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, rename, open, rm } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const recipePath = join(root, 'scripts/ffmpeg/build-macos.sh')
const sourcePath = join(root, 'scripts/ffmpeg/sources.json')
const toolsPath = join(root, 'scripts/ffmpeg/macos-tools.json')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const text = async path => (await readFile(path, 'utf8')).replaceAll('\r\n', '\n')
async function run(command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, stdio: 'inherit', ...options })
  const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
  if (code !== 0) throw Error(`${command} 退出码 ${code}`)
}
async function download(directory, asset) {
  const path = join(directory, 'downloads', asset.name)
  try { if (digest(await readFile(path)) === asset.sha256) return } catch {}
  // Codeload ignores Range. Only split large archives from range-capable hosts.
  const chunk = 512 * 1024, ranged = asset.bytes > 8 * chunk
  const count = ranged ? Math.ceil(asset.bytes / chunk) : 1
  let next = 0
  console.log(`准备 FFmpeg 源码：${asset.name}`)
  const results = await Promise.allSettled(Array.from({ length: Math.min(8, count) }, async () => {
    while (next < count) {
      const index = next++, start = ranged ? index * chunk : 0, end = ranged ? Math.min(asset.bytes, start + chunk) - 1 : asset.bytes - 1
      const part = `${path}.${asset.sha256.slice(0, 12)}.${index}.part`
      try { if ((await readFile(part)).length === end - start + 1) continue } catch {}
      await run('/usr/bin/curl', ['--http1.1', '--fail', '--location', '--silent', '--show-error', '--retry', '2', '--retry-all-errors', '--connect-timeout', '15', '--max-time', '90', ...(ranged ? ['--range', `${start}-${end}`] : []), '--output', part, asset.url])
      if ((await readFile(part)).length !== end - start + 1) throw Error(`${asset.name} 分段下载不完整`)
    }
  }))
  for (const result of results) if (result.status === 'rejected') throw result.reason
  const paths = Array.from({ length: count }, (_, index) => `${path}.${asset.sha256.slice(0, 12)}.${index}.part`)
  const bytes = Buffer.concat(await Promise.all(paths.map(path => readFile(path))))
  if (digest(bytes) !== asset.sha256) {
    await Promise.all(paths.map(path => rm(path, { force: true })))
    throw Error(`${asset.name} SHA-256 校验失败`)
  }
  await writeFile(`${path}.tmp`, bytes); await rename(`${path}.tmp`, path)
  await Promise.all(paths.map(part => rm(part, { force: true })))
}
async function buildUnlocked({ rebuild = false, target } = {}) {
  if (process.platform !== 'darwin' || !['x64', 'arm64'].includes(process.arch)) throw Error('需要 Intel 或 Apple Silicon Mac')
  const native = process.arch === 'x64' ? 'x86_64-apple-darwin' : 'aarch64-apple-darwin'
  if (target && target !== native) throw Error(`精简 FFmpeg 请在目标架构的 Mac 构建（本机：${native}，请求：${target}）`)
  const directory = join(root, 'artifacts/ffmpeg-minimal', `macos-${process.arch}`)
  const sources = JSON.parse(await text(sourcePath))
  const tools = JSON.parse(await text(toolsPath)).filter(asset => process.arch === 'x64' || !asset.name.startsWith('nasm-'))
  const assets = [...sources.assets.filter(asset => asset.directory.startsWith('src/')), ...tools]
  const recipe = digest([process.arch, await text(sourcePath), await text(toolsPath), await text(recipePath), await text(fileURLToPath(import.meta.url))].join('\n'))
  const executable = join(directory, 'src/ffmpeg/ffmpeg'), manifestPath = join(directory, 'build.json')
  try {
    const previous = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (!rebuild && previous.recipe === recipe && digest(await readFile(executable)) === previous.sha256
      && digest(await readFile(join(directory, 'THIRD_PARTY_LICENSES.txt'))) === previous.noticesSha256) return { ...previous, executable, directory }
  } catch {}
  await mkdir(join(directory, 'downloads'), { recursive: true })
  const downloads = await Promise.allSettled(assets.map(asset => download(directory, asset)))
  for (const result of downloads) if (result.status === 'rejected') throw result.reason
  // These are private builder directories; downloaded source archives remain cached.
  for (const name of ['src', 'prefix']) await rm(join(directory, name), { recursive: true, force: true })
  for (const asset of assets) {
    const destination = join(directory, asset.directory)
    await mkdir(destination, { recursive: true })
    await run('/usr/bin/tar', ['-xf', join(directory, 'downloads', asset.name), '-C', destination, '--strip-components', String(asset.strip)])
  }
  const log = await open(join(directory, 'build.log'), 'w')
  console.log(`编译 macOS 精简 FFmpeg，日志：${join(directory, 'build.log')}`)
  try { await run('/bin/bash', [recipePath, directory, String(Math.min(8, availableParallelism())), process.arch], { stdio: ['ignore', log.fd, log.fd] }) }
  finally { await log.close() }
  let notices = 'bShot minimal FFmpeg: bundled third-party notices\n'
  for (const [name, path] of [['x264 (GPL-2.0-or-later)', 'src/x264/COPYING'], ['libwebp (BSD-3-Clause)', 'src/libwebp/COPYING'], ['libwebp patent grant', 'src/libwebp/PATENTS'], ['libwebp authors', 'src/libwebp/AUTHORS']]) notices += `\n===== ${name} =====\n\n${await text(join(directory, path))}\n`
  await writeFile(join(directory, 'THIRD_PARTY_LICENSES.txt'), notices)
  const bytes = await readFile(executable)
  const manifest = { version: sources.version, platform: `macos-${process.arch}`, minimumSystemVersion: '14.0', recipe, executable, directory, bytes: bytes.length, sha256: digest(bytes), noticesSha256: digest(notices), sources: assets, builtAt: new Date().toISOString() }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  console.log(`精简 FFmpeg：${(bytes.length / 1024 / 1024).toFixed(2)} MiB`)
  return manifest
}
export async function buildMinimalMacosFfmpeg(options = {}) {
  if (process.platform !== 'darwin') throw Error('精简 macOS FFmpeg 需要在 Mac 上构建')
  const directory = join(root, 'artifacts/ffmpeg-minimal', `macos-${process.arch}`)
  await mkdir(directory, { recursive: true })
  const lockPath = join(directory, 'build.lock')
  let lock
  try { lock = await open(lockPath, 'wx') }
  catch (error) {
    if (error.code === 'EEXIST') throw Error(`FFmpeg 构建目录正在使用，请等待现有构建结束；若上次构建异常中断，请确认进程已退出后删除 ${lockPath}`)
    throw error
  }
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + '\n')
    return await buildUnlocked(options)
  } finally { await lock.close(); await rm(lockPath, { force: true }) }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildMinimalMacosFfmpeg({ rebuild: process.argv.includes('--rebuild'), target: process.env.CARGO_BUILD_TARGET })
