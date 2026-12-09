import { spawnSync } from 'node:child_process'

export function validateRepository(repository) {
  if (typeof repository !== 'string' || !/^[a-z\d](?:[a-z\d-]{0,38})\/[a-z\d_.-]+$/i.test(repository)
    || ['.', '..'].includes(repository.split('/')[1])) throw Error('发布仓库必须是 GitHub 的 owner/repo')
  return repository
}

export function parseReleaseOptions(args, { allowNotes = false } = {}) {
  const options = { remote: 'origin' }, seen = new Set()
  const allowed = new Map([['--repo', 'repository'], ['--remote', 'remote'], ...(allowNotes ? [['--notes', 'notes']] : [])])
  for (let i = 0; i < args.length; i += 2) {
    const name = allowed.get(args[i]), value = args[i + 1]
    if (!name || seen.has(name) || !value || value.startsWith('--')) throw Error('参数无效：使用 --repo <owner/repo> [--remote <remote>]' + (allowNotes ? ' [--notes <文件>]' : ''))
    seen.add(name); options[name] = value
  }
  if (!options.repository) throw Error('必须显式指定 --repo <owner/repo>，不会自动选择发布仓库')
  validateRepository(options.repository)
  if (!/^[a-z\d][a-z\d._-]*$/i.test(options.remote)) throw Error('Git remote 名称无效')
  return options
}

export function repositoryFromRemote(value) {
  let path
  const scp = /^git@github\.com:([^?#\s]+)$/i.exec(value)
  if (scp) path = scp[1]
  else {
    let url
    try { url = new URL(value) } catch { throw Error('Git remote 必须是 github.com 的 HTTPS 或 SSH 地址') }
    if (!['https:', 'ssh:'].includes(url.protocol) || url.hostname !== 'github.com'
      || url.password || url.port || url.search || url.hash
      || (url.protocol === 'https:' && url.username) || (url.protocol === 'ssh:' && url.username !== 'git')) {
      throw Error('Git remote 必须是 github.com 的 HTTPS 或 SSH 地址')
    }
    path = url.pathname.slice(1)
  }
  return validateRepository(path.replace(/\/$/, '').replace(/\.git$/, ''))
}

export function assertRemoteTarget(root, { repository, remote }) {
  validateRepository(repository)
  // Check both fetch and push URLs, including multiple pushurl entries and
  // insteadOf rewrites. A fork's upstream must not silently choose the target.
  for (const direction of [[], ['--push']]) {
    const result = spawnSync('git', ['remote', 'get-url', ...direction, '--all', remote], { cwd: root, encoding: 'utf8', windowsHide: true })
    if (result.error) throw result.error
    if (result.status !== 0 || !result.stdout.trim()) throw Error(`无法读取 Git remote：${remote}`)
    for (const url of result.stdout.trim().split(/\r?\n/)) {
      if (repositoryFromRemote(url).toLowerCase() !== repository.toLowerCase()) {
        throw Error(`--repo ${repository} 与 Git remote ${remote} 的${direction.length ? '推送' : '拉取'}仓库不一致`)
      }
    }
  }
}

export function updateEndpoint(repository) {
  return `https://github.com/${validateRepository(repository)}/releases/latest/download/latest.json`
}

export function assertReleaseConfig(config, repository) {
  const updater = config.plugins?.updater, endpoints = updater?.endpoints
  if (!Array.isArray(endpoints) || endpoints.length !== 1 || typeof endpoints[0] !== 'string'
    || endpoints[0] !== updateEndpoint(repository)) {
    throw Error('tauri.conf.json 的更新地址与 --repo 不一致，请先配置目标仓库的 releases/latest/download/latest.json')
  }
  if (!updater.pubkey?.trim() || updater.requireSignedVersion !== true) throw Error('正式更新必须配置公钥并启用 requireSignedVersion')
}

export function assertBuildTarget(manifest, config, repository) {
  assertReleaseConfig(config, repository)
  if (manifest.repository?.toLowerCase() !== repository.toLowerCase()
    || manifest.identifier !== config.identifier
    || manifest.updaterEndpoint !== config.plugins.updater.endpoints[0]
    || manifest.updaterPubkey !== config.plugins.updater.pubkey) {
    throw Error('安装包的发布仓库或更新配置不匹配，请使用相同 --repo 重新构建')
  }
}
