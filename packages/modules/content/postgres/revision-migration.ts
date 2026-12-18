import type { CompiledField } from 'aonida/models/schema'
import type { JsonValue } from 'aonida/models'

type Values = Readonly<Record<string, JsonValue>>
interface LegacyRevision {
  readonly id: string
  readonly document_id: string
  readonly version: number
  readonly operation: string
  readonly operation_id: string | null
  readonly scope: string
  readonly locale: string | null
  readonly snapshot: Values
}

function record(value: unknown): value is Values {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Only groups may span storage scopes. Array rows, blocks, rich text and ordered
// relationships are atomic values. Never flatten or recursively resolve them.
function combine(fields: readonly CompiledField[], shared: Values, localized: Values): Values {
  if (!record(shared) || !record(localized)) throw new Error('Invalid legacy snapshot')
  const entries = new Set([...Object.keys(shared), ...Object.keys(localized)])
  return Object.fromEntries([...entries].map(key => {
    const field = fields.find(candidate => candidate.name === key)
    if (!field) throw new Error('Historical field definition required')
    const left = Object.hasOwn(shared, key)
    const right = Object.hasOwn(localized, key)
    if (field.type === 'group') {
      const a = left ? shared[key] : {}
      const b = right ? localized[key] : {}
      if (!record(a) || !record(b)) throw new Error('Ambiguous historical group')
      return [key, combine(field.fields ?? [], a, b)]
    }
    if (left === right || field.localized !== right) throw new Error('Historical field ownership mismatch')
    return [key, structuredClone(right ? localized[key]! : shared[key]!)]
  }))
}

/** Convert one complete version batch within a single owner and model.
 * Fail closed before any source row can be removed. Both legacy IDs must
 * remain addressable by checkpoint and operation records during cutover.
 */
export function convertRevisionBatch(fields: readonly CompiledField[], rows: readonly LegacyRevision[]) {
  const first = rows[0]
  if (!first || first.operation === 'unpublish' || rows.some(row =>
    row.document_id !== first.document_id || row.version !== first.version ||
    row.operation !== first.operation || row.operation_id !== first.operation_id)) {
    throw new Error('No consistent historical content for this version')
  }
  if (rows.length === 1 && first.scope === 'document' && first.locale === null) {
    return { id: first.id, locale: null, sourceIds: [first.id], snapshot: combine(fields, first.snapshot, {}) }
  }
  const shared = rows.find(row => row.scope === 'shared' && row.locale === null)
  const local = rows.find(row => row.scope === 'locale' && row.locale)
  if (rows.length !== 2 || !shared || !local || shared.id === local.id) {
    throw new Error('Incomplete or ambiguous legacy revision')
  }
  return { id: local.id, locale: local.locale, sourceIds: [local.id, shared.id],
    snapshot: combine(fields, shared.snapshot, local.snapshot) }
}

/** Only createLocale is proven here to write localized data alone. Carry
 * forward the original shared creation payload across an uninterrupted run
 * of those operations. Publication and unpublish are not interchangeable
 * with the working version and cannot supply missing draft values. */
export function convertInitialTranslations(fields: readonly CompiledField[], batches: readonly (readonly LegacyRevision[])[]) {
  const initial = batches[0] ?? []
  const created = convertRevisionBatch(fields, initial)
  const shared = initial.find(row => row.scope === 'shared')
  if (!shared || shared.version !== 1 || shared.operation !== 'create' || !created.locale) {
    throw new Error('Missing initial shared state')
  }
  const locales = new Set([created.locale])
  const ids = new Set(created.sourceIds)
  const result = [created]
  for (const [index, batch] of batches.slice(1).entries()) {
    const row = batch[0]
    if (batch.length !== 1 || !row || row.document_id !== shared.document_id ||
      row.version !== index + 2 || row.operation !== 'createLocale' ||
      row.scope !== 'locale' || !row.locale || locales.has(row.locale) || ids.has(row.id)) {
      throw new Error('Unproven translation history')
    }
    ids.add(row.id)
    locales.add(row.locale)
    result.push({ id: row.id, locale: row.locale, sourceIds: [row.id],
      snapshot: combine(fields, shared.snapshot, row.snapshot) })
  }
  return result
}
