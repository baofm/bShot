import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { forceStopReviewHost, loadVerifiedBuild, reviewEnvironment, sha256File, writeHistoryRecord, writeReviewReport } from '../scripts/lib/review-harness.mjs'

test('forced Windows review shutdown also stops the child worker', { skip: process.platform !== 'win32', timeout: 12000 }, async t => {
  const script = `
    const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {windowsHide:true, stdio:'ignore'})
    process.stdout.write(String(child.pid))
  `
  const host = spawn(process.execPath, ['-e', script], { windowsHide: true })
  t.after(() => forceStopReviewHost(host))
  const [data] = await once(host.stdout, 'data')
  const pid = Number(data.toString())
  assert.ok(pid > 0)
  process.kill(pid, 0)
  const exited = once(host, 'exit')
  forceStopReviewHost(host)
  await exited
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('review build refuses changed binaries and persists parseable reports and history fixtures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bshot-harness-'))
  try {
    const executable = join(root, 'fixture.exe'), manifest = join(root, 'build.json')
    await writeFile(executable, 'test executable')
    const build = { executable, sha256: await sha256File(executable) }
    await writeFile(manifest, JSON.stringify(build))
    assert.deepEqual(await loadVerifiedBuild(manifest), build)
    await writeFile(executable, 'changed')
    await assert.rejects(loadVerifiedBuild(manifest), /构建摘要不匹配/)
    const report = { passed: false, error: '失败', checks: [] }
    assert.deepEqual(JSON.parse(await readFile(await writeReviewReport(root, report), 'utf8')), report)
    const png = Buffer.from('fixture png')
    await writeHistoryRecord(root, { id: 'a'.repeat(32), width: 4, height: 3, png })
    const record = await readFile(join(root, 'a'.repeat(32) + '.bshot'))
    assert.equal(record.subarray(0, 8).toString(), 'BTSHOT01')
    const length = record.readUInt32LE(8)
    const header = JSON.parse(record.subarray(12, 12 + length))
    assert.equal(header.originalBytes, png.length)
    assert.equal(header.width, 4)
    assert.deepEqual(record.subarray(12 + length), Buffer.concat([png, png, png]))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('review environment keeps isolation even when supplied flags include stale profiles', () => {
  const env = reviewEnvironment('isolated', 'profile-2', {
    BSHOT_DATA_DIR: 'personal-data', WEBVIEW2_USER_DATA_FOLDER: 'old', BSHOT_OCR_TIMINGS: '1',
  })
  assert.equal(env.BSHOT_DATA_DIR, 'isolated')
  assert.equal(env.WEBVIEW2_USER_DATA_FOLDER, 'profile-2')
  assert.equal(env.BSHOT_OCR_TIMINGS, '1')
  assert.equal(env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, '--remote-debugging-port=0')
})
