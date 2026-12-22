import { fail } from '../errors.js'
import type { CompiledField, CompiledModel } from './schema.js'
import type { Model } from './types.js'

export function excludesEncryption(model: Model | CompiledModel, field: CompiledField) {
  return Boolean(['relationship','userReference','assetUsage','identifier','polymorphicRelationship','computed'].includes(field.type) ||
        field.relationTo || field.imageMap || field.opaqueReferences || model.path && field.name === 'slug' ||
        'manualOrderField' in model && model.manualOrderField === field.name || 'upload' in model && model.upload)
}

// Run before search, dependency validation and physical compilation. Fields here
// are newly compiled objects, never the application's shared declarations.
export function resolveEncryption(model: Model, fields: readonly CompiledField[]) {
  if (model.encrypted !== undefined && typeof model.encrypted !== 'boolean') fail('INVALID_MODEL', 'encrypted must be a boolean.')
  const paths: string[] = []
  function resolve(children: readonly CompiledField[], inherited: boolean, inside?: boolean) {
    for (const field of children) {
      const invalid = (reason: string) => fail('INVALID_FIELD', `Encryption at ${model.id}.${field.path}: ${reason}`)
      if (field.encrypted !== undefined && typeof field.encrypted !== 'boolean') invalid('encrypted must be a boolean.')
      const requested = field.encrypted ?? inherited
      if (inside !== undefined && field.encrypted !== undefined) invalid('Set encrypted on the whole JSON container.')
      if (requested && excludesEncryption(model, field))
        invalid('Structural or opaque field. Explicitly exclude it with encrypted: false or move payload into another field.')
      const group = field.type === 'group'
      if (requested) {
        if (field.content?.public) invalid('Use a separate public display field. Public SQL projections cannot decrypt this value.')
        if (field.defaultValue !== undefined) invalid('Use an initializer instead of a static default in schema metadata.')
        if (field.measurement && (field.unique || field.index)) invalid('Encrypted measurements do not support indexing.')
        const lookup = field.unique || field.index || model.indexes?.some(index => index.fields.includes(field.path))
        if (lookup && !['string','number','boolean','date'].includes(field.dataType)) invalid('Exact indexes require string, number, boolean or date storage.')
        Object.assign(field, { encrypted: true, encryptionSource: field.encrypted === undefined ? 'inherited' : 'field', ...(lookup && { exact: true }) })
        if (!group && inside === undefined) paths.push(field.path)
      }
      const container = group ? inside : requested
      const start = paths.length
      resolve(field.fields ?? [], requested, container)
      if (group && paths.length > start && (field.defaultValue !== undefined || field.content?.public))
        invalid('Remove the static group default or public projection before protecting a child.')
      resolve(field.columns ?? [], requested, container)
      for (const block of field.blocks ?? []) resolve(block.fields, requested, requested)
    }
    for (const field of children) {
      const sources = [field.source, field.defaultFrom, field.identifierFrom, ...field.dependsOn ?? []]
      if (children.some(f => f.encrypted && sources.includes(f.name)))
        fail('INVALID_FIELD', `Do not derive ${model.id}.${field.path} from protected fields.`)
    }
  }
  resolve(fields, model.encrypted ?? false)
  return paths
}
