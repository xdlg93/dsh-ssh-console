/**
 * 主机列表与 known_hosts 的读写。
 *
 * 两者都放在 $DSH_HOME/dsh-ssh-console/ 下，目录 0700、文件 0600。
 * 这里只存「地址 / 端口 / 用户名」这类非敏感字段，密码永远不进磁盘。
 */
import fs from 'node:fs'
import path from 'node:path'

const HOSTS_FILE = 'hosts.json'
const KNOWN_HOSTS_FILE = 'known_hosts.json'

/** 把目录和文件权限收紧到只有当前用户可访问。 */
function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
  } catch {
    // 某些文件系统（如挂载的 vfat）不支持 chmod，忽略即可。
  }
}

/** 读 JSON，文件不存在或内容损坏时返回 fallback，不让插件因脏数据起不来。 */
function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

/** 原子写：先写临时文件再 rename，避免断电时留下半个 JSON。 */
function writeJson(file, value) {
  ensureDir(path.dirname(file))
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
  try {
    fs.chmodSync(file, 0o600)
  } catch {
    // 同上，chmod 失败不影响可用性。
  }
}

/**
 * 生成一个短 id。不需要密码学强度，只要在本机不重复。
 *
 * 分隔符必须是连字符而不是下划线：DSH 0.4 起凭据记录名 `<scope>/<id>` 的每一段
 * 只允许小写字母、数字和连字符，而主机 id 会拼进凭据记录名
 * （见 credentials.js 的 keyRefFor）。用下划线会让整份 .credentials.yaml 在
 * 启动时被拒绝，0.4 起这会直接导致 startup failed。
 */
export function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 校验并规范化一条主机记录。
 * 只接受白名单字段，避免前端塞进任意键（例如 password）后被持久化。
 */
function normalizeKeyMeta(value) {
  if (!value || typeof value !== 'object') return undefined
  const type = String(value.type ?? '').trim()
  const publicKey = String(value.publicKey ?? '').trim()
  const fingerprint = String(value.fingerprint ?? '').trim()
  if (!type || !publicKey || !fingerprint.startsWith('SHA256:')) return undefined
  return {
    type,
    publicKey,
    fingerprint,
    comment: String(value.comment ?? '').trim(),
  }
}

export function normalizeHost(input, existing) {
  const host = String(input?.host ?? '').trim()
  if (!host) throw new Error('地址不能为空')
  if (/\s/.test(host)) throw new Error('地址不能包含空白字符')

  const port = Number(input?.port ?? 22)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('端口必须是 1-65535 的整数')
  }

  const username = String(input?.username ?? '').trim()
  if (!username) throw new Error('用户名不能为空')
  if (/\s/.test(username)) throw new Error('用户名不能包含空白字符')

  const name = String(input?.name ?? '').trim() || `${username}@${host}`
  const candidateId = String(input?.id ?? '').trim()
  // 只接受新格式（连字符）。旧的 `h_` 前缀 id 已由 hosts.json 迁移脚本改写。
  const id = existing?.id
    ?? (/^h-[a-z0-9]+$/.test(candidateId) ? candidateId : newId('h'))
  const authType = input?.authType === 'key' || input?.authType === 'password'
    ? input.authType
    : (existing?.authType ?? 'password')
  const credentialKey = typeof input?.credentialKey === 'string' && input.credentialKey
    ? input.credentialKey
    : existing?.credentialKey
  const keyMeta = normalizeKeyMeta(input?.keyMeta) ?? existing?.keyMeta
  const candidateKeyName = String(input?.keyName ?? '').trim()
  const keyName = /^[A-Za-z0-9._-]+$/.test(candidateKeyName) ? candidateKeyName : existing?.keyName

  return {
    id,
    name,
    host,
    port,
    username,
    authType,
    ...(credentialKey ? { credentialKey } : {}),
    ...(keyMeta ? { keyMeta } : {}),
    ...(keyName ? { keyName } : {}),
    createdAt: existing?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  }
}

/** 主机仓库：一个文件，一份内存缓存，写入即落盘。 */
export class HostStore {
  #dir
  #hostsPath
  #knownPath

  constructor(dir) {
    this.#dir = dir
    this.#hostsPath = path.join(dir, HOSTS_FILE)
    this.#knownPath = path.join(dir, KNOWN_HOSTS_FILE)
    ensureDir(dir)
  }

  get dir() {
    return this.#dir
  }

  list() {
    const raw = readJson(this.#hostsPath, [])
    return Array.isArray(raw) ? raw : []
  }

  get(id) {
    return this.list().find(h => h.id === id)
  }

  add(input) {
    const hosts = this.list()
    const host = normalizeHost(input)
    if (hosts.some(h => h.host === host.host && h.port === host.port && h.username === host.username)) {
      throw new Error('已存在相同地址、端口和用户名的主机')
    }
    hosts.push(host)
    writeJson(this.#hostsPath, hosts)
    return host
  }

  update(id, input) {
    const hosts = this.list()
    const index = hosts.findIndex(h => h.id === id)
    if (index < 0) throw new Error('主机不存在')
    const updated = normalizeHost(input, hosts[index])
    hosts[index] = updated
    writeJson(this.#hostsPath, hosts)
    return updated
  }

  remove(id) {
    const hosts = this.list()
    const removed = hosts.find(h => h.id === id)
    if (!removed) throw new Error('主机不存在')
    writeJson(this.#hostsPath, hosts.filter(h => h.id !== id))
    return removed
  }

  /** known_hosts 以 "host:port" 为键，值为已信任的主机公钥指纹。 */
  knownHosts() {
    const raw = readJson(this.#knownPath, {})
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  }

  trustHostKey(host, port, fingerprint) {
    const map = this.knownHosts()
    map[`${host}:${port}`] = fingerprint
    writeJson(this.#knownPath, map)
  }

  forgetHostKey(host, port) {
    const map = this.knownHosts()
    delete map[`${host}:${port}`]
    writeJson(this.#knownPath, map)
  }
}
