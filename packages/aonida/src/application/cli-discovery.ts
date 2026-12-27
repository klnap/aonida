import type { CompiledField } from '../models/schema.js'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export async function installedVersion() {
  let directory = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 8; depth++) {
    try {
      const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
      if (pkg.name === 'aonida' && typeof pkg.version === 'string') return pkg.version
    } catch { /* Continue from the compiled package to its manifest. */ }
    directory = dirname(directory)
  }
  return null
}

export function fieldCatalog(fields: readonly CompiledField[]): object[] {
  return fields.map(field => ({
    name: field.name, type: field.type, required: field.required, ...(field.nullable !== undefined && { nullable: field.nullable }), localized: field.localized,
    ...(field.relationTo ? { relationTo: field.relationTo } : {}),
    ...(field.targets ? { targets: field.targets } : {}),
    ...(field.hasMany ? { hasMany: true } : {}),
    ...(field.fields ? { fields: fieldCatalog(field.fields) } : {}),
    ...(field.columns ? { columns: fieldCatalog(field.columns) } : {}),
    ...(field.blocks ? { blocks: field.blocks.map(block => ({ id: block.id, fields: fieldCatalog(block.fields) })) } : {}),
  }))
}

// Project the public structure only. Defaults, enum values, examples and descriptions may contain data.
export function describeParser(parser: unknown, io: 'input' | 'output') {
  if (!parser) return null
  const opaque = { type: 'opaque' }
  if (typeof parser !== 'object' || !('toJSONSchema' in parser) || typeof parser.toJSONSchema !== 'function') return opaque
  let remaining = 128
  function shape(value: unknown, depth: number): object {
    if (!value || typeof value !== 'object' || depth > 6 || --remaining < 0) return opaque
    const { type, properties, required, items } = value as Record<string, unknown>
    if (typeof type !== 'string' || !['object','array','number','integer','string','boolean','null'].includes(type)) return opaque
    if (type === 'array') return { type, items: shape(items, depth + 1) }
    if (type !== 'object' || !properties || typeof properties !== 'object') return { type }
    const names = Object.keys(properties)
    if (names.length > remaining || names.some(name => !/^[\w-]{1,80}$/.test(name))) return opaque
    return { type, properties: Object.fromEntries(names.map(name => [name, shape(Reflect.get(properties, name), depth + 1)])),
      required: names.filter(name => Array.isArray(required) && required.includes(name)) }
  }
  try { return shape(parser.toJSONSchema({ io, unrepresentable: 'any' }), 0) }
  catch { return opaque }
}
