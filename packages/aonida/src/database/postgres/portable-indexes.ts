import { constraintName, physicalIdentifier, type PostgresSchema } from './schema.js'

// Freeze the naming inputs in the migration. Replaying a baseline must not
// depend on the latest model definition or the author's encryption material.
type Column = string | { exact: string }
type Identifier = { exact: string } | {
  table: string
  unique: boolean
  columns: Column[]
  predicate?: { exists: boolean; column: Column }
}

function resolve(identifier: Identifier, key: string): string {
  const column = (value: Column) => typeof value === 'string' ? value : physicalIdentifier(value.exact + '_' + key)
  if ('exact' in identifier) return column(identifier)
  const parts = identifier.columns.map(column).map(name => name.length + '_' + name)
  if (identifier.predicate) parts.push(identifier.predicate.exists ? 'present' : 'absent', column(identifier.predicate.column))
  return constraintName(identifier.unique ? 'uqf' : 'ixf', identifier.table, ...parts)
}

// Only replace whole quoted identifiers in generated DDL, never data literals.
const tokens = /'(?:''|[^'])*'|"((?:""|[^"])*)"/g
export function portableIndexes(schema: PostgresSchema, statements: readonly string[]) {
  const names = new Map<string, Identifier>()
  for (const model of schema.models) {
    const key = model.model.indexKeyId
    if (!key) continue
    for (const table of [model.document, model.localized]) {
      if (!table) continue
      const columns = new Map<string, { exact: string }>()
      for (const field of table.columns) if (field.lookup) {
        const base = physicalIdentifier(field.fieldPath!.map(physicalIdentifier).join('_'))
        const value = { exact: physicalIdentifier(base + '_exact') }
        if (resolve(value, key) !== field.name) throw Error('Unrecognized exact lookup column.')
        columns.set(field.name, value)
        names.set(field.name, value)
      }
      const column = (name: string) => columns.get(name) ?? name
      for (const index of table.indexes ?? []) {
        const predicate = index.where?.split('"')[1]
        if (!index.properties.some(name => columns.has(name)) && !(predicate && columns.has(predicate))) continue
        const value = { table: table.name, unique: index.unique, columns: index.properties.map(column),
          ...(predicate && { predicate: { exists: index.where!.includes('NOT NULL'), column: column(predicate) } }) }
        if (resolve(value, key) !== index.name) throw Error('Unrecognized exact lookup constraint.')
        names.set(index.name, value)
      }
    }
  }
  const bindings: Identifier[] = []
  const used = new Map<string, number>()
  const sql = statements.map(statement => statement.replace(tokens, (token, name?: string) => {
    const value = name && names.get(name)
    if (!name || !value) return token
    if (!used.has(name)) used.set(name, bindings.push(value) - 1)
    return '"@exact:' + used.get(name) + '"'
  }))
  return { bindings, sql }
}

export function bindIndexes(statement: string, bindings: Identifier[], key?: string) {
  if (!key || !/^[0-9a-f]{24}$/.test(key)) throw Error('Apply encrypted migrations with the registered App encryption configuration.')
  return statement.replace(tokens, (token, name?: string) => {
    if (!name?.startsWith('@exact:')) return token
    const slot = name.slice(7)
    const binding = /^(0|[1-9][0-9]*)$/.test(slot) && bindings[Number(slot)]
    if (!binding) throw Error('Invalid exact lookup binding.')
    const id = resolve(binding, key)
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(id)) throw Error('Invalid exact lookup identifier.')
    return '"' + id + '"'
  })
}
