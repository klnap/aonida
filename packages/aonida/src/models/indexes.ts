import { fail } from '../errors.js'
import type { CompiledField } from './schema.js'
import type { ModelIndex } from './types.js'

export interface CompiledIndex extends ModelIndex {
  readonly localized: boolean
}

export function compileIndexes(model: string, fields: readonly CompiledField[], indexes: readonly ModelIndex[] = [], clocks?: import("./defaults.js").Clocks): CompiledIndex[] {
  const available = new Map<string, CompiledField>()
  const result: CompiledIndex[] = []
  const seen = new Set<string>()
  const invalid = (message: string): never => fail('INVALID_FIELD', `Index on "${model}": ${message}`)
  function collect(children: readonly CompiledField[], nested: boolean) {
    for (const field of children) {
      const scalar = !nested && field.type !== 'computed' && !field.relationTo &&
        (field.type === 'measurement' || ['string', 'number', 'bigInteger', 'decimal', 'boolean', 'date', 'datetime'].includes(field.dataType))
      if (scalar) available.set(field.path, field)
      if (field.index) {
        if (!scalar) invalid(`"${field.path}" needs an independently stored scalar column.`)
        if (!field.unique) result.push({ fields: [field.path], localized: field.localized })
      }
      if (field.fields) collect(field.fields, nested || field.type !== 'group')
      for (const block of field.blocks ?? []) collect(block.fields, true)
    }
  }
  collect(fields, false)
  if (!Array.isArray(indexes)) invalid('Expected an array.')
  for (const index of indexes) {
    if (!index || typeof index !== 'object' || Object.keys(index).some(key => !['fields', 'where', 'unique'].includes(key)) ||
        !Array.isArray(index.fields) || !index.fields.length || index.fields.length > 32 ||
        new Set(index.fields).size !== index.fields.length ||
        index.unique !== undefined && typeof index.unique !== 'boolean') invalid('Expected distinct fields and optional boolean unique.')
    const { fields: paths, where } = index
    if (where !== undefined && (!where || typeof where !== 'object' || typeof where.exists !== 'boolean' ||
        typeof where.field !== 'string' || Object.keys(where).some(key => key !== 'field' && key !== 'exists')))
      invalid('Partial indexes require a field and boolean exists.')
    let localized: boolean | undefined
    for (const path of where ? [...paths, where.field] : paths) {
      const field = available.get(path)
      if (!field && !(path === 'createdAt' && clocks?.createdAt !== false || path === 'updatedAt' && clocks?.updatedAt !== false)) invalid(`Unknown or unsupported scalar path "${path}".`)
      const scope = field?.localized ?? false
      if (localized !== undefined && localized !== scope) invalid('All keys and predicates must share one physical table.')
      localized = scope
    }
    if (localized && paths.length > 31) invalid('Localized indexes reserve a key for locale.')
    const signature = JSON.stringify([paths, !!index.unique, where?.field, where?.exists])
    if (seen.has(signature)) invalid('Duplicate ordered keys and predicate.')
    seen.add(signature)
    if (!where && paths.length === 1) {
      const field = available.get(paths[0]!)
      if (field?.unique || field?.index && !index.unique) continue
      if (field?.index) result.splice(result.findIndex(item => item.fields.length === 1 && item.fields[0] === field.path && !item.where), 1)
    }
    result.push({ fields: [...paths], localized: Boolean(localized), ...(index.unique ? { unique: true } : {}),
      ...(where ? { where: { field: where.field, exists: where.exists } } : {}) })
  }
  return result
}
