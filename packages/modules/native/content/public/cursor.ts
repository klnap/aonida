import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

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

export function encodeCursor(secret: string, context: string, keys: readonly CursorKey[]): string {
  const payload = Buffer.from(JSON.stringify({ v: 1, context, keys })).toString('base64url')
  return `${payload}.${signature(secret, payload).toString('base64url')}`
}

export function decodeCursor(secret: string, context: string, token: string, size: number): readonly CursorKey[] | undefined {
  if (token.length > 4096 || !/^[\w-]+\.[\w-]{43}$/.test(token)) return undefined
  const [payload, mac] = token.split('.') as [string, string]
  const expected = signature(secret, payload).toString('base64url')
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return undefined
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || !('v' in parsed) || parsed.v !== 1 ||
      !('context' in parsed) || parsed.context !== context || !('keys' in parsed) ||
      !Array.isArray(parsed.keys) || parsed.keys.length !== size) return undefined
    const keys: unknown[] = parsed.keys
    return keys.every((key): key is CursorKey => key === null || typeof key === 'string' || typeof key === 'boolean' ||
      (typeof key === 'number' && Number.isFinite(key))) ? keys : undefined
  } catch { return undefined }
}

function signature(secret: string, payload: string): Buffer {
  return createHmac('sha256', secret).update(`tbd-content-cursor/v1:${payload}`).digest()
}
