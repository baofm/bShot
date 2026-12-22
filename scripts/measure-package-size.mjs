import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { brotliDecompressSync } from 'node:zlib'

// Measure bytes present in the Windows executable, never Cargo cache sizes.
const { values } = parseArgs({ options: {
  executable: { type: 'string', default: 'debug-review/debug-test.exe' },
  output: { type: 'string', default: 'artifacts/package-size/current.json' },
} })
const root = resolve(import.meta.dirname, '..')
const executable = resolve(root, values.executable)
const exe = await readFile(executable)
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const local = path => relative(root, path).replaceAll('\\', '/')
assert.ok(exe.length >= 64 && exe.toString('ascii', 0, 2) === 'MZ', 'Expected a Windows PE executable')
const pe = exe.readUInt32LE(0x3c)
assert.ok(pe + 24 <= exe.length, 'Invalid PE header offset')
assert.equal(exe.toString('binary', pe, pe + 4), 'PE\0\0')
assert.equal(exe.readUInt16LE(pe + 4), 0x8664, 'This measurement currently supports Windows x64')
const sectionCount = exe.readUInt16LE(pe + 6)
const table = pe + 24 + exe.readUInt16LE(pe + 20)
assert.ok(table + sectionCount * 40 <= exe.length, 'Invalid PE section table')
const sections = Array.from({ length: sectionCount }, (_, index) => {
  const p = table + index * 40
  const section = {
    name: exe.toString('ascii', p, p + 8).replace(/\0.*/, ''),
    virtualBytes: exe.readUInt32LE(p + 8), rva: exe.readUInt32LE(p + 12),
    bytes: exe.readUInt32LE(p + 16), offset: exe.readUInt32LE(p + 20),
  }
  assert.ok(section.offset + section.bytes <= exe.length, 'Section outside file')
  return section
})
const records = []
async function check(path, category) {
  const bytes = await readFile(path)
  if (!bytes.length) return
  const offsets = []
  for (let offset = exe.indexOf(bytes); offset !== -1; offset = exe.indexOf(bytes, offset + 1)) offsets.push(offset)
  const compressed = category !== 'obsolete-gzip'
  // Unmatched old frontend caches need not be decompressed.
  const raw = compressed && (category !== 'frontend' || offsets.length) ? brotliDecompressSync(bytes) : undefined
  records.push({ path: local(path), category, bytes: bytes.length, sha256: sha256(bytes),
    rawBytes: raw?.length, rawSha256: raw && sha256(raw), offsets })
}
for (const [directory, category] of [
  ['src-tauri/resources/ocr/windows-x86_64', 'ocr'],
  ['src-tauri/resources/translation/windows-x86_64', 'translation'],
  ['src-tauri/resources/ffmpeg', 'ffmpeg'],
]) {
  for (const name of (await readdir(join(root, directory))).sort()) {
    if (category === 'ffmpeg' && !name.startsWith('ffmpeg.exe.')) continue
    if (name.endsWith('.br') || name.endsWith('.gz')) {
      await check(join(root, directory, name), name.endsWith('.gz') ? 'obsolete-gzip' : category)
    }
  }
}
const targetRoot = process.env.CARGO_TARGET_DIR ? resolve(root, process.env.CARGO_TARGET_DIR) : join(root, 'target')
async function cachedFiles(directory) {
  try { return (await readdir(directory)).sort() }
  catch (error) { if (error.code === 'ENOENT') return []; throw error }
}
for (const profile of ['release', 'x86_64-pc-windows-msvc/release']) {
  const buildRoot = join(targetRoot, profile, 'build')
  for (const name of await cachedFiles(buildRoot)) {
    if (!name.startsWith('bshot-')) continue
    const directory = join(buildRoot, name, 'out/tauri-codegen-assets')
    for (const file of await cachedFiles(directory)) await check(join(directory, file), 'frontend')
  }
}
// Identical assets may occur in multiple build caches. Count each file interval once.
const intervals = new Map()
for (const record of records) for (const offset of record.offsets) {
  const key = `${offset}:${record.bytes}`
  const previous = intervals.get(key)
  if (previous) { assert.equal(previous.category, record.category, 'Conflicting payload category'); continue }
  const section = sections.find(s => offset >= s.offset && offset + record.bytes <= s.offset + s.bytes)
  assert.ok(section, 'Payload outside PE section')
  intervals.set(key, { ...record, offsets: undefined, offset, section: section.name })
}
const payloads = [...intervals.values()].sort((a, b) => a.offset - b.offset)
for (let i = 1; i < payloads.length; i++) assert.ok(payloads[i].offset >= payloads[i - 1].offset + payloads[i - 1].bytes, 'Overlapping payloads')
const categoryBytes = { ocr: 0, translation: 0, ffmpeg: 0, frontend: 0, 'obsolete-gzip': 0 }
for (const payload of payloads) categoryBytes[payload.category] += payload.bytes
const embeddedBytes = Object.values(categoryBytes).reduce((a, b) => a + b, 0)
categoryBytes.nativeAndMetadata = exe.length - embeddedBytes
assert.ok(categoryBytes.ocr && categoryBytes.translation && categoryBytes.ffmpeg && categoryBytes.frontend, 'Missing resource matches: use the matching Release resource/build caches')
const sectionBreakdown = sections.map(section => {
  const embeddedBytes = payloads.filter(p => p.section === section.name).reduce((n, p) => n + p.bytes, 0)
  return { ...section, embeddedBytes, nativeBytes: section.bytes - embeddedBytes }
})
const outsideSectionsBytes = exe.length - sections.reduce((n, s) => n + s.bytes, 0)
assert.equal(sectionBreakdown.reduce((n, s) => n + s.nativeBytes, outsideSectionsBytes), categoryBytes.nativeAndMetadata)
const result = {
  executable: local(executable), bytes: exe.length, sha256: sha256(exe), categoryBytes,
  sections: sectionBreakdown, outsideSectionsBytes, payloads,
  unmatchedResources: records.filter(r => !r.offsets.length && r.category !== 'frontend'),
  matchedFrontendCacheFiles: records.filter(r => r.category === 'frontend' && r.offsets.length).length,
  uniqueFrontendPayloads: payloads.filter(p => p.category === 'frontend').length,
  scope: 'Windows x64 PE file bytes. Excludes PDB, build caches, external licenses, installer overhead and extracted runtime files. Requires matching resource/build caches.',
}
await mkdir(dirname(resolve(root, values.output)), { recursive: true })
await writeFile(resolve(root, values.output), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify({ executable: result.executable, bytes: result.bytes, sha256: result.sha256, categoryBytes, output: local(resolve(root, values.output)) }, null, 2))
