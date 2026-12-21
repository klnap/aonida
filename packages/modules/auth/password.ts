import { legacyDeadline, validateExclusions } from './password-policy.js'
import { isPasswordCompromised } from 'better-auth/plugins/haveibeenpwned'
import { createHash } from 'node:crypto'
import { verifyPassword } from 'better-auth/crypto'
import { type Options, hash as derive, verify as matches } from '@node-rs/argon2'

// One shared budget per loaded runtime, including provisioning, resets and legacy checks.
// Transfer the slot directly to the oldest waiter to avoid oversubscription.
const waiting: Array<() => void> = []
let active = 0
type RecordPressure = (event: 'hash.queued' | 'hash.saturated') => void
async function limited<T>(record: RecordPressure | undefined, work: () => Promise<T>): Promise<T> {
  if (active < 2) active++
  else {
    if (waiting.length >= 16) {
      record?.('hash.saturated')
      throw new Error('Password processing capacity exceeded.')
    }
    record?.('hash.queued')
    await new Promise<void>(resolve => waiting.push(resolve))
  }
  try { return await work() }
  finally {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
}

const policy = Object.freeze({
  // Native binding enum values for Argon2id and v19 (ambient const enums).
  algorithm: 2, version: 1,
  memoryCost: 19_456, timeCost: 2, parallelism: 1, outputLen: 32,
} satisfies Options)
// Allow only reviewed PHC profiles before the native verifier allocates memory.
// Retain old profiles explicitly when introducing a new writer.
// Restrict trailing Base64 bits to canonical 16-byte salt and 32-byte output encodings.
const accepted = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{21}[AQgw]\$[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/
// The native binding expects UTF-8. Preserve every JS code unit without normalization.
const encode = (password: string) => Buffer.from(password, 'utf16le').toString('base64')
const exact = 'exact-v1:'
const legacy = /^[0-9a-f]{32}:[0-9a-f]{128}$/

export function createPasswordCodec(until?: string, record?: RecordPressure) {
  const cutoff = legacyDeadline(until)
  return {
    hash(password: string) {
      return limited(record, () => derive(encode(password), policy))
    },
    verify({ hash, password }: { hash: string; password: string }) {
      return limited(record, async () => {
        if (typeof hash === 'string' && hash.length <= 180) {
          if (accepted.test(hash)) {
            try { return await matches(hash, encode(password)) }
            catch { return false }
          }
          const encoded = hash.startsWith(exact)
          const prior = encoded ? hash.slice(exact.length) : hash
          if (Date.now() < cutoff && legacy.test(prior)) {
            const valid = await verifyPassword({ hash: prior, password: encoded ? encode(password) : password })
            return valid && Date.now() < cutoff
          }
        }
        // Rejected records still pay the current password cost.
        await derive(encode(password), policy)
        return false
      })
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
