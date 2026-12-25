import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { download, downloadReleaseAsset } from '../scripts/prepare-macos.mjs'

test('macOS asset fallback preserves ranges and verifies the release bytes before caching', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bshot-asset-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const file = join(root, 'artifact'), bytes = Buffer.from('fixture')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const requests = []
  async function fetch(url, path, args) {
    requests.push([url, args])
    if (url.startsWith('https://api.')) throw Error('rate limited')
    await writeFile(path, bytes)
  }
  const get = digest => downloadReleaseAsset('owner/repo', 12, 'tag/asset', file, digest, bytes.length, fetch)
  await assert.rejects(get('incorrect'), /校验失败/)
  assert.deepEqual(await readdir(root), [])
  assert.deepEqual(requests, [
    ['https://api.github.com/repos/owner/repo/releases/assets/12', ['--header', 'Accept: application/octet-stream', '--range', '0-6']],
    ['https://github.com/owner/repo/releases/download/tag/asset', ['--range', '0-6']],
  ])
  assert.deepEqual(await get(hash), bytes)
  assert.deepEqual(await get(hash), bytes)
  assert.equal(requests.length, 4)
})

test('macOS dependencies wait for all writers and remove fragments on failure and success', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bshot-parts-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const file = join(root, 'fixture'), url = 'https://example.invalid/fixture'
  const bytes = Buffer.alloc(1024 * 1024 + 123, 42)
  const hash = createHash('sha256').update(bytes).digest('hex')
  let finished = 0
  async function fetch(_, path, [, range]) {
    const [start, end] = range.split('-').map(Number)
    if (start) await wait(30)
    await writeFile(path, bytes.subarray(start, end + 1))
    finished++
  }
  await assert.rejects(download(url, file, hash, bytes.length, async (...args) => {
    await fetch(...args)
    if (args[1].endsWith('part-0')) throw Error('interrupted')
  }), /interrupted/)
  assert.equal(finished, 2)
  assert.deepEqual(await readdir(root), [])
  await assert.rejects(download(url, file, 'wrong', bytes.length, fetch), /校验失败/)
  assert.deepEqual(await readdir(root), [])
  await download(url, file, hash, bytes.length, fetch)
  assert.deepEqual(await readdir(root), ['fixture'])
  assert.deepEqual(await readFile(file), bytes)
})
