import { copyFile, mkdir, readdir, realpath, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

export async function preparePluginStage(directory, id, platform) {
  const parent = resolve(directory)
  const output = resolve(parent, `${id}-${platform}`)
  if (!/^[a-z0-9-]+$/.test(id) || !/^(windows|macos)-[a-z0-9_]+$/.test(platform)
    || dirname(output) !== parent || await realpath(parent) !== parent) {
    throw Error(`插件输出目录无效：${output}`)
  }
  // Both archivers include the entire directory, even files removed from the manifest.
  await rm(output, { recursive: true, force: true })
  await mkdir(output)
  return output
}

export async function copyModels(source, output) {
  const files = (await readdir(source, { withFileTypes: true }))
    .filter(entry => entry.isFile() && !entry.name.startsWith('.')).map(entry => entry.name).sort()
  await mkdir(join(output, 'models'))
  for (const name of files) await copyFile(join(source, name), join(output, 'models', name))
  return files.map(name => `models/${name}`)
}
