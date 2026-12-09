import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { prepareMacos } from './prepare-macos.mjs'

const root = resolve(import.meta.dirname, '..')
const env = { ...process.env }
const targetIndex = process.argv.indexOf('--target')
const target = targetIndex < 0 ? process.env.CARGO_BUILD_TARGET : process.argv[targetIndex + 1]
if (process.platform === 'darwin') Object.assign(env, await prepareMacos(target))
else {
  const prepare = spawn(process.execPath, [resolve(root, 'scripts/prepare-recording.mjs')], { cwd: root, env, stdio: 'inherit' })
  const code = await new Promise((ok, fail) => { prepare.once('error', fail); prepare.once('exit', ok) })
  if (code !== 0) process.exit(code ?? 1)
}
const child = spawn(process.execPath, [resolve(root, 'node_modules/@tauri-apps/cli/tauri.js'), 'dev', ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit' })
child.once('error', error => { console.error(error); process.exitCode = 1 })
child.once('exit', code => { process.exitCode = code ?? 1 })
