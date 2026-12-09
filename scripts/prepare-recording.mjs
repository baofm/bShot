import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { buildMinimalFfmpeg } from './build-ffmpeg.mjs'
import { writeBrotliResource } from './lib/compressed-resource.mjs'

// macOS resources are prepared by prepareMacos, including architecture checks.
if (process.platform === 'darwin') process.exit(0)
const root = resolve(import.meta.dirname, '..')
const directory = join(root, 'src-tauri/resources/ffmpeg')
const built = await buildMinimalFfmpeg()
await mkdir(directory, { recursive: true })
await writeBrotliResource(join(directory, 'ffmpeg.exe.br'), await readFile(built.executable))
for (const [name, bytes] of [
  ['sha256.txt', Buffer.from(built.sha256)],
  ['LICENSE.txt', await readFile(join(root, 'artifacts/ffmpeg-minimal/src/ffmpeg/COPYING.GPLv3'))],
  ['THIRD_PARTY_LICENSES.txt', await readFile(join(root, 'artifacts/ffmpeg-minimal/THIRD_PARTY_LICENSES.txt'))],
]) {
  const path = join(directory, name)
  let previous
  try { previous = await readFile(path) } catch {}
  if (!previous?.equals(bytes)) await writeFile(path, bytes)
}
console.log(`精简录屏编码器已准备好：${built.version}`)
