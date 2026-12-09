import { readFile, mkdir, cp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Explicit fixture setup for suites that require OCR; never changes user data.
export async function prepareTestOcr(data) {
  const source = process.env.BSHOT_TEST_OCR_PLUGIN
  if (!source) return // Fresh test data uses the shipped PaddleOCR plugin.
  const manifest = JSON.parse(await readFile(join(source, 'plugin.json'), 'utf8'))
  if (!/^[a-z][a-z0-9-]{0,79}$/.test(manifest.id)) throw Error('测试 OCR 插件标识无效')
  if (manifest.id === 'paddle-ocr') manifest.id = 'fixture-paddle-ocr'
  const destination = join(data, 'ocr/plugins', manifest.id)
  await mkdir(destination, { recursive: true })
  await cp(source, destination, { recursive: true })
  await writeFile(join(destination, 'plugin.json'), JSON.stringify(manifest))
  await writeFile(join(data, 'ocr/settings.json'), JSON.stringify({ active: manifest.id }))
}
