import { readFile, writeFile, rename } from 'node:fs/promises'
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib'

// Spend compression time once at build time; unchanged resources keep their
// timestamps so Cargo does not relink the application on every build.
export async function writeBrotliResource(path, bytes) {
  let previous
  try { previous = await readFile(path) } catch (error) { if (error.code !== 'ENOENT') throw error }
  if (previous) {
    try { if (brotliDecompressSync(previous).equals(bytes)) return } catch {}
  }
  const compressed = brotliCompressSync(bytes, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
    },
  })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, compressed)
  await rename(temporary, path)
}
