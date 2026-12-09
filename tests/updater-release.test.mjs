import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createUpdateManifest, verifyUpdaterSignature } from '../scripts/lib/updater-release.mjs'

const root = resolve('artifacts/updater-signature-tests')
await mkdir(root, { recursive: true })
const directory = await mkdtemp(join(root, 'run-'))
const key = join(directory, 'test.key'), file = join(directory, 'payload.bin')
function signer(args) {
  const result = spawnSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'signer', ...args], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, 'Tauri signer must succeed')
}
signer(['generate', '--ci', '--write-keys', key])
const bytes = Buffer.from('bShot updater test payload\n')
await writeFile(file, bytes)
signer(['sign', '--private-key-path', key, '--app-version', '0.2.0', file])
const signature = await readFile(`${file}.sig`, 'utf8'), pubkey = await readFile(`${key}.pub`, 'utf8')

test('release metadata accepts a real Tauri signature and binds the Windows asset to its version', () => {
  verifyUpdaterSignature(bytes, signature, pubkey, '0.2.0')
  const manifest = createUpdateManifest({ repository: 'example-owner/capture-fork', version: '0.2.0', signature, notes: '新增应用内更新。', pubDate: '2026-12-09T00:00:00Z' })
  assert.equal(manifest.platforms['windows-x86_64'].url, 'https://github.com/example-owner/capture-fork/releases/download/v0.2.0/bShot_0.2.0_x64-setup.exe')
  assert.equal(manifest.platforms['windows-x86_64'].signature, signature.trim())
  assert.equal(manifest.notes, '新增应用内更新。')
})
test('a changed installer or signed comment cannot be published', () => {
  assert.throws(() => verifyUpdaterSignature(Buffer.from('tampered'), signature, pubkey, '0.2.0'), /校验失败/)
  const forged = Buffer.from(Buffer.from(signature.trim(), 'base64').toString().replace('version:0.2.0', 'version:0.3.0')).toString('base64')
  assert.throws(() => verifyUpdaterSignature(bytes, forged, pubkey, '0.3.0'), /校验失败/)
  assert.throws(() => verifyUpdaterSignature(bytes, signature, pubkey, '0.3.0'), /版本不一致/)
})
test('a different key or unversioned signature cannot be published', async () => {
  const other = join(directory, 'other.key')
  signer(['generate', '--ci', '--write-keys', other])
  const otherPublic = await readFile(`${other}.pub`, 'utf8')
  assert.throws(() => verifyUpdaterSignature(bytes, signature, otherPublic, '0.2.0'), /公钥不匹配/)
  signer(['sign', '--private-key-path', key, file])
  const unversioned = await readFile(`${file}.sig`, 'utf8')
  assert.throws(() => verifyUpdaterSignature(bytes, unversioned, pubkey, '0.2.0'), /版本不一致/)
})
test('the stable update channel rejects prereleases and incomplete metadata', () => {
  const input = { repository: 'example-owner/capture-fork', version: '0.2.0', signature, notes: '说明', pubDate: '2026-12-09T00:00:00Z' }
  for (const change of [{ repository: undefined }, { repository: '../other' }, { version: '0.2.0-beta.1' }, { version: '../bad' }, { notes: '' }, { signature: '' }, { pubDate: 'invalid' }]) {
    assert.throws(() => createUpdateManifest({ ...input, ...change }))
  }
})
