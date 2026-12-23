// 写 docs/index.json —— 通过 GitHub Pages 发布的 format 1 插件市场索引。
//
// 发版流程：提交并推送代码 → 用该 commit 运行本脚本 → 提交索引本身。
//
//   node scripts/publish-market-index.mjs [--commit <sha>] [--dry-run]
//
// 不给 --commit 时用 HEAD。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const PKG = 'dsh-ssh-console'
const REPO = 'https://github.com/xdlg93/dsh-ssh-console'
const PAGES = 'https://xdlg93.github.io/dsh-ssh-console'

const root = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const commitFlag = args.indexOf('--commit')
const requestedCommit = commitFlag === -1 ? undefined : args[commitFlag + 1]

const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const commit = requestedCommit
  ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
if (!/^[0-9a-f]{40}$/u.test(commit)) {
  throw new Error(`--commit 必须是完整的 40 位 commit SHA，收到 ${commit}`)
}
const publishTimestamp = Math.floor(Date.now() / 1000)
const indexPath = resolve(root, 'docs/index.json')

let existing
try {
  existing = JSON.parse(await readFile(indexPath, 'utf8'))
} catch (error) {
  if (error?.code !== 'ENOENT') throw error
}

const versions = [...(existing?.plugins?.[0]?.versions ?? [])]
  .filter(entry => entry.version !== manifest.version)

const tarballPath = join(root, 'docs', 'pkg', `${PKG}-${manifest.version}.tgz`)
let tarballDigest = null
try {
  tarballDigest = createHash('sha256').update(await readFile(tarballPath)).digest('hex')
} catch {
  // 没有打包也能发，只是少了 tgz 兜底通道。
}

versions.push({
  version: manifest.version,
  publishTimestamp,
  source: { type: 'git', url: REPO, commit },
  engines: { dsh: manifest.engines.dsh },
  // format 1 之外的可选字段：市场会丢弃，但 tgz 直链是网络受限用户的兜底通道，
  // sha256 是 tarball 安装唯一的完整性校验。
  tgz: `${PAGES}/pkg/${PKG}-${manifest.version}.tgz`,
  ...(tarballDigest === null ? {} : { tgzSha256: tarballDigest }),
})
// 市场要求版本按 SemVer 降序。不能直接比较字符串，否则 0.1.10
// 会排在 0.1.2 后面，市场会把 0.1.9 当成最新版。
function compareVersions(left, right) {
  const a = left.split('.').map(part => Number.parseInt(part, 10) || 0)
  const b = right.split('.').map(part => Number.parseInt(part, 10) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0)
    if (diff !== 0) return diff
  }
  return right.localeCompare(left)
}
versions.sort((left, right) => compareVersions(left.version, right.version))

const index = {
  format: 1,
  title: { en: 'DSH SSH terminal', zh: 'DSH SSH 终端' },
  description: {
    en: 'Open SSH terminals inside DSH and type the password right in the terminal.',
    zh: '在 DSH 里直接打开 SSH 终端，密码就在终端里输入。',
  },
  metadata: {
    keywords: ['dsh', 'dsh-plugin', 'ssh', 'terminal', 'remote', 'ops'],
  },
  plugins: [
    {
      name: manifest.name,
      title: { en: 'SSH terminal', zh: 'SSH 终端' },
      description: {
        en: 'SSH terminals inside the DSH web UI. Connect to the machine DSH runs on, any host on its LAN, or any server reachable over SSH. The password is typed into the terminal and never written to disk.',
        zh: '在 DSH 网页里直接打开 SSH 终端。可连 DSH 所在机器、局域网主机，或任何可通过 SSH 访问的服务器。密码在终端里输入，不落盘。',
      },
      icon: `icons/${PKG}.svg`,
      author: 'xdlg93',
      homepage: `${REPO}#readme`,
      repository: { url: REPO },
      metadata: {
        keywords: [
          'deepseek-harness',
          'dsh',
          'dsh-plugin',
          'ssh',
          'terminal',
          'remote-access',
          'ops',
        ],
      },
      versions,
    },
  ],
}

const text = `${JSON.stringify(index, null, 2)}\n`
if (dryRun) {
  console.log(text)
} else {
  await writeFile(indexPath, text)
  console.log(`Wrote docs/index.json (${PKG} ${manifest.version} @ ${commit.slice(0, 7)})`)
}
