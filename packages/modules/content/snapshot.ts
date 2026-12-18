import { isDeepStrictEqual } from 'node:util'
import { OperationError } from 'aonida/errors'
import type { JsonValue } from 'aonida/models'
import type { CompiledField } from 'aonida/models/schema'
import { fieldRecord } from './localization.js'

type Snapshot = Readonly<Record<string, JsonValue>>

/** All three inputs describe the same locale. The caller must lock current before merging. */
export function mergePublication(fields: readonly CompiledField[], base: Snapshot, draft: Snapshot, current: Snapshot): Snapshot {
  const result: Record<string, JsonValue> = {}
  for (const field of fields) {
    if (field.type === 'computed' || field.type === 'generated') continue
    const key = field.name
    const before = base[key]
    const proposed = draft[key]
    const live = current[key]
    let value: JsonValue | undefined
    if (isDeepStrictEqual(before, proposed)) value = live
    else if (isDeepStrictEqual(before, live) || isDeepStrictEqual(proposed, live)) value = proposed
    else if (field.type === 'group' && proposed != null && live != null) {
      value = mergePublication(field.fields ?? [], fieldRecord(before), fieldRecord(proposed), fieldRecord(live))
    } else {
      throw new OperationError('CONCURRENCY_CONFLICT', 'A field changed after this draft was started. Review the current document before publication.')
    }
    if (value !== undefined) result[key] = structuredClone(value)
  }
  return result
}
