import { isPasswordCompromised } from 'better-auth/plugins/haveibeenpwned'
import { createHash } from 'node:crypto'
import { hashPassword, verifyPassword } from 'better-auth/crypto'

// Better Auth 1.7 applies NFKC before scrypt. Encode every JS code unit losslessly
// as ASCII first. Unmarked credentials keep their original verifier only during a configured transition.
const exact = 'exact-v1:'
const encode = (password: string) => Buffer.from(password, 'utf16le').toString('base64')

export function createPasswordCodec(until?: string) {
  const cutoff = until === undefined ? 0 : Date.parse(until)
  if (until !== undefined && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(until) ||
    !Number.isFinite(cutoff) || cutoff > Date.now() + 30 * 86_400_000)) {
    throw new TypeError('Use a fixed UTC legacy password deadline within 30 days.')
  }
  return {
    async hash(password: string) {
      return exact + await hashPassword(encode(password))
    },
    async verify({ hash, password }: { hash: string; password: string }) {
      if (hash.startsWith(exact)) return verifyPassword({ hash: hash.slice(exact.length), password: encode(password) })
      return Date.now() < cutoff && await verifyPassword({ hash, password })
    },
  }
}

export function passwordScreen(hostname: string, digests: readonly string[] = [], checkBreaches = false) {
  const blocked = new Set(digests)
  for (const digest of blocked) {
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) throw new TypeError('Expected lowercase SHA-256 password blocklist entries.')
  }
  const words = ['aonida', ...hostname.split('.').filter(label => label.length >= 5 && /[a-z]/.test(label))]
  return async (password: string) => {
    const folded = password.normalize('NFKC').toLowerCase()
    return words.some(word => folded.includes(word)) ||
      (blocked.size > 0 && blocked.has(createHash('sha256').update(password).digest('hex'))) ||
      (checkBreaches && await isPasswordCompromised(password))
  }
}
