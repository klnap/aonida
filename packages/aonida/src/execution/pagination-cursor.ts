import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export type CursorKey = string | number | boolean | null

export function cursorContext(value: unknown): string {
  const canonical = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(canonical)
    if (entry !== null && typeof entry === 'object') return Object.fromEntries(
      Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, value]) => [name, canonical(value)])
    )
    return entry
  }
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('base64url')
}

function key(secret: string) {
  return createHash('sha256').update('aonida/pagination/v2:').update(secret).digest()
}

export function encodeCursor(secret: string, context: string, keys: readonly CursorKey[]): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(secret), iv)
  cipher.setAAD(Buffer.from(context))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(keys)), cipher.final()])
  return 'v2.' + Buffer.concat([iv, encrypted, cipher.getAuthTag()]).toString('base64url')
}

export function decodeCursor(secret: string, context: string, token: string, size: number): readonly CursorKey[] | undefined {
  if (typeof token !== 'string' || token.length > 4096 || !/^v2\.[\w-]+$/.test(token)) return undefined
  const bytes = Buffer.from(token.slice(3), 'base64url')
  if (bytes.length < 30 || bytes.toString('base64url') !== token.slice(3)) return undefined
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(secret), bytes.subarray(0, 12), { authTagLength: 16 })
    decipher.setAAD(Buffer.from(context))
    decipher.setAuthTag(bytes.subarray(-16))
    const parsed: unknown = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString())
    if (!Array.isArray(parsed) || parsed.length !== size) return undefined
    return parsed.every(key => key === null || typeof key === 'string' || typeof key === 'boolean' ||
      (typeof key === 'number' && Number.isFinite(key))) ? parsed : undefined
  } catch { return undefined }
}
