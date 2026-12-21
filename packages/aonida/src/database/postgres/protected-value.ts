import { OperationError } from '../../errors.js'
import type { JsonValue } from '../../models/types.js'
import type { PhysicalColumn, PostgresModelSchema } from './schema.js'

function malformed(): never { throw new OperationError('DATABASE_OPERATION_ERROR', 'Invalid protected storage. Check encryption migration and keys.') }

function canonical(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a],[b]) => a < b ? -1 : 1)
    .map(([key, child]) => [key, canonical(child)]))
  return value
}

export function exactToken(model: PostgresModelSchema, column: PhysicalColumn, value: unknown) {
  if (!column.indexed) return malformed()
  return Buffer.from(model.protection!.digest(['exact', model.document.name, column.fieldPath], value), 'base64url')
}

function context(model: PostgresModelSchema, column: PhysicalColumn, document: string, locale?: string) {
  return [model.document.name, column.fieldPath, document, locale ?? null]
}

export function sealField(model: PostgresModelSchema, column: PhysicalColumn, document: string, locale: string | undefined, value: JsonValue) {
  if (column.lookup) return exactToken(model, column, value)
  const aad = context(model, column, document, locale)
  const keys = model.protection!
  const tag = column.indexed ? exactToken(model, column, value) : model.model.publishing
    ? Buffer.from(keys.digest(['comparison', ...aad], canonical(value)), 'base64url') : Buffer.alloc(0)
  return Buffer.concat([tag, keys.seal('field', [...aad, tag.toString('hex')], Buffer.from(JSON.stringify(value)))])
}

export function openField(model: PostgresModelSchema, column: PhysicalColumn, document: string, locale: string | undefined, raw: unknown) {
  const bytes = Buffer.isBuffer(raw) ? raw : typeof raw === 'string' && raw.length <= 33554656 && raw.length % 2 === 0 &&
    /^\\x[\da-f]+$/.test(raw) ? Buffer.from(raw.slice(2), 'hex') : malformed()
  const size = column.indexed || model.model.publishing ? 32 : 0
  const tag = bytes.subarray(0, size)
  const aad = context(model, column, document, locale)
  const result = model.protection!.open('field', [...aad, tag.toString('hex')], bytes.subarray(size))
  const value = JSON.parse(result.bytes.toString()) as JsonValue
  if (column.indexed && !tag.equals(exactToken(model, column, value)) ||
    !column.indexed && size && tag.toString('base64url') !== model.protection!.digest(['comparison', ...aad], canonical(value))) return malformed()
  return { value, id: result.id }
}

export function transformSnapshot(model: PostgresModelSchema, document: string, locale: string | undefined,
  raw: unknown, mode: 'seal' | 'open' | 'rotate', visit?: (id: string) => void) {
  if (!raw || !model.model.encryptedPaths) return raw
  const snapshot = structuredClone(raw)
  for (const table of [model.document, model.localized]) for (const column of table?.columns ?? []) {
    if (!column.encrypted) continue
    const path = column.fieldPath!
    let target: unknown = snapshot
    for (const part of path.slice(0, -1)) target = target && (target as Record<string, unknown>)[part]
    if (!target || typeof target !== 'object') continue
    const object = target as Record<string, JsonValue>
    const key = path.at(-1)!
    let value = object[key]
    if (value == null) continue
    const language = table === model.localized ? locale : undefined
    if (mode !== 'seal') {
      const opened = openField(model, column, document, language, value)
      visit?.(opened.id)
      if (mode === 'rotate' && opened.id === model.protection!.active) continue
      value = opened.value
    }
    object[key] = mode === 'open' ? value : '\\x' + sealField(model, column, document, language, value).toString('hex')
  }
  return snapshot
}
