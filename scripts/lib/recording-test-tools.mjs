import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'

// Validation needs decoders/ffprobe that the shipped encoder deliberately omits.
// Keep the reference tools in artifacts; desktop builds never call this helper.
export async function recordingTestTools() {
  if (process.platform === 'darwin') return (await import('./macos-recording-test-tools.mjs')).macosRecordingTestTools()
  const directory = resolve(import.meta.dirname, '../../artifacts/recording-tools')
  const bin = join(directory, 'ffmpeg-9.1-essentials_build/bin')
  const tools = { ffmpeg: join(bin, 'ffmpeg.exe'), ffprobe: join(bin, 'ffprobe.exe') }
  try { await access(tools.ffmpeg); await access(tools.ffprobe); return tools } catch {}
  await mkdir(directory, { recursive: true })
  const archive = join(directory, 'ffmpeg.zip')
  const expected = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'
  const digest = bytes => createHash('sha256').update(bytes).digest('hex')
  let bytes
  try { bytes = await readFile(archive) } catch {}
  if (!bytes || digest(bytes) !== expected) {
    const url = 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip'
    const size = 119467219, chunk = 2 * 1024 * 1024, count = Math.ceil(size / chunk), parts = new Array(count)
    let next = 0
    console.log('准备录屏验收参考工具（仅保存在 artifacts，不进入程序包）…')
    const results = await Promise.allSettled(Array.from({ length: 8 }, async () => {
      while (next < count) {
        const index = next++, start = index * chunk, end = Math.min(size, start + chunk) - 1
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal: AbortSignal.timeout(90000) })
            if (response.status !== 206) throw Error(`参考工具下载失败：HTTP ${response.status}`)
            parts[index] = Buffer.from(await response.arrayBuffer())
            if (parts[index].length !== end - start + 1) throw Error('参考工具下载不完整')
            break
          } catch (error) { if (attempt === 2) throw error }
        }
      }
    }))
    for (const result of results) if (result.status === 'rejected') throw result.reason
    bytes = Buffer.concat(parts)
    if (digest(bytes) !== expected) throw Error('参考工具 SHA-256 校验失败')
    await writeFile(archive, bytes)
  }
  const child = spawn('tar.exe', ['-xf', archive, '-C', directory], { windowsHide: true, stdio: 'inherit' })
  const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
  if (code !== 0) throw Error('参考工具解压失败')
  await access(tools.ffmpeg); await access(tools.ffprobe)
  return tools
}
