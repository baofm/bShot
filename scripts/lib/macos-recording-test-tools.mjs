import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { downloadReleaseAsset } from '../prepare-macos.mjs'
import { resolve, join } from 'node:path'

// Independent full decoder, only for acceptance; never bundled with the app.
export async function macosRecordingTestTools() {
  const directory = resolve(import.meta.dirname, '../../artifacts/recording-tools')
  const architecture = process.arch
  const hash = architecture === 'x64' ? 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894' : architecture === 'arm64' ? 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584' : undefined
  if (!hash) throw Error(`不支持的参考工具架构：${architecture}`)
  const digest = bytes => createHash('sha256').update(bytes).digest('hex')
  await mkdir(directory, { recursive: true })
  const ffmpeg = join(directory, `ffmpeg-reference-${architecture}`)
  try { if (digest(await readFile(ffmpeg)) === hash) { await chmod(ffmpeg, 0o700); return { ffmpeg } } } catch {}
  let bytes
  try { bytes = gunzipSync(await readFile(resolve(`artifacts/macos-tools/ffmpeg-${architecture}.gz`))) } catch {}
  if (!bytes || digest(bytes) !== hash) {
    const archive = join(directory, `ffmpeg-reference-${architecture}.gz`)
    const source = architecture === 'x64'
      ? { id: 316528367, size: 25296431, sha256: '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106' }
      : { id: 316528311, size: 19246198, sha256: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa' }
    bytes = gunzipSync(await downloadReleaseAsset('eugeneware/ffmpeg-static', source.id,
      `b6.1.1/ffmpeg-darwin-${architecture}.gz`, archive, source.sha256, source.size))
  }
  if (digest(bytes) !== hash) throw Error('参考解码器校验失败')
  await writeFile(ffmpeg, bytes); await chmod(ffmpeg, 0o700)
  return { ffmpeg }
}
