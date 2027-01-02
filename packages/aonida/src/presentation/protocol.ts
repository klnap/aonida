import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

const text = z.string().min(1)
const origin = text.refine(value => {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && url.origin === value
  } catch { return false }
})
const target = z.union([z.literal('draft'), z.strictObject({ release: text })])
const identity = z.strictObject({
  mode: z.enum(['live', 'share', 'published']),
  model: text, documentId: text, locale: text,
  perspective: z.union([target, z.literal('published'), z.strictObject({ at: text })]),
  iss: origin, aud: origin,
})
const binding = identity.extend({ jti: text, exp: z.int().positive() })
const bootstrap = binding.extend({
  v: z.literal(1), iat: z.int().nonnegative(), params: z.record(text, z.string()),
})
const session = binding.extend({
  mode: z.enum(['live', 'share']), writeTarget: target.nullable(),
})
export type Token = z.infer<typeof bootstrap>
export type Session = z.infer<typeof session>
export type Keys = readonly [string, string?]
type Scope = { aud: string; iss?: string }

function key(secret: string, purpose: string) {
  if (secret.length < 24) throw new Error('Invalid Presentation secret')
  return createHmac('sha256', secret).update(purpose).digest()
}

function sign(body: string, secret: string) {
  return createHmac('sha256', key(secret, 'Presentation signing')).update(body).digest()
}

function encode(prefix: string, bytes: Buffer, secret: string) {
  const body = prefix + '.' + bytes.toString('base64url')
  return body + '.' + sign(body, secret).toString('base64url')
}

function decode(wire: string, prefix: string, keys: Keys) {
  if (wire.length > 16384) return null
  const [magic, data, mac, ...extra] = wire.split('.')
  if (magic !== prefix || !data || !mac || extra.length) return null
  const signature = Buffer.from(mac, 'base64url')
  if (signature.length !== 32 || signature.toString('base64url') !== mac) return null
  for (const secret of keys) {
    if (secret !== undefined && timingSafeEqual(signature, sign(prefix + '.' + data, secret))) {
      return { secret, bytes: Buffer.from(data, 'base64url') }
    }
  }
  return null
}

export function issue(secret: string, input: z.infer<typeof identity> & Pick<Token, 'params'>, now: number, shareSeconds: number) {
  const claims = bootstrap.parse({ ...input, v: 1, iat: now, jti: randomUUID(),
    exp: now + (input.mode === 'share' ? shareSeconds : 60) })
  if (claims.exp <= now) throw new Error('Invalid Presentation lifetime')
  const token = encode('NDM1', Buffer.from(JSON.stringify(claims)), secret)
  if (token.length > 16384) throw new Error('Presentation token too large')
  return { claims, token }
}

// The issuer must atomically consume live IDs and enforce share limits in shared storage.
export async function exchange(wire: string, keys: Keys, scope: Scope, now: number,
  consume: (claims: Token) => Promise<boolean>) {
  const decoded = decode(wire, 'NDM1', keys)
  if (!decoded) return null
  try {
    const claims = bootstrap.parse(JSON.parse(decoded.bytes.toString()))
    if ((scope.iss !== undefined && claims.iss !== scope.iss) || claims.aud !== scope.aud || claims.iat > now || claims.exp <= now ||
      (claims.mode !== 'share' && claims.exp - claims.iat !== 60)) return null
    if (!(await consume(claims))) return null
    const { mode, model, documentId, locale, perspective, jti } = claims
    if (mode === 'published') return { claims, cookie: null }
    const writeTarget = mode === 'share' || (typeof perspective === 'object' && 'at' in perspective)
      ? null : typeof perspective === 'object' ? perspective : 'draft'
    const payload = session.parse({ ...scope, iss: claims.iss, mode, model, documentId, locale, perspective, jti, writeTarget,
      exp: mode === 'share' ? claims.exp : now + 3600 })
    return { claims, cookie: sealSession(payload, keys[0]) }
  } catch {
    return null
  }
}

export async function readSession(wire: string, keys: Keys, scope: Scope, now: number,
  active: (claims: Session) => Promise<boolean>) {
  const decoded = decode(wire, 'NDS2', keys)
  if (!decoded) return null
  try {
    const { bytes, secret } = decoded
    const cipher = createDecipheriv('aes-256-gcm', key(secret, 'NDS2 encryption'), bytes.subarray(0, 12))
    cipher.setAuthTag(bytes.subarray(-16))
    const plain = Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()])
    const claims = session.parse(JSON.parse(plain.toString()))
    if ((scope.iss !== undefined && claims.iss !== scope.iss) || claims.aud !== scope.aud || claims.exp <= now || !(await active(claims))) return null
    return claims
  } catch {
    return null
  }
}

export function keys(secret: string | readonly [string, string]): Keys {
  const values = typeof secret === 'string' ? [secret] as const : secret
  for (const value of values) key(value, 'Presentation signing')
  return values
}

export function signCheck(secret: string, body: string) {
  return createHmac('sha256', key(secret, 'Presentation authorization')).update(body).digest('hex')
}

export function verifyCheck(secrets: Keys, body: string, mac: string) {
  return /^[a-f0-9]{64}$/.test(mac) && secrets.some(secret => secret !== undefined &&
    timingSafeEqual(Buffer.from(mac), Buffer.from(signCheck(secret, body))))
}

function sealSession(payload: Session, secret: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(secret, 'NDS2 encryption'), iv)
  const bytes = Buffer.concat([iv, cipher.update(JSON.stringify(payload)), cipher.final(), cipher.getAuthTag()])
  return encode('NDS2', bytes, secret)
}

export async function refreshLive(wire: string, secrets: Keys, scope: Scope, now: number,
  active: (claims: Session) => Promise<boolean>) {
  const claims = await readSession(wire, secrets, scope, now, active)
  return claims?.mode === 'live' ? sealSession({ ...claims, exp: now + 3600 }, secrets[0]) : null
}
