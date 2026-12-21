import { OperationError } from 'aonida/errors'
import type { CompiledField } from '../models/schema.js'
import { loadFieldOptions, type OptionSource } from '../models/validation.js'
import type { JsonValue } from '../contracts/wire-types.js'

export function optionField(fields: readonly CompiledField[], path: string): CompiledField | undefined {
  for (const field of fields) {
    if (field.path === path && field.resolveOptions) return field
    const child = field.fields && optionField(field.fields, path)
    if (child) return child
    for (const block of field.blocks ?? []) {
      const match = optionField(block.fields, path)
      if (match) return match
    }
  }
}

/** Bind only declared scalar dependencies. Client input never supplies paths or execution context. */
export function requestedOptions(field: CompiledField, values: unknown,
  context: Omit<Parameters<OptionSource>[0], 'document' | 'parent' | 'path'>) {
  const keys = field.dependsOn ?? []
  const invalid = () => new OperationError('INVALID_OPERATION', 'Invalid option dependencies.')
  if (!field.resolveOptions || !Array.isArray(values) || values.length !== keys.length) throw invalid()
  const document: Record<string, JsonValue> = Object.create(null)
  const parent: Record<string, JsonValue> = field.path === field.name ? document : Object.create(null)
  for (const [index, path] of keys.entries()) {
    const value: unknown = values[index]
    if (!(typeof value === 'string' && value.length > 0 && value.length <= 512 ||
      typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean')) throw invalid()
    const root = path.startsWith('$root.')
    const parts = (root ? path.slice(6) : path).split('.')
    const last = parts.pop()!
    let target = root ? document : parent
    for (const part of parts) {
      target[part] ??= Object.create(null)
      target = target[part] as Record<string, JsonValue>
    }
    target[last] = value
  }
  return loadFieldOptions(field.resolveOptions, { ...context, path: field.path,
    document: Object.freeze(document), parent: Object.freeze(parent) })
}
