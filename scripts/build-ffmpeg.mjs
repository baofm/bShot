import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, readFile, writeFile, rename, open, rm } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { resolve, join, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const directory = join(root, 'artifacts/ffmpeg-minimal')
const recipePath = join(root, 'scripts/ffmpeg/build-windows.sh')
const sourcePath = join(root, 'scripts/ffmpeg/sources.json')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const exists = async path => access(path).then(() => true, () => false)
const text = async path => (await readFile(path, 'utf8')).replaceAll('\r\n', '\n')

async function run(command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, windowsHide: true, stdio: 'inherit', ...options })
  const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
  if (code !== 0) throw Error(`${command} 退出码 ${code}，请查看 artifacts/ffmpeg-minimal/build.log`)
}

async function download(asset) {
  const path = join(directory, 'downloads', asset.name)
  try { if (sha256(await readFile(path)) === asset.sha256) return path } catch {}
  console.log(`准备 FFmpeg 构建依赖：${asset.name}`)
  let url = asset.url
  if (asset.api) {
    const response = await fetch(asset.api, { headers: { Accept: 'application/octet-stream' }, redirect: 'manual', signal: AbortSignal.timeout(30000) })
    url = response.headers.get('location')
    if (!url) throw Error(`无法获取下载地址：${asset.name}`)
  }
  const chunk = 1024 * 1024, ranged = asset.bytes > 8 * chunk
  const count = ranged ? Math.ceil(asset.bytes / chunk) : 1, parts = new Array(count)
  let next = 0
  const results = await Promise.allSettled(Array.from({ length: Math.min(8, count) }, async () => {
    while (next < count) {
      const index = next++, start = index * chunk, end = Math.min(asset.bytes, start + chunk) - 1
      const part = `${path}.${asset.sha256.slice(0, 12)}.${index}.part`
      const size = ranged ? end - start + 1 : asset.bytes
      try { const cached = await readFile(part); if (cached.length === size) { parts[index] = cached; continue } } catch {}
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const response = await fetch(url, { headers: ranged ? { Range: `bytes=${start}-${end}` } : {}, signal: AbortSignal.timeout(90000) })
          if (response.status !== (ranged ? 206 : 200)) throw Error(`HTTP ${response.status}`)
          const bytes = Buffer.from(await response.arrayBuffer())
          if (bytes.length !== size) throw Error('下载不完整')
          await writeFile(part, bytes); parts[index] = bytes
          break
        } catch (error) { if (attempt === 2) throw new Error(`${asset.name} 下载失败`, { cause: error }) }
      }
    }
  }))
  for (const result of results) if (result.status === 'rejected') throw result.reason
  const bytes = Buffer.concat(parts)
  if (sha256(bytes) !== asset.sha256) {
    for (let index = 0; index < count; index++) await rm(`${path}.${asset.sha256.slice(0, 12)}.${index}.part`, { force: true })
    throw Error(`${asset.name} SHA-256 校验失败，请重试`)
  }
  await writeFile(`${path}.tmp`, bytes); await rename(`${path}.tmp`, path)
  return path
}

export async function buildMinimalFfmpeg({ rebuild = false } = {}) {
  if (process.platform === 'darwin') return (await import('./build-ffmpeg-macos.mjs')).buildMinimalMacosFfmpeg({ rebuild, target: process.env.CARGO_BUILD_TARGET ?? process.env.TAURI_ENV_TARGET_TRIPLE })
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('精简 FFmpeg 构建目前支持 Windows x64')
  const sources = JSON.parse(await text(sourcePath))
  const recipe = sha256([await text(sourcePath), await text(recipePath), await text(fileURLToPath(import.meta.url))].join('\n'))
  const executable = join(directory, 'src/ffmpeg/ffmpeg.exe')
  const manifestPath = join(directory, 'build.json')
  let previous
  try { previous = JSON.parse(await readFile(manifestPath, 'utf8')) } catch {}
  if (!rebuild && previous?.recipe === recipe && await exists(join(directory, 'THIRD_PARTY_LICENSES.txt'))) {
    try { if (sha256(await readFile(executable)) === previous.sha256) return { ...previous, executable } } catch {}
  }
  await mkdir(join(directory, 'downloads'), { recursive: true })
  const downloads = await Promise.allSettled(sources.assets.map(download))
  for (const result of downloads) if (result.status === 'rejected') throw result.reason
  // Clean only this builder's working directories; keep downloaded archives.
  for (const name of ['src', 'build', 'prefix']) {
    const path = resolve(directory, name)
    if (!path.startsWith(resolve(directory) + '\\')) throw Error('FFmpeg 构建清理路径无效')
    await rm(path, { recursive: true, force: true })
  }
  for (const asset of sources.assets) {
    const destination = join(directory, asset.directory)
    const marker = join(directory, 'downloads', `${asset.name}.extracted`)
    if (asset.directory === 'tools' && await exists(join(destination, asset.probe))) {
      try { if (await readFile(marker, 'utf8') === asset.sha256) continue } catch {}
    }
    await mkdir(destination, { recursive: true })
    await run('tar.exe', ['-xf', join(directory, 'downloads', asset.name), '-C', destination, ...(asset.strip ? ['--strip-components', String(asset.strip)] : [])])
    await writeFile(marker, asset.sha256)
  }
  const bin = join(directory, 'tools/w64devkit/bin')
  const env = { ...process.env, PATH: [bin, join(directory, 'tools/nasm-3.01'), process.env.PATH].join(delimiter) }
  const log = await open(join(directory, 'build.log'), 'w')
  console.log('编译精简 FFmpeg（首次构建需要数分钟）…')
  try {
    await run(join(bin, 'bash.exe'), ['--noprofile', '--norc', recipePath.replaceAll('\\', '/'), directory.replaceAll('\\', '/'), String(Math.min(8, availableParallelism()))], { env, stdio: ['ignore', log.fd, log.fd] })
  } finally { await log.close() }
  const binary = await readFile(executable)
  const licenses = [
    ['x264 (GPL-2.0-or-later)', 'src/x264/COPYING'],
    ['libwebp (BSD-3-Clause)', 'src/libwebp/COPYING'],
    ['libwebp patent grant', 'src/libwebp/PATENTS'],
    ['libwebp authors', 'src/libwebp/AUTHORS'],
    ['MinGW-w64 runtime', 'tools/w64devkit/COPYING.MinGW-w64-runtime.txt'],
  ]
  let notices = 'bShot minimal FFmpeg: bundled third-party notices\n'
  for (const [name, path] of licenses) notices += `\n===== ${name} =====\n\n${await text(join(directory, path))}\n`
  await writeFile(join(directory, 'THIRD_PARTY_LICENSES.txt'), notices)
  const manifest = { version: sources.version, recipe, executable, bytes: binary.length, sha256: sha256(binary), sources, builtAt: new Date().toISOString() }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  console.log(`精简 FFmpeg：${(binary.length / 1024 / 1024).toFixed(2)} MiB`)
  return manifest
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildMinimalFfmpeg({ rebuild: process.argv.includes('--rebuild') })
}
