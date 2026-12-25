import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'

test('macOS capture maps stacked displays, monitor gaps and partial Retina crops to the correct rows', {
  skip: process.platform !== 'darwin',
}, async t => {
  await mkdir('artifacts', { recursive: true })
  const directory = await mkdtemp('artifacts/macos-geometry-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const executable = join(directory, 'geometry')
  execFileSync('/usr/bin/clang', ['-Wall', '-Werror', 'tests/macos-capture-geometry.c', '-framework', 'CoreGraphics', '-o', executable])
  execFileSync(executable)
})
