import { isDeepStrictEqual } from 'node:util'
import { OperationError } from '../errors.js'
import type { AppContext, Operation } from './instance.js'
import type { Protection } from '../encryption.js'
import type { DatabaseTransaction } from '../database/types.js'

function json(value: unknown, limit: number, output: boolean) {
  try {
    const encoded = JSON.stringify(value)
    if (encoded && Buffer.byteLength(encoded) <= limit && isDeepStrictEqual(JSON.parse(encoded), value)) return encoded
  } catch { /* Never interpolate untrusted values. */ }
  throw new OperationError(output ? 'INVALID_OPERATION_OUTPUT' : 'VALIDATION_FAILED', 'Expected bounded JSON data.')
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a],[b]) => a < b ? -1 : 1).map(([k,v]) => [k,sorted(v)]))
  return value
}

export async function executeBusinessOperation(
  operation: Operation<unknown, unknown>, ctx: AppContext, owner: string | undefined, input: unknown,
  key: string | undefined, protection: Protection | undefined, receipts: DatabaseTransaction['receipts'],
  session: string | undefined, invoke: () => Promise<unknown>,
) {
  if (!operation.idempotent) {
    if (key !== undefined) throw new OperationError('VALIDATION_FAILED', 'This operation does not accept idempotency keys.')
    const result = await invoke()
    if (operation.management) json(result, 65536, true)
    return result
  }
  if (ctx.actor.type === 'user' && !session) throw new OperationError('RECORD_ACCESS_DENIED', 'A verified session is required.')
  if (!owner || !receipts || !protection || !operation.authorizeReplay || !operation.output)
    throw new OperationError('INVALID_CONFIG', 'Idempotency requires registration, encrypted PostgreSQL receipts and replay authorization.')
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{16,128}$/.test(key))
    throw new OperationError('VALIDATION_FAILED', 'Supply a stable idempotency key.')
  json(input, 1048576, false)
  const { actor } = ctx
  const id = protection.digest(['operation.intent',owner,operation.name,actor.type,actor.id,session], key)
  const fingerprint = protection.digest(['operation.request',id,operation.revision,ctx.locale], sorted(input))
  const grants = protection.digest(['operation.authority',id], sorted(actor.type === 'user' ? { ...actor, permissions: [...actor.permissions].sort(), roles: [...(actor.roles ?? [])].sort() } : actor))
  const context = ['operation.result',id]
  const stored = await receipts.acquire(id)
  if (stored) {
    const prior = JSON.parse(protection.open('receipt', context, stored).bytes.toString())
    if (prior.fingerprint !== fingerprint) throw new OperationError('IDEMPOTENCY_CONFLICT', 'This key belongs to a different request.')
    if (prior.grants !== grants || !await operation.authorizeReplay({ input, actor, documents: { findById: ctx.documents.findById }, result: structuredClone(prior.result) }))
      throw new OperationError('RECORD_ACCESS_DENIED', 'This result is no longer available.')
    const parsed = await operation.output.safeParseAsync(prior.result)
    if (!parsed.success || !isDeepStrictEqual(parsed.data, prior.result)) throw new OperationError('INVALID_OPERATION_OUTPUT', 'Stored output contract changed.')
    return parsed.data
  }
  const result = await invoke()
  json(result, 65536, true)
  const payload = protection.seal('receipt', context, Buffer.from(JSON.stringify({ fingerprint, grants, result })))
  await receipts.complete(id, payload)
  return result
}
