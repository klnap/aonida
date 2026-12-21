import { OperationError } from 'aonida/errors'
import type { CompiledField, CompiledModel } from 'aonida/models/schema'
import type { LocalDocument, RecordActivityInput } from './types.js'
import { equalContent } from './diff.js'

// A capability belongs to a single framework-created call object. Never copy it
// into the operation context passed to hooks, jobs, or other document calls.
const writes = new WeakMap<object, { name: string; fields: Set<string>; role: boolean; active(): boolean }>()

export function bindControlledWrite(input: object, name: string, fields: string[], active: () => boolean, role: boolean) {
  writes.set(input, { name, fields: new Set(fields), active, role })
}

function initial(field: CompiledField, value: unknown): boolean {
  if (field.defaultValue !== undefined) return equalContent(field.defaultValue, value)
  if (value == null) return true
  if (Array.isArray(value)) return value.length === 0 && (field.type === 'array' || field.type === 'blocks' || !!field.hasMany)
  if (field.type !== 'group' || typeof value !== 'object') return false
  return Object.entries(value).every(([key, child]) => {
    const nested = field.fields?.find(item => item.name === key)
    return !!nested && initial(nested, child)
  })
}

export function enforceControlledWrite(model: CompiledModel, input: object, before: LocalDocument | null, after: LocalDocument, creatingLocale: boolean) {
  const grant = writes.get(input)
  const limited = grant?.role && grant.fields.size > 0 && [...grant.fields].every(name =>
    model.fields.find(field => field.name === name)?.writeOperations?.includes(grant.name))
  for (const field of model.fields) {
    // The operation-only permission cannot authorize a hook to change a sibling.
    if (limited && before && !grant.fields.has(field.name) && field.type !== 'generated' &&
        !equalContent(before[field.name], after[field.name]))
      throw new OperationError('RECORD_ACCESS_DENIED', 'A controlled update changed another field.')
    if (!field.writeOperations) continue
    const next = after[field.name]
    const creating = !before || creatingLocale && field.localized
    if (creating ? initial(field, next) : equalContent(before[field.name], next)) continue
    if (!grant || !grant.active() || !grant.fields.has(field.name) || !field.writeOperations.includes(grant.name))
      throw new OperationError('RECORD_ACCESS_DENIED', 'This change requires a designated business operation.')
  }
}

// Only the host may mint entries in the reserved history namespace.
const history = new WeakSet<RecordActivityInput>()
export function businessActivity(entry: RecordActivityInput) {
  history.add(entry)
  return entry
}
export function isBusinessActivity(entry: RecordActivityInput) {
  return history.has(entry)
}
