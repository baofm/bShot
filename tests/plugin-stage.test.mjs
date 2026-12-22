import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyModels, preparePluginStage } from '../scripts/lib/plugin-stage.mjs'

test('plugin packages contain only fresh files and visible regular models', async t => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'bshot-stage-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = join(directory, 'models')
  await mkdir(join(source, 'cache'), { recursive: true })
  for (const name of ['.DS_Store', 'LICENSE', 'current.mnn']) await writeFile(join(source, name), name)
  for (const id of ['paddle-ocr', 'online-translation']) {
    const create = () => preparePluginStage(directory, id, 'windows-x86_64')
    const output = await create()
    await writeFile(join(output, 'stale.bin'), 'old')
    await mkdir(join(output, 'models'))
    await writeFile(join(output, 'models', 'removed.mnn'), 'old')
    await create()
    assert.deepEqual(await readdir(output), [])
    assert.deepEqual(await copyModels(source, output), ['models/LICENSE', 'models/current.mnn'])
    assert.deepEqual((await readdir(join(output, 'models'))).sort(), ['LICENSE', 'current.mnn'])
  }
  await assert.rejects(preparePluginStage(directory, 'test', 'windows-x/../../models'), /目录无效/)
})
