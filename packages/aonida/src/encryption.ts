import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { OperationError } from './errors.js'

export type EncryptionConfig = {
  readonly namespace?: string
  readonly indexKey?: string
} & ({ readonly key: string; readonly activeKey?: never; readonly keys?: never } |
  { readonly key?: never; readonly activeKey: string; readonly keys: Readonly<Record<string, string>> })

export type Protection = ReturnType<typeof protection>
type Purpose = 'field' | 'cache' | 'receipt'
const invalid = (): never => { throw new OperationError('INVALID_CONFIG', 'Supply encryption.key or activeKey and keys with canonical base64-encoded 32-byte random secrets. Keep indexKey stable across rotation.') }
const failed = (): never => { throw new OperationError('DATABASE_OPERATION_ERROR', 'Protected payload unavailable. Check format, size, context and retained keys.') }
const maximum = 16 * 1024 * 1024
const identifier = (id: string) => typeof id === 'string' && /^[a-zA-Z0-9._-]{1,48}$/.test(id)
function material(value: string) {
  if (typeof value !== 'string' || value.length !== 44) return invalid()
  const key = Buffer.from(value, 'base64')
  if (key.length !== 32 || key.toString('base64') !== value) return invalid()
  return key
}

export function protection(options: EncryptionConfig) {
  if (!options || typeof options !== 'object' ||
    Object.keys(options).some(k => !['namespace', 'key', 'keys', 'activeKey', 'indexKey'].includes(k))) return invalid()
  const namespace = options.namespace === undefined ? 'default' : options.namespace
  const single = 'key' in options
  if (single && ('keys' in options || 'activeKey' in options)) return invalid()
  const active = single ? 'default' : options.activeKey
  const keys = single ? { default: options.key! } : options.keys
  if (!identifier(namespace) || !identifier(active) || !keys || typeof keys !== 'object' || Array.isArray(keys) ||
      !Object.hasOwn(keys, active) || Object.keys(keys).length > 32) return invalid()
  const derive = (secret: string, purpose: string) =>
    Buffer.from(hkdfSync('sha256', material(secret), 'aonida/v1/' + namespace, purpose, 32))
  const ring = new Map(Object.entries(keys).map(([id, value]) => {
    if (!identifier(id)) return invalid()
    return [id, { field: derive(value, 'field'), cache: derive(value, 'cache'), receipt: derive(value, 'receipt') }]
  }))
  const index = derive('indexKey' in options ? options.indexKey! : single ? keys.default! : keys[active]!, 'exact')
  const digest = (context: readonly unknown[], value: unknown) =>
    createHmac('sha256', index).update(JSON.stringify([context, value])).digest('base64url')
  return {
    active, digest,
    indexId: Buffer.from(digest(['index'], namespace), 'base64url').toString('hex').slice(0, 24),
    stableIndex: single || 'indexKey' in options,
    seal(purpose: Purpose, context: readonly unknown[], data: Buffer) {
      if (!data.length || data.length > maximum) return failed()
      const header = Buffer.concat([Buffer.from([1, active.length]), Buffer.from(active), randomBytes(12)])
      const cipher = createCipheriv('aes-256-gcm', ring.get(active)![purpose], header.subarray(-12), { authTagLength: 16 })
      cipher.setAAD(Buffer.concat([header, Buffer.from(JSON.stringify(context))]))
      return Buffer.concat([header, cipher.update(data), cipher.final(), cipher.getAuthTag()])
    },
    open(purpose: Purpose, context: readonly unknown[], data: Buffer) {
      try {
        const length = data[1]!
        const end = 14 + length
        if (data[0] !== 1 || !length || length > 48 || data.length <= end + 16 || data.length > maximum + end + 16) return failed()
        const id = data.toString('latin1', 2, length + 2)
        const key = ring.get(id)
        if (!key) return failed()
        const cipher = createDecipheriv('aes-256-gcm', key[purpose], data.subarray(end - 12, end), { authTagLength: 16 })
        cipher.setAAD(Buffer.concat([data.subarray(0, end), Buffer.from(JSON.stringify(context))]))
        cipher.setAuthTag(data.subarray(-16))
        return { id, bytes: Buffer.concat([cipher.update(data.subarray(end, -16)), cipher.final()]) }
      } catch { return failed() }
    },
  }
}
