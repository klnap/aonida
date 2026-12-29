import type { Field, JsonValue, Model } from '../models/types.js'

type Data = Readonly<Record<string, JsonValue>>
export interface FixtureRecord {
  readonly stage?: 'draft' | 'published'
  readonly file?: FixtureFile
  readonly locale?: string
  readonly key: string
  readonly model: string
  readonly data: Data
}

/** Local bytes for an upload-model fixture. The normal media boundary validates and stores them. */
export interface FixtureFile {
  readonly filename: string
  readonly contentType: string
  readonly bytes: Uint8Array
}

export interface FixtureStep {
  readonly locale?: string
  readonly key: string
  readonly model: string
  readonly dependencies: readonly string[]
  resolve(ids: ReadonlyMap<string, string>): FixtureRecord
}

function object(value: JsonValue): value is Data {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Inspect declared defaults without executing application initializers during planning.
function canInitialize(field: Field, siblings: readonly Field[], data: Data, seen = new Set<Field>()): boolean {
  if (seen.has(field)) return false
  seen.add(field)
  if (field.defaultValue !== undefined) return true
  if (field.defaultFrom) {
    const source = siblings.find(item => item.name === field.defaultFrom)
    if (source && (Object.hasOwn(data, source.name) || canInitialize(source, siblings, data, seen))) return true
  }
  return field.type === 'group' && !!field.fields?.some(child => canInitialize(child, field.fields ?? [], {}, seen))
}

function mapData(fields: readonly Field[], data: Data, path: string, resolve: (key: string, model: string, path: string) => string): Data {
  for (const field of fields) {
    if (field.required !== true) continue
    const supplied = Object.hasOwn(data, field.name)
    if (supplied ? data[field.name] === undefined || (data[field.name] === null && !field.nullable)
      : !canInitialize(field, fields, data)) {
      throw new TypeError('Missing required fixture value at ' + path + '.' + field.name)
    }
  }
  return Object.fromEntries(Object.entries(data).map(([name, value]) => {
    const field = fields.find(item => item.name === name)
    const at = path + '.' + name
    if (!field) throw new TypeError('Unknown fixture field ' + at)
    const invalid = () => new TypeError('Invalid fixture value at ' + at)
    if (value === null) return [name, null]
    if (field.type === 'group') {
      if (!object(value) || !field.fields) throw invalid()
      return [name, mapData(field.fields, value, at, resolve)]
    }
    if (field.type === 'array') {
      const children = field.fields
      if (!children) throw invalid()
      if (!Array.isArray(value)) throw invalid()
      return [name, value.map((row: JsonValue, index) => {
        if (!object(row)) throw invalid()
        return mapData(children, row, at + '[' + index + ']', resolve)
      })]
    }
    if (field.type !== 'relationship' && field.type !== 'polymorphicRelationship') return [name, structuredClone(value)]
    const link = (target: JsonValue) => {
      if (field.type === 'relationship') {
        if (typeof target !== 'string' || !field.relationTo) throw invalid()
        return resolve(target, field.relationTo, at)
      }
      if (!object(target) || typeof target.model !== 'string' || typeof target.id !== 'string' || !('targets' in field) || !field.targets?.includes(target.model)) throw invalid()
      return { model: target.model, id: resolve(target.id, target.model, at) }
    }
    if (!field.hasMany) return [name, link(value)]
    if (!Array.isArray(value)) throw invalid()
    return [name, value.map(link)]
  }))
}

/** Resolve logical references before opening a test application. */
export function planFixtures(definitions: ReadonlyMap<string, Model>, records: readonly FixtureRecord[]): readonly FixtureStep[] {
  const rows = new Map<string, FixtureRecord>()
  for (const row of records) {
    if (!row.key.trim() || rows.has(row.key)) throw new TypeError('Missing or duplicate fixture key ' + row.key)
    if (!definitions.has(row.model)) throw new TypeError('Unknown fixture model ' + row.model)
    rows.set(row.key, structuredClone(row))
  }
  const steps = new Map<string, FixtureStep>()
  const pending = new Map<string, Set<string>>()
  const dependents = new Map<string, string[]>()
  for (const { key, model, data, locale, stage, file } of rows.values()) {
    if (file !== undefined) {
      const definition = definitions.get(model)!
      if (file === null || typeof file !== 'object' || !('upload' in definition) || !definition.upload || !(file.bytes instanceof Uint8Array) ||
          typeof file.filename !== 'string' || !file.filename.trim() || typeof file.contentType !== 'string' || !file.contentType.trim() ||
          locale !== undefined || stage !== undefined)
        throw new TypeError('Invalid fixture file at ' + key + '.file')
    }
    if (stage !== undefined) {
      const lifecycle = definitions.get(model)!.lifecycle
      if ((stage !== 'draft' && stage !== 'published') || !lifecycle?.drafts ||
          (stage === 'published' && lifecycle.actions?.publish === false))
        throw new TypeError('Unavailable fixture stage at ' + key + '.stage')
    }
    if (locale !== undefined && (typeof locale !== 'string' || !locale.trim()))
      throw new TypeError('Expected a locale at ' + key)
    const fields = definitions.get(model)!.fields
    const dependencies = new Set<string>()
    mapData(fields, data, key, (target, expected, path) => {
      if (rows.get(target)?.model !== expected) throw new TypeError('Unresolved ' + expected + ' fixture at ' + path + ': ' + target)
      dependencies.add(target)
      return target
    })
    for (const target of dependencies) {
      const list = dependents.get(target) ?? []
      list.push(key)
      dependents.set(target, list)
    }
    pending.set(key, dependencies)
    steps.set(key, {
      key, model, ...(locale !== undefined && { locale }), dependencies: [...dependencies],
      resolve(ids) {
        return { key, model, ...(stage !== undefined && { stage }), ...(locale !== undefined && { locale }), ...(file !== undefined && { file: structuredClone(file) }), data: mapData(fields, data, key, (target, _expected, path) => {
          const id = ids.get(target)
          if (!id) throw new TypeError('Missing saved ID at ' + path + ': ' + target)
          return id
        }) }
      },
    })
  }
  const ordered = [...steps.values()].filter(step => !step.dependencies.length)
  for (const step of ordered) {
    pending.delete(step.key)
    for (const next of dependents.get(step.key) ?? []) {
      const remaining = pending.get(next)!
      remaining.delete(step.key)
      if (!remaining.size) ordered.push(steps.get(next)!)
    }
  }
  if (pending.size) {
    const chain = new Set<string>()
    let key = pending.keys().next().value!
    while (!chain.has(key)) {
      chain.add(key)
      key = pending.get(key)!.values().next().value!
    }
    throw new TypeError('Cyclic fixture references: ' + [...chain, key].join(' -> '))
  }
  return ordered
}
