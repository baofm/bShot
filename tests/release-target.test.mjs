import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile, copyFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { parseReleaseOptions, repositoryFromRemote, assertRemoteTarget, updateEndpoint, assertReleaseConfig, assertBuildTarget } from '../scripts/lib/release-target.mjs'

const root = resolve('artifacts/release-target-tests')
await mkdir(root, { recursive: true })
const repository = 'example-owner/capture-fork'
const config = { version: '1.2.3', identifier: 'dev.example.capture', plugins: { updater: { endpoints: [updateEndpoint(repository)], pubkey: 'fixture-public-key', requireSignedVersion: true } } }
const build = { repository, version: config.version, identifier: config.identifier, updaterEndpoint: updateEndpoint(repository), updaterPubkey: config.plugins.updater.pubkey, target: 'x86_64-pc-windows-msvc' }
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}
async function fixture() {
  const cwd = await mkdtemp(join(root, 'run-'))
  git(cwd, ['init', '--quiet'])
  git(cwd, ['remote', 'add', 'origin', `https://github.com/${repository}.git`])
  return cwd
}

test('release commands require an explicit repository and reject ambiguous arguments', () => {
  assert.deepEqual(parseReleaseOptions(['--repo', repository]), { repository, remote: 'origin' })
  assert.deepEqual(parseReleaseOptions(['--notes', '中文说明.md', '--remote', 'fork', '--repo', repository], { allowNotes: true }), {repository, remote:'fork', notes:'中文说明.md'})
  for (const args of [[], ['--repo'], ['--repo', repository, '--repo', 'other/repo'], ['--repo', 'https://github.com/owner/repo'], ['--repo','../repo'], ['--repo','owner/repo/extra'], ['--repo',repository,'--remote','--all'], ['--repo',repository,'--notes','notes.md'], ['--yes']]) {
    assert.throws(() => parseReleaseOptions(args))
  }
})

test('GitHub HTTPS and SSH remotes identify the same repository without accepting other hosts', () => {
  for(const value of [`https://github.com/${repository}`, `https://github.com/${repository}.git/`, `git@github.com:${repository}.git`, `ssh://git@github.com/${repository}.git`]) assert.equal(repositoryFromRemote(value),repository)
  for(const value of ['https://github.com.evil.test/owner/repo', 'http://github.com/owner/repo', 'https://github.com/owner/repo?target=other', 'https://token@github.com/owner/repo', 'https://github.com/owner%2Fother/repo', 'git@elsewhere:owner/repo', 'D:/repo', '../repo']) assert.throws(()=>repositoryFromRemote(value))
})

test('fork origin, selected remote, push URLs and URL rewrites must all match the explicit target', async () => {
  const cwd=await fixture(), options={repository,remote:'origin'}
  git(cwd,['remote','add','upstream','https://github.com/baofm/bShot.git'])
  assertRemoteTarget(cwd,options)
  assert.throws(()=>assertRemoteTarget(cwd,{...options,repository:'baofm/bShot'}),/不一致/)
  assert.throws(()=>assertRemoteTarget(cwd,{...options,remote:'upstream'}),/不一致/)
  assert.throws(()=>assertRemoteTarget(cwd,{...options,remote:'missing'}),/无法读取/)
  git(cwd,['remote','add','fork',`git@github.com:${repository}.git`])
  assertRemoteTarget(cwd,{...options,remote:'fork'})
  git(cwd,['config','--add','remote.origin.pushurl',`ssh://git@github.com/${repository}.git`])
  git(cwd,['config','--add','remote.origin.pushurl','https://github.com/baofm/bShot.git'])
  assert.throws(()=>assertRemoteTarget(cwd,options),/推送仓库不一致/)
  git(cwd,['config','--unset-all','remote.origin.pushurl'])
  git(cwd,['config',`url.https://github.com/baofm/bShot.insteadOf`,`https://github.com/${repository}`])
  assert.throws(()=>assertRemoteTarget(cwd,options),/不一致/)
})

