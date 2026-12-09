import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validateRepository } from './release-target.mjs'

// Tauri wraps a Minisign public key/signature in base64. Verify both the
// payload signature and the signed comment before trusting its version.
export function verifyUpdaterSignature(bytes, signature, pubkey, version) {
  const keyLines = Buffer.from(pubkey.trim(), 'base64').toString('utf8').trim().split(/\r?\n/)
  const lines = Buffer.from(signature.trim(), 'base64').toString('utf8').trim().split(/\r?\n/)
  const key = Buffer.from(keyLines[1] ?? '', 'base64')
  const sig = Buffer.from(lines[1] ?? '', 'base64')
  const global = Buffer.from(lines[3] ?? '', 'base64')
  if (key.length !== 42 || sig.length !== 74 || global.length !== 64 || key.subarray(0, 2).toString() !== 'Ed'
    || !['Ed', 'ED'].includes(sig.subarray(0, 2).toString()) || !key.subarray(2, 10).equals(sig.subarray(2, 10))
    || !lines[2]?.startsWith('trusted comment: ')) throw Error('更新签名格式或公钥不匹配')
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)]), format: 'der', type: 'spki' })
  const content = sig.subarray(0, 2).toString() === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes
  const comment = lines[2].slice(17)
  if (!verify(null, content, publicKey, sig.subarray(10))
    || !verify(null, Buffer.concat([sig.subarray(10), Buffer.from(comment)]), publicKey, global)) throw Error('更新包签名校验失败')
  const signedVersion = comment.split('\t').find(field => field.startsWith('version:'))?.slice(8)
  if (signedVersion !== version) throw Error('更新包签名中的版本与发行版本不一致')
}

export function createUpdateManifest({ repository, version, signature, notes, pubDate }) {
  validateRepository(repository)
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('当前更新通道仅发布正式版')
  if (!notes.trim() || !signature.trim() || !Number.isFinite(Date.parse(pubDate))) throw Error('更新清单缺少签名、说明或发布时间')
  return { version, notes: notes.trim(), pub_date: new Date(pubDate).toISOString(), platforms: {
    'windows-x86_64': { signature: signature.trim(), url: `https://github.com/${repository}/releases/download/v${version}/bShot_${version}_x64-setup.exe` },
  } }
}

export async function writeUpdateMetadata({ directory, repository, version, pubkey, notes, pubDate }) {
  validateRepository(repository)
  const name = `bShot_${version}_x64-setup.exe`
  const bytes = await readFile(join(directory, name))
  const signature = await readFile(join(directory, `${name}.sig`), 'utf8')
  verifyUpdaterSignature(bytes, signature, pubkey, version)
  const manifest = createUpdateManifest({ repository, version, signature, notes, pubDate })
  await writeFile(join(directory, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n')
  const assets = [name, `${name}.sig`, 'latest.json']
  const checksums = await Promise.all(assets.map(async file => `${createHash('sha256').update(await readFile(join(directory, file))).digest('hex')}  ${file}\n`))
  await writeFile(join(directory, 'SHA256SUMS.txt'), checksums.join(''))
  return assets.map(file => join(directory, file))
}
