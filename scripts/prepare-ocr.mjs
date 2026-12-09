import { spawn } from 'node:child_process'
import { mkdir, readFile, rename, copyFile, access } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const hash = '24166165d7451423aef3ebe6694651bad117bcdfc32261652b8f8275961ab91a'
const cache = join(root, 'artifacts/ocr-tools')
const url = 'https://github.com/zibo-chen/MNN-Prebuilds/releases/download/dev/mnn-dev-windows-x86_64.zip'
const run = async (code, env) => {
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', "$ErrorActionPreference='Stop'; " + code], { windowsHide: true, env: { ...process.env, ...env }, stdio: 'inherit' })
  const exit = await new Promise((ok, fail) => { child.once('error', fail); child.once('exit', ok) })
  if (exit !== 0) throw Error('准备 Windows OCR 依赖失败')
}
export async function prepareWindowsOcr(target) {
  if (target && target !== 'x86_64-pc-windows-msvc') throw Error('Windows OCR 预编译依赖目前仅支持 x86_64-pc-windows-msvc')
  await mkdir(cache, { recursive: true })
  const archive = join(cache, `mnn-${hash}.zip`)
  let bytes
  try { bytes = await readFile(archive) } catch {}
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== hash) {
    console.log('准备独立 OCR 插件的 MNN 依赖…')
    await run('Invoke-WebRequest -UseBasicParsing -TimeoutSec 60 -Uri $env:BSHOT_OCR_URL -OutFile $env:BSHOT_OCR_ARCHIVE', { BSHOT_OCR_URL: url, BSHOT_OCR_ARCHIVE: `${archive}.tmp` })
    bytes = await readFile(`${archive}.tmp`)
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw Error('MNN 制品摘要不匹配，拒绝构建')
    await rename(`${archive}.tmp`, archive)
  }
  const extracted = join(cache, hash), library = join(extracted, 'mnn-dev-windows-x86_64')
  try { await access(join(library, 'lib/MNN_static.lib')); await access(join(library, 'include/MNN/Interpreter.hpp')) }
  catch { await run('Expand-Archive -LiteralPath $env:BSHOT_OCR_ARCHIVE -DestinationPath $env:BSHOT_OCR_DIRECTORY -Force', { BSHOT_OCR_ARCHIVE: archive, BSHOT_OCR_DIRECTORY: extracted }) }
  await copyFile(join(library, 'lib/MNN_static.lib'), join(library, 'lib/MNN.lib'))
  return { MNN_LIB_DIR: join(library, 'lib'), MNN_INCLUDE_DIR: join(library, 'include') }
}