test('release artifacts are bound to the repository, app identifier, endpoint and signing public key', () => {
  assertReleaseConfig(config,repository)
  assertBuildTarget(build,config,repository)
  assert.throws(()=>assertReleaseConfig(config,'baofm/bShot'),/更新地址/)
  for(const patch of [{repository:undefined},{repository:'baofm/bShot'},{identifier:'dev.baofm.bshot'},{updaterPubkey:'other-key'},{updaterEndpoint:updateEndpoint('other/repo')}]) assert.throws(()=>assertBuildTarget({...build,...patch},config,repository),/重新构建/)
  const unsigned=structuredClone(config);unsigned.plugins.updater.requireSignedVersion=false
  assert.throws(()=>assertReleaseConfig(unsigned,repository),/requireSignedVersion/)
})

test('publish CLI rejects unsafe targets before touching artifacts or invoking GitHub', async () => {
  const cwd=await fixture()
  await mkdir(join(cwd,'scripts/lib'),{recursive:true})
  await mkdir(join(cwd,'artifacts/release'),{recursive:true})
  for(const file of ['publish-release.mjs','build-release.mjs','lib/release-target.mjs','lib/updater-release.mjs']) await copyFile(resolve('scripts',file),join(cwd,'scripts',file))
  const sentinel=join(cwd,'artifacts/release/latest.json')
  await writeFile(sentinel,'must not change')
  for(const name of ['build-release.mjs','publish-release.mjs'])for(const args of [[],['--repo','baofm/bShot']]) {
    const result=spawnSync(process.execPath,[join(cwd,'scripts',name),...args],{cwd,encoding:'utf8',windowsHide:true,env:{...process.env,GH_REPO:'baofm/bShot',GH_PATH:join(cwd,'must-not-run.exe')}})
    assert.notEqual(result.status,0)
    assert.match(result.stderr,args.length?/不一致/:/必须显式指定/)
    assert.equal(await readFile(sentinel,'utf8'),'must not change')
  }
  await mkdir(join(cwd,'src-tauri'),{recursive:true});await mkdir(join(cwd,'docs/releases'),{recursive:true})
  await writeFile(join(cwd,'package.json'),JSON.stringify({version:config.version}))
  await writeFile(join(cwd,'docs/releases/1.2.3.md'),'fixture notes')
  await writeFile(join(cwd,'artifacts/release/build.json'),JSON.stringify(build))
  const upstreamConfig=structuredClone(config);upstreamConfig.plugins.updater.endpoints=[updateEndpoint('baofm/bShot')]
  await writeFile(join(cwd,'src-tauri/tauri.conf.json'),JSON.stringify(upstreamConfig))
  for(const name of ['build-release.mjs','publish-release.mjs']) {
    const result=spawnSync(process.execPath,[join(cwd,'scripts',name),'--repo',repository],{cwd,encoding:'utf8',windowsHide:true})
    assert.notEqual(result.status,0);assert.match(result.stderr,/更新地址与 --repo 不一致/)
    assert.equal(await readFile(sentinel,'utf8'),'must not change')
  }
})

