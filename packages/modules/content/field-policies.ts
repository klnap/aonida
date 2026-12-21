import { ValidationError } from 'aonida/errors'
import type { CompiledField } from 'aonida/models/schema'
import type { JsonValue } from 'aonida/models'
import { isJsonValue } from 'aonida/models/registry'
import { equalContent } from './diff.js'
import type { OperationContext } from './types.js'

type Data = Record<string, JsonValue>
const record = (value: JsonValue | undefined): value is Data =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

interface Initialization {
  readonly model: string
  readonly locale: string | undefined
  readonly actor: OperationContext['actor']
  readonly localizedOnly: boolean
}

const defaults = new WeakMap<readonly CompiledField[], readonly CompiledField[]>()
const locked = new WeakMap<readonly CompiledField[], readonly CompiledField[]>()
function plan(fields: readonly CompiledField[], cache: typeof defaults): readonly CompiledField[] {
  const cached = cache.get(fields)
  if (cached) return cached
  const active = fields.filter(field =>
    (cache === defaults ? field.initialize || field.defaultFrom || field.defaultValue !== undefined : field.immutable) ||
    field.fields && plan(field.fields, cache).length ||
    field.blocks?.some(block => plan(block.fields, cache).length))
  cache.set(fields, active)
  return active
}

/** Resolve each sibling dependency once before normalizing the create payload. */
export function initializeFields(fields: readonly CompiledField[], input: Data, context: Initialization): Data {
  const active = plan(fields, defaults)
  if (!active.length) return input
  const output = { ...input }
  const byName = new Map(active.map(field => [field.name, field]))
  function resolve(field: CompiledField): JsonValue | undefined {
    if (!byName.delete(field.name)) return output[field.name]
    const group = field.type === 'group'
    if (context.localizedOnly && !group && !field.localized || !context.locale && field.localized && !group) return
    let value = output[field.name]
    const supplied = Object.hasOwn(input, field.name)
    if (!supplied) {
      if (field.defaultFrom) {
        const source = byName.get(field.defaultFrom)
        value = source ? resolve(source) : output[field.defaultFrom]
      }
      if (value === undefined && field.initialize) {
        try {
          value = field.initialize({ model: context.model, locale: context.locale, path: field.path,
            actor: { type: context.actor?.type ?? 'unknown', id: context.actor?.id ?? null } })
          if (value !== undefined && !isJsonValue(value)) throw new TypeError()
        } catch {
          throw new ValidationError('Invalid dynamic default.', { validation: { path: 'document.' + field.path, reason: 'invalid' } })
        }
      }
      if (value === undefined) value = field.defaultValue
      if (value !== undefined) value = structuredClone(value)
    }
    if (group && field.fields && (value === undefined || record(value))) {
      const nested = initializeFields(field.fields, value ?? {}, context)
      if (value !== undefined || Object.keys(nested).length) value = nested
    } else if (Array.isArray(value) && (field.type === 'array' || field.type === 'blocks')) {
      value = value.map((row: JsonValue) => {
        if (!record(row)) return row
        const children = field.type === 'array' ? field.fields : field.blocks?.find(block => block.id === row.type)?.fields
        return children ? initializeFields(children, row, context) : row
      })
    }
    if (value !== undefined) output[field.name] = value
    return value
  }
  for (const field of active) resolve(field)
  return output
}

export function assertImmutable(fields: readonly CompiledField[], previous: Readonly<Data>, next: Readonly<Data>, prefix = 'document'): void {
  for (const field of plan(fields, locked)) {
    const before = previous[field.name]
    if (before == null) continue
    const after = next[field.name]
    const path = prefix + '.' + field.name
    if (field.immutable && !equalContent(before, after)) {
      throw new ValidationError('An assigned immutable field cannot be changed.', { validation: { path, reason: 'invalid' } })
    }
    if (field.type === 'group' && field.fields && record(before)) {
      assertImmutable(field.fields, before, record(after) ? after : {}, path)
    } else if (Array.isArray(before) && (field.type === 'array' || field.type === 'blocks')) {
      const rows = new Map<string, Data>()
      if (Array.isArray(after)) for (const row of after) if (record(row) && typeof row.id === 'string') rows.set(row.id, row)
      for (const [index, row] of before.entries()) {
        if (!record(row)) continue
        const children = field.type === 'array' ? field.fields : field.blocks?.find(block => block.id === row.type)?.fields
        const current = typeof row.id === 'string' ? rows.get(row.id) : undefined
        if (children) assertImmutable(children, row, current && (field.type !== 'blocks' || row.type === current.type) ? current : {}, path + '[' + index + ']')
      }
    }
  }
}
