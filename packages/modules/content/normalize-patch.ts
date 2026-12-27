import { ValidationError } from 'aonida/errors'
import type { CompiledField } from 'aonida/models/schema'
import type { JsonValue } from 'aonida/models'

type Data = Record<string, JsonValue>
const record = (value: JsonValue | undefined): value is Data =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const active = new WeakMap<readonly CompiledField[], readonly CompiledField[]>()

function normalizers(fields: readonly CompiledField[]): readonly CompiledField[] {
  const cached = active.get(fields)
  if (cached) return cached
  const result = fields.filter(field => field.nullable === false || field.normalize ||
    field.fields && normalizers(field.fields).length ||
    field.blocks?.some(block => normalizers(block.fields).length))
  active.set(fields, result)
  return result
}

/** Only submitted values enter this pass. Never traverse the merged document or a revision. */
export function normalizePatch(fields: readonly CompiledField[], input: Data, path = 'document'): Data {
  const configured = normalizers(fields)
  if (!configured.length) return input
  const output = { ...input }
  for (const field of configured) {
    if (!Object.hasOwn(input, field.name)) continue
    const value = input[field.name]
    const key = path + '.' + field.name
    if (value === null && field.nullable === false)
      throw new ValidationError('Omit this field or supply a non-null value.', { validation: { path: key, reason: 'invalid' } })
    if (field.normalize && typeof value === 'string') {
      try {
        const normalized = field.normalize(value)
        if (typeof normalized !== 'string') throw new TypeError()
        output[field.name] = normalized
      } catch {
        throw new ValidationError('Text normalization failed.', {
          validation: { path: key, reason: 'invalid' },
        })
      }
    } else if (field.type === 'group' && field.fields && record(value)) {
      output[field.name] = normalizePatch(field.fields, value, key)
    } else if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
      output[field.name] = value.map((row: JsonValue, index: number) => {
        if (!record(row)) return row
        const children = field.type === 'array' ? field.fields : field.blocks?.find(block => block.id === row.type)?.fields
        return children ? normalizePatch(children, row, key + '[' + index + ']') : row
      })
    }
  }
  return output
}
