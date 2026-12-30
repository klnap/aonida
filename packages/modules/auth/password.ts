import { passwordBaseline } from './password-baseline.js'
import { legacyDeadline, validateExclusions } from './password-policy.js'
import { createHash, scrypt, timingSafeEqual } from 'node:crypto'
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

// Read-only compatibility with the fixed historical profile. Salt is ASCII hex.
function verifyPassword({ hash, password }: { hash: string; password: string }) {
  const salt = hash.slice(0, 32)
  const expected = Buffer.from(hash.slice(33), 'hex')
  return new Promise<boolean>((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, 64, { N: 16384, r: 16, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error)
      else resolve(timingSafeEqual(key, expected))
    })
  })
}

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

// SHA-1 is the range service protocol, never the stored password verifier.
async function isPasswordCompromised(password: string) {
  const digest = createHash('sha1').update(password).digest('hex').toUpperCase()
  const response = await fetch('https://api.pwnedpasswords.com/range/' + digest.slice(0, 5), {
    headers: { 'Add-Padding': 'true', 'User-Agent': 'Aonida Password Screening' },
    signal: AbortSignal.timeout(5000), redirect: 'error',
  })
  const invalid = () => new Error('Password screening unavailable.')
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw invalid()
  }
  let data = ''
  const decoder = new TextDecoder()
  for await (const chunk of response.body) {
    if (chunk.length + data.length > 256 * 1024) throw invalid()
    data += decoder.decode(chunk)
  }
  let found = false
  for (const line of data.replace(/\r?\n$/, '').split(/\r?\n/)) {
    if (!/^[a-f0-9]{35}:(0|[1-9][0-9]{0,14})$/i.test(line)) throw invalid()
    if (line.slice(0, 35).toUpperCase() === digest.slice(5) && Number(line.slice(36)) > 0) found = true
  }
  return found
}

export function passwordScreen(hostname: string, digests: readonly string[] = [], checkBreaches = false, replacement?: readonly string[]) {
  validateExclusions(digests, replacement)
  const blocked = new Set(replacement ?? passwordBaseline)
  for (const digest of digests) blocked.add(digest)
  const words = ['aonida', ...hostname.split('.').filter(label => label.length >= 5 && /[a-z]/.test(label))]
  return async (password: string) => {
    const folded = password.normalize('NFKC').toLowerCase()
    return words.some(word => folded.includes(word)) ||
      blocked.has(createHash('sha256').update(password).digest('hex')) ||
      (checkBreaches && await isPasswordCompromised(password))
  }
}
