import { sha256File, writeReviewReport } from './lib/review-harness.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { recordingTestTools } from './lib/recording-test-tools.mjs'

// The full reference binary is used only to generate fixtures and inspect
// outputs. It is never embedded in the application.
const executable = resolve(process.argv[2] ?? (process.platform === 'darwin' ? `artifacts/ffmpeg-minimal/macos-${process.arch}/src/ffmpeg/ffmpeg` : 'artifacts/ffmpeg-minimal/src/ffmpeg/ffmpeg.exe'))
const { ffmpeg: reference, ffprobe: probe } = await recordingTestTools()
const directory = resolve(`artifacts/ffmpeg-minimal/verify-${Date.now()}`)
await mkdir(directory, { recursive: true })
const report = { executable, sha256: await sha256File(executable), checks: [] }
function run(program, args, input) {
  const result = spawnSync(program, ['-hide_banner', ...args], { input, windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024 })
  assert.equal(result.status, 0, `${program} ${args.join(' ')}\n${result.error ?? ''}\n${result.stderr}`)
  return result.stdout
}
try {
  if (process.platform === 'darwin') {
    const linked = spawnSync('/usr/bin/otool', ['-L', executable], { encoding: 'utf8' })
    assert.equal(linked.status, 0, linked.stderr)
    const libraries = linked.stdout.split('\n').slice(1).map(line => line.trim().split(' (')[0]).filter(Boolean)
    assert.ok(libraries.length > 0 && libraries.every(path => path.startsWith('/usr/lib/') || path.startsWith('/System/Library/')), linked.stdout)
    const signed = spawnSync('/usr/bin/codesign', ['--verify', '--strict', executable], { encoding: 'utf8' })
    assert.equal(signed.status, 0, signed.stderr)
    report.systemLibraries = libraries
    report.checks.push('macOS signature and system-library-only linkage')
  }
  const encoders = run(executable, ['-encoders']).toString().split('\n').flatMap(line => {
    const match = line.match(/^\s*[VAS][.A-Z]{5}\s+(\w+)\s/)
    return match ? [match[1]] : []
  }).sort()
  assert.deepEqual(encoders, ['aac', 'gif', 'libwebp_anim', 'libx264'])
  const protocols = run(executable, ['-protocols']).toString().trim().split(/\r?\n/).map(line => line.trim())
  assert.deepEqual(protocols.slice(protocols.indexOf('Input:') + 1), ['file', 'pipe', 'Output:', 'file', 'pipe'])
  const width = 65, height = 49, fps = 8, frames = 8
  const raw = Buffer.alloc(width * height * 4 * frames)
  for (let frame = 0; frame < frames; frame++) for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = (frame * width * height + pixel) * 4
    raw[offset] = (pixel % width * 3 + frame * 29) % 256
    raw[offset + 1] = (Math.floor(pixel / width) * 5 + frame * 11) % 256
    raw[offset + 2] = frame * 30; raw[offset + 3] = 255
  }
  const rawInput = ['-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${width}x${height}`, '-framerate', String(fps), '-i', 'pipe:0']
  const jpeg = run(reference, ['-v', 'error', ...rawInput, '-c:v', 'mjpeg', '-q:v', '2', '-f', 'image2pipe', 'pipe:1'], raw)
  const audioPath = join(directory, 'tone.f32')
  const audio = Buffer.alloc(48000 * 2 * 4)
  for (let sample = 0; sample < 48000; sample++) for (let channel = 0; channel < 2; channel++) audio.writeFloatLE(.1 * Math.sin(2 * Math.PI * 1000 * sample / 48000), (sample * 2 + channel) * 4)
  await writeFile(audioPath, audio)
  for (const input of ['raw', 'jpeg']) {
    const inputArgs = input === 'raw' ? rawInput : ['-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', 'pipe:0']
    for (const format of ['mp4', 'gif', 'webp']) {
      const output = join(directory, `${input}.${format}`)
      const args = ['-v', 'error', '-y', ...inputArgs]
      if (format === 'mp4') args.push('-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', audioPath, '-map', '0:v:0', '-map', '1:a:0', '-af', 'atrim=start=0:end=1,asetpts=PTS-STARTPTS,atempo=1,apad,atrim=duration=1', '-c:a', 'aac', '-b:a', '192k', '-vf', 'scale=out_range=tv,pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-movflags', '+faststart')
      if (format === 'gif') args.push('-an', '-filter_complex', 'split[a][b];[a]palettegen=max_colors=211:stats_mode=single[p];[b][p]paletteuse=new=1:dither=sierra2_4a', '-loop', '0')
      if (format === 'webp') args.push('-an', '-c:v', 'libwebp_anim', '-quality', '80', '-loop', '0')
      run(executable, [...args, output], input === 'raw' ? raw : jpeg)
      if (format === 'webp') {
        const bytes = await readFile(output)
        assert.equal(bytes.toString('ascii', 0, 4), 'RIFF')
        assert.equal(bytes.toString('ascii', 8, 12), 'WEBP')
        let offset = 12, frameCount = 0
        while (offset + 8 <= bytes.length) {
          const size = bytes.readUInt32LE(offset + 4)
          if (bytes.toString('ascii', offset, offset + 4) === 'ANMF') frameCount++
          offset += 8 + size + (size & 1)
        }
        assert.equal(frameCount, frames)
      } else {
        if (probe) {
          const info = JSON.parse(run(probe, ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', output]))
          const video = info.streams.find(stream => stream.codec_type === 'video')
          assert.equal(Number(video.nb_read_frames), frames)
          assert.equal(video.width, format === 'mp4' ? 66 : width)
          assert.equal(video.height, format === 'mp4' ? 50 : height)
          if (format === 'mp4') {
            const sound = info.streams.find(stream => stream.codec_type === 'audio')
            assert.equal(sound.codec_name, 'aac'); assert.equal(sound.sample_rate, '48000'); assert.equal(sound.channels, 2)
            assert.ok(Math.abs(Number(video.duration) - Number(sound.duration)) < .06)
          }
        } else {
          const outputWidth = format === 'mp4' ? 66 : width, outputHeight = format === 'mp4' ? 50 : height
          const pixels = run(reference, ['-v', 'error', '-i', output, '-map', '0:v:0', '-vsync', '0', '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'])
          assert.equal(pixels.length, frames * outputWidth * outputHeight * 4)
          // Decode a pixel from the first frame, allowing lossy/color conversion error.
          assert.ok(Math.abs(pixels[0] - raw[0]) < 35 && Math.abs(pixels[1] - raw[1]) < 35)
          if (format === 'mp4') {
            const decoded = run(reference, ['-v', 'error', '-i', output, '-map', '0:a:0', '-ar', '48000', '-ac', '2', '-f', 'f32le', 'pipe:1'])
            assert.ok(Math.abs(decoded.length / (48000 * 2 * 4) - 1) < .06)
            let peak = 0
            for (let i = 0; i < decoded.length; i += 4) peak = Math.max(peak, Math.abs(decoded.readFloatLE(i)))
            assert.ok(peak > .05 && peak < .2)
          }
        }
        run(reference, ['-v', 'error', '-i', output, '-f', 'null', '-'])
      }
      report.checks.push(`${input} → ${format}`)
      console.log(`PASS ${input} → ${format}`)
    }
  }
  for (const speed of [0.5, 2]) {
    const output = join(directory, `speed-${speed}.mp4`)
    const duration = frames / fps
    run(executable, ['-v', 'error', '-y', ...rawInput, '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', audioPath,
      '-map', '0:v:0', '-map', '1:a:0', '-af', `atrim=start=0.1:end=0.8,asetpts=PTS-STARTPTS,atempo=${speed},apad,atrim=duration=${duration}`,
      '-c:a', 'aac', '-vf', 'scale=out_range=tv,pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output], raw)
    const decoded = run(reference, ['-v', 'error', '-i', output, '-map', '0:a:0', '-ar', '48000', '-ac', '2', '-f', 'f32le', 'pipe:1'])
    assert.ok(Math.abs(decoded.length / (48000 * 2 * 4) - duration) < .06)
    run(reference, ['-v', 'error', '-i', output, '-f', 'null', '-'])
    report.checks.push(`audio trim + speed ${speed} + padding`)
  }
  report.passed = true
} catch (error) { report.passed = false; report.error = error.stack; throw error }
finally { await writeReviewReport(directory, report); console.log(`Report: ${directory}`) }
