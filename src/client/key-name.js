/**
 * Resolve the key file name displayed for a host.
 *
 * A new host has no saved key, so it uses id_ed25519. An existing host keeps
 * its stored keyName. Old records that stored the default name for a key
 * generated with a suffix comment (for example id_ed25519_vultr with comment
 * "vultr") recover the suffix from keyMeta.comment.
 */
export function resolveKeyName(host) {
  if (!host) return 'id_ed25519'
  const stored = typeof host.keyName === 'string' ? host.keyName.trim() : ''
  if (stored && stored !== 'id_ed25519') return stored
  const comment = typeof host.keyMeta?.comment === 'string' ? host.keyMeta.comment.trim() : ''
  if (/^[A-Za-z0-9._-]+$/.test(comment) && comment !== 'dsh-ssh-console' && !comment.includes('@')) {
    return `id_ed25519_${comment}`
  }
  return stored || 'id_ed25519'
}
