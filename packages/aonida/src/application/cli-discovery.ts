import type { CompiledField } from '../models/schema.js'
import type { Module } from '../models/types.js'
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

const operationLimit = 32

/** Return a bounded, data-only view of installed module operations. */
export function inspectOperations(modules: readonly Module[], query: { module?: string; operation?: string }) {
  const active = new Set(modules.filter(module => module.enabled !== false).map(module => module.name))
  const selected = query.module ? modules.find(module => module.name === query.module) : undefined
  if (query.module && !selected) return { status: 'unknown', complete: true, module: query.module, operations: [] }
  if (selected?.enabled === false) return { status: 'disabled', complete: true, module: selected.name, operations: [] }

  const candidates = modules.filter(module => module.enabled !== false && (!query.module || module.name === query.module))
    .flatMap(module => (module.operations ?? []).filter(operation => !query.operation || operation.name === query.operation)
      .map(operation => ({ module, operation })))
  if (query.operation && candidates.length === 0) return { status: 'unknown', complete: true, ...(query.module ? { module: query.module } : {}), operation: query.operation, operations: [] }
  if (query.operation && candidates.length > 1) {
    const complete = candidates.length <= operationLimit
    return {
      status: 'ambiguous', complete, operation: query.operation, total: candidates.length,
      candidates: candidates.slice(0, operationLimit).map(({ module, operation }) => ({ module: module.name, operation: operation.name })),
    }
  }

  const total = candidates.length
  const complete = total <= operationLimit
  const operations = candidates.slice(0, operationLimit).map(({ module, operation }) => {
    const required = [...module.modules?.required ?? []].sort()
    const optional = [...module.modules?.optional ?? []].sort()
    const missing = required.filter(name => !active.has(name))
    return {
      module: module.name,
      name: operation.name,
      kind: operation.kind,
      input: describeParser(operation.input, 'input'),
      output: describeParser(operation.output, 'output') ?? { type: 'opaque' },
      dependencies: { status: missing.length ? 'incomplete' : 'registered', required, optional,
        missing, missingOptional: optional.filter(name => !active.has(name)), activeOptional: optional.filter(name => active.has(name)), },
      status: missing.length ? 'incomplete' : 'found',
    }
  })
  const found = operations[0]
  if (query.operation && found && found.status === 'found' &&
      ((found.input as { type?: string } | null)?.type === 'opaque' || (found.output as { type?: string } | null)?.type === 'opaque')) {
    found.status = 'opaque'
  }
  const result = {
    status: !complete || operations.some(operation => operation.dependencies.status === 'incomplete') ? 'incomplete' :
      query.operation ? operations[0]?.status ?? 'unknown' : 'registered',
    complete,
    ...(query.module ? { module: query.module } : {}),
    ...(query.operation ? { operation: query.operation } : {}),
    nextCheck: operations.some(operation => operation.dependencies.status === 'incomplete') ? 'aonida config:validate --json' : 'aonida doctor --json',
    total,
    operations: complete ? operations : [],
  }
  return result
}
