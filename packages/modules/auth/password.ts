import { legacyDeadline, validateExclusions } from './password-policy.js'
import { isPasswordCompromised } from 'better-auth/plugins/haveibeenpwned'
import { createHash } from 'node:crypto'
import { hashPassword, verifyPassword } from 'better-auth/crypto'

// Better Auth 1.7 applies NFKC before scrypt. Encode every JS code unit losslessly
// as ASCII first. Unmarked credentials keep their original verifier only during a configured transition.
const exact = 'exact-v1:'
const encode = (password: string) => Buffer.from(password, 'utf16le').toString('base64')

export function createPasswordCodec(until?: string) {
  const cutoff = legacyDeadline(until)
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
  validateExclusions(digests)
  const blocked = new Set(digests)
  const words = ['aonida', ...hostname.split('.').filter(label => label.length >= 5 && /[a-z]/.test(label))]
  return async (password: string) => {
    const folded = password.normalize('NFKC').toLowerCase()
    return words.some(word => folded.includes(word)) ||
      (blocked.size > 0 && blocked.has(createHash('sha256').update(password).digest('hex'))) ||
      (checkBreaches && await isPasswordCompromised(password))
  }
}
