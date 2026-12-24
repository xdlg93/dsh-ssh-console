/**
 * SSH 私钥与 DSH credentials 的桥。
 *
 * 私钥只存在 DSH 的凭据记录里，不写插件数据目录，也不回传客户端。
 * 这里只做三件事：校验格式、派生公钥/指纹、读写 record。
 */
import crypto from 'node:crypto'
import ssh2 from 'ssh2'

const { utils } = ssh2

const OWNER = 'dsh-ssh-console'
const MAX_KEY_BYTES = 64 * 1024

/**
 * 凭据记录名。DSH 0.4 起每一段只允许小写字母、数字和连字符，
 * 而 hostId 来自存储文件（可能是旧版本写的 `h_xxx`），所以这里再兜一层：
 * 任何非法字符都替换成连字符，保证记录名永远合规，不会让整份
 * .credentials.yaml 在启动时被拒绝。
 */
export function keyRefFor(hostId) {
  const safe = String(hostId ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '-')
  return `${OWNER}/${safe}`
}

function publicBlob(key) {
  const value = key.getPublicSSH()
  if (Buffer.isBuffer(value)) return value
  return Buffer.from(String(value), 'base64')
}

/** 解析并校验私钥，返回私钥文本和可公开的元数据。 */
export function parsePrivateKey(text) {
  const privateKey = String(text ?? '').trim()
  if (!privateKey) throw new Error('私钥不能为空')
  if (Buffer.byteLength(privateKey, 'utf8') > MAX_KEY_BYTES) {
    throw new Error('私钥过大')
  }

  let parsed
  try {
    parsed = utils.parseKey(privateKey)
  } catch (err) {
    throw new Error(`私钥解析失败：${err.message}`)
  }
  if (parsed instanceof Error) {
    const message = parsed.message.includes('Encrypted')
      ? '当前只支持无 passphrase 的私钥'
      : `私钥格式不支持：${parsed.message}`
    throw new Error(message)
  }

  const candidates = Array.isArray(parsed) ? parsed : [parsed]
  const key = candidates.find(item => typeof item.isPrivateKey === 'function' && item.isPrivateKey())
  if (!key) throw new Error('这不是私钥，或格式不受支持')

  const blob = publicBlob(key)
  const comment = String(key.comment ?? '').trim()
  const type = String(key.type ?? '').trim()
  if (!type || blob.length === 0) throw new Error('无法从私钥派生公钥')

  return {
    privateKey,
    keyMeta: {
      type,
      publicKey: `${type} ${blob.toString('base64')}${comment ? ` ${comment}` : ''}`,
      fingerprint: 'SHA256:' + crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, ''),
      comment,
    },
  }
}

export async function savePrivateKey(credentials, hostId, privateKey) {
  if (!credentials?.modifyRecord) throw new Error('DSH 凭据服务不可用')
  const key = keyRefFor(hostId)
  await credentials.modifyRecord(key, async () => ({
    kind: 'grant',
    payload: { version: 1, privateKey },
  }))
  return key
}

export async function readPrivateKey(credentials, hostId) {
  if (!credentials?.readRecord) throw new Error('DSH 凭据服务不可用')
  const record = await credentials.readRecord(keyRefFor(hostId))
  const privateKey = record?.kind === 'grant' ? record.payload?.privateKey : undefined
  if (typeof privateKey !== 'string' || privateKey.trim() === '') {
    throw new Error('主机还没有配置私钥')
  }
  return privateKey
}

export async function deletePrivateKey(credentials, hostId) {
  if (!credentials?.deleteRecord) return
  await credentials.deleteRecord(keyRefFor(hostId))
}