test('a signed fork release sends its own repository, notes and four assets to GitHub CLI', async () => {
  const cwd=await fixture(), directory=join(cwd,'artifacts/release')
  await mkdir(join(cwd,'scripts/lib'),{recursive:true});await mkdir(join(cwd,'src-tauri'),{recursive:true});await mkdir(join(cwd,'docs/releases'),{recursive:true});await mkdir(directory,{recursive:true})
  for(const file of ['publish-release.mjs','lib/release-target.mjs','lib/updater-release.mjs']) await copyFile(resolve('scripts',file),join(cwd,'scripts',file))
  const signingKey=join(directory,'test.key'),installer=join(directory,'bShot_1.2.3_x64-setup.exe'),payload=Buffer.from('not an executable; signed release fixture')
  await writeFile(installer,payload)
  for(const args of [['generate','--ci','--write-keys',signingKey],['sign','--private-key-path',signingKey,'--app-version','1.2.3',installer]]) {
    const signed=spawnSync(process.execPath,[resolve('node_modules/@tauri-apps/cli/tauri.js'),'signer',...args],{encoding:'utf8',windowsHide:true})
    assert.equal(signed.status,0,'test signing must succeed')
  }
  const forkConfig=structuredClone(config);forkConfig.plugins.updater.pubkey=(await readFile(signingKey+'.pub','utf8')).trim()
  const manifest={...build,updaterPubkey:forkConfig.plugins.updater.pubkey,bytes:payload.length,sha256:createHash('sha256').update(payload).digest('hex'),builtAt:'2026-12-09T00:00:00Z'}
  await writeFile(join(directory,'build.json'),JSON.stringify(manifest))
  await writeFile(join(cwd,'package.json'),JSON.stringify({version:'1.2.3'}))
  await writeFile(join(cwd,'src-tauri/tauri.conf.json'),JSON.stringify(forkConfig))
  const notes='本次修复截图显示。\n'
  await writeFile(join(cwd,'docs/releases/1.2.3.md'),notes)
  await writeFile(join(cwd,'.gitignore'),'artifacts/\n')
  git(cwd,['add','.']);git(cwd,['-c','user.name=Release Test','-c','user.email=release-test@example.invalid','-c','commit.gpgSign=false','commit','--quiet','-m','fixture']);git(cwd,['tag','v1.2.3'])
  const calls=join(directory,'gh-calls.jsonl'),stub=join(directory,'gh-stub.cjs')
  // Only child invocations whose first argument is a gh command are stubbed.
  // The real publish entry point, git checks and signature checks still run.
  await writeFile(stub,`const command=require('node:path').basename(process.argv[1]||'');if(['api','release'].includes(command)){require('node:fs').appendFileSync(process.env.RELEASE_TEST_CALLS,JSON.stringify([command,...process.argv.slice(2)])+'\\n');if(command==='api')process.stdout.write(process.env.RELEASE_TEST_HEAD);process.exit(0)}`)
  const env={...process.env,GH_PATH:process.execPath,GH_REPO:'baofm/bShot',GH_HOST:'enterprise.invalid',NODE_OPTIONS:`--require "${stub.replaceAll('\\','/')}"`,RELEASE_TEST_CALLS:calls,RELEASE_TEST_HEAD:git(cwd,['rev-parse','HEAD'])}
  const result=spawnSync(process.execPath,[join(cwd,'scripts/publish-release.mjs'),'--repo',repository],{cwd,env,encoding:'utf8',windowsHide:true})
  assert.equal(result.status,0,result.stderr)
  const recorded=(await readFile(calls,'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(recorded[0][1],`repos/${repository}/commits/v1.2.3`)
  assert.equal(recorded[0][recorded[0].indexOf('--hostname')+1],'github.com')
  const release=recorded[1];assert.deepEqual(release.slice(0,3),['release','create','v1.2.3'])
  assert.equal(release[release.indexOf('--repo')+1],`https://github.com/${repository}`)
  assert.equal(await readFile(release[release.indexOf('--notes-file')+1],'utf8'),notes)
  assert.deepEqual(release.slice(3,7).map(p=>p.replaceAll('\\','/').split('/').at(-1)),['bShot_1.2.3_x64-setup.exe','bShot_1.2.3_x64-setup.exe.sig','latest.json','SHA256SUMS.txt'])
  const update=JSON.parse(await readFile(join(directory,'latest.json'),'utf8'))
  assert.equal(update.platforms['windows-x86_64'].url,`https://github.com/${repository}/releases/download/v1.2.3/bShot_1.2.3_x64-setup.exe`)
  assert.equal(update.notes,notes.trim())
})
