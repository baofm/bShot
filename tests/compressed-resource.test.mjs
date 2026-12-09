import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, stat, utimes, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { writeBrotliResource } from '../scripts/lib/compressed-resource.mjs'

test('embedded resources round-trip, reuse valid caches and repair stale or corrupt caches', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bshot-compression-'))
  try {
    const path = join(directory, 'resource.br')
    const original = Buffer.from('bShot 内置资源\0'.repeat(1024))
    await writeBrotliResource(path, original)
    assert.deepEqual(brotliDecompressSync(await readFile(path)), original)
    const old = new Date('2020-01-01T00:00:00Z')
    await utimes(path, old, old)
    await writeBrotliResource(path, original)
    assert.equal((await stat(path)).mtimeMs, old.getTime())

    const updated = Buffer.concat([original, Buffer.from('updated')])
    await writeBrotliResource(path, updated)
    assert.deepEqual(brotliDecompressSync(await readFile(path)), updated)
    await writeFile(path, Buffer.from('corrupt'))
    await writeBrotliResource(path, updated)
    assert.deepEqual(brotliDecompressSync(await readFile(path)), updated)
    const truncated = (await readFile(path)).subarray(0, 3)
    await writeFile(path, truncated)
    await writeBrotliResource(path, updated)
    assert.deepEqual(brotliDecompressSync(await readFile(path)), updated)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
