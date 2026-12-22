import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { buildTarget } from '../scripts/lib/build-target.mjs'

test('explicit target overrides the environment and cannot consume a flag', () => {
  const windows = 'x86_64-pc-windows-msvc', mac = 'aarch64-apple-darwin'
  assert.equal(buildTarget(['--review'], windows), windows)
  assert.equal(buildTarget(['--target', mac, '--review'], windows), mac)
  for (const args of [['--target'], ['--target', ''], ['--target', '-V']]) {
    assert.throws(() => buildTarget(args, windows), /--target 需要 Rust 目标三元组/)
  }
  for (const name of ['build', 'build-ocr-plugin', 'build-translation-plugins', 'desktop']) {
    const result = spawnSync(process.execPath, [`scripts/${name}.mjs`, '--target', '--review'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /--target 需要 Rust 目标三元组/)
  }
})
