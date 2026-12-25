import { mkdir, readFile, writeFile, rename, access, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeBrotliResource } from './lib/compressed-resource.mjs'
import { buildMinimalMacosFfmpeg } from './build-ffmpeg-macos.mjs'

const root = resolve(import.meta.dirname, '..')
const cache = join(root, 'artifacts/macos-tools')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
async function fetchPart(url, path, range) {
  const child = spawn('/usr/bin/curl', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--retry-all-errors', '--connect-timeout', '15', '--max-time', '90', ...range, '--output', path, url], { stdio: ['ignore', 'ignore', 'inherit'] })
  const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
  if (code !== 0) throw Error(`下载失败：${url}（curl ${code}）`)
}
export async function download(url, target, hash, size, fetch = fetchPart) {
  try { const bytes = await readFile(target); if (sha256(bytes) === hash) return bytes } catch {}
  console.log(`准备 ${new URL(url).pathname.split('/').at(-1)}…`)
  const chunk = 1024 * 1024, count = size ? Math.ceil(size / chunk) : 1
  const parts = new Array(count)
  let next = 0
  const results = await Promise.allSettled(Array.from({ length: Math.min(8, count) }, async () => {
    while (next < count) {
      const index = next++, path = `${target}.${process.pid}.part-${index}`
      const range = size ? ['--range', `${index * chunk}-${Math.min(size, (index + 1) * chunk) - 1}`] : []
      try {
        await fetch(url, path, range)
        const bytes = await readFile(path)
        if (size && bytes.length !== Math.min(chunk, size - index * chunk)) throw Error('下载分段不完整')
        parts[index] = bytes
      } finally { await rm(path, { force: true }) }
    }
  }))
  for (const result of results) if (result.status === 'rejected') throw result.reason
  const bytes = Buffer.concat(parts)
  if (sha256(bytes) !== hash) throw Error(`制品校验失败：${url}`)
  const temporary = `${target}.${process.pid}.tmp`
  try { await writeFile(temporary, bytes); await rename(temporary, target) }
  finally { await rm(temporary, { force: true }) }
  return bytes
}

// Pin an immutable asset ID. Keep the release URL for machines where
// unauthenticated GitHub API requests are rate limited.
export function downloadReleaseAsset(repository, asset, release, target, hash, size, fetch = fetchPart) {
  const api = `https://api.github.com/repos/${repository}/releases/assets/${asset}`
  const url = `https://github.com/${repository}/releases/download/${release}`
  return download(url, target, hash, size, async (_, path, range) => {
    try { await fetch(api, path, ['--header', 'Accept: application/octet-stream', ...range]) }
    catch { await fetch(url, path, range) }
  })
}

export async function prepareMacosOcr(target = process.env.CARGO_BUILD_TARGET) {
  if (target && !target.endsWith('apple-darwin')) throw Error(`macOS 构建目标无效：${target}`)
  await mkdir(cache, { recursive: true })
  const mnnHash = '61e0f340b062cae44d0995610c90ad46b9609839f02854b61f4164ea91698bbd'
  const mnn = join(cache, `mnn-${mnnHash.slice(0, 12)}`)
  const archive = join(cache, `mnn-${mnnHash}.tar.gz`)
  await downloadReleaseAsset('zibo-chen/MNN-Prebuilds', 518134652, 'dev/mnn-dev-macos-universal.tar.gz', archive, mnnHash, 7462929)
  try { await access(join(mnn, 'mnn-dev-macos-universal/lib/libMNN.a')) }
  catch {
    await mkdir(mnn, { recursive: true })
    const child = spawn('/usr/bin/tar', ['xzf', archive, '-C', mnn], { stdio: 'inherit' })
    const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
    if (code !== 0) throw Error('MNN 解压失败')
  }
  return { MACOSX_DEPLOYMENT_TARGET: '14.0', MNN_LIB_DIR: join(mnn, 'mnn-dev-macos-universal/lib'), MNN_INCLUDE_DIR: join(mnn, 'mnn-dev-macos-universal/include') }
}

export async function prepareMacos(target = process.env.CARGO_BUILD_TARGET ?? process.env.TAURI_ENV_TARGET_TRIPLE) {
  if (target && !target.endsWith('apple-darwin')) throw Error(`macOS 构建目标无效：${target}`)
  const architecture = target?.startsWith('aarch64') ? 'arm64' : target?.startsWith('x86_64') ? 'x64' : process.arch
  await mkdir(cache, { recursive: true })
  const built = await buildMinimalMacosFfmpeg({ target })
  const resources = join(root, 'src-tauri/resources/ffmpeg')
  await mkdir(resources, { recursive: true })
  await writeBrotliResource(join(resources, `ffmpeg-macos-${architecture}.br`), await readFile(built.executable))
  for (const [name, bytes] of [
    [`macos-${architecture}-sha256.txt`, Buffer.from(built.sha256 + '\n')],
    [`macos-${architecture}-LICENSE.txt`, await readFile(join(built.directory, 'src/ffmpeg/COPYING.GPLv3'))],
    [`macos-${architecture}-THIRD-PARTY-LICENSES.txt`, await readFile(join(built.directory, 'THIRD_PARTY_LICENSES.txt'))],
  ]) {
    const path = join(resources, name)
    let previous
    try { previous = await readFile(path) } catch {}
    if (!previous?.equals(bytes)) await writeFile(path, bytes)
  }
  return { MACOSX_DEPLOYMENT_TARGET: '14.0' }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = await prepareMacos(process.argv[2])
  await writeFile(join(cache, 'build-env.json'), JSON.stringify(env, null, 2) + '\n')
  console.log('macOS 原生资源已校验，环境配置：artifacts/macos-tools/build-env.json')
}
