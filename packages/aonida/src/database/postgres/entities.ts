import { recordTable } from './reference-pairs.js'
import { EntitySchema } from '@mikro-orm/postgresql'
import { constraintName, physicalIdentifier } from './schema.js'
import type { PhysicalColumn, PhysicalTable, PostgresSchema } from './schema.js'

/**
 * MikroORM metadata for the tables a model compiles to (documents, locales, revisions and relation
 * tables). It exists so schema differences can be computed and reviewed as migrations; runtime persistence never
 * hydrates these entities. Framework-owned tables (comments, trash, locale registry, outbox, search, authentication)
 * are changed only by hand-written migrations and are not described here.
 *
 * Every table, column, constraint and index is named explicitly, so MikroORM naming conventions can never rename an
 * existing database object.
 */
type PropertyOptions = Record<string, unknown>
/** Relation targets resolve lazily, so tables can reference each other in any order. */
type EntityReference = (name: string) => () => EntitySchema

const columnTypes: Record<PhysicalColumn['dataType'], string> = {
  bytea: 'bytea', text: 'text', doublePrecision: 'double precision', numeric: 'numeric', boolean: 'boolean', date: 'date', timestamp: 'timestamptz', jsonb: 'jsonb', smallint: 'smallint', integer: 'int',
}
const notNullColumns = new Set(['id', 'parent_id', 'locale', 'created_at', 'updated_at', 'version', 'singleton_key'])

/** PostgreSQL truncates over-long identifiers; the existing databases carry the truncated names, so they are kept as is. */
const foreignKeyName = (table: string, column: string, target: string) => [table, column, target, 'id', 'fk'].join('_').slice(0, 63)

function defaultExpression(column: PhysicalColumn): string | undefined {
  if (['created_at', 'updated_at'].includes(column.name)) return 'now()'
  const value = column.defaultValue
  if (value === undefined || column.name === 'published_at') return undefined
  if (column.dataType === 'jsonb') return `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`
  return String(value)
}

function property(column: PhysicalColumn, table: string, target: string | undefined, ref: EntityReference): PropertyOptions {
  const columnType = column.dataType === 'numeric' ? `numeric(${column.precision ?? 38},${column.scale ?? 0})` : columnTypes[column.dataType]
  const common = { fieldName: column.name, columnType, nullable: !notNullColumns.has(column.name) && column.dataType !== 'smallint', ...(defaultExpression(column) ? { defaultRaw: defaultExpression(column) } : {}) }
  if (column.name === 'id') return { type: 'string', primary: true, ...common, nullable: false }
  if (target) {
    return {
      kind: 'm:1', entity: ref(target), ...common, deleteRule: column.name === 'parent_id' ? 'cascade' : 'no action', updateRule: 'no action',
      foreignKeyName: foreignKeyName(table, column.name, target), index: false,
    }
  }
  return { type: column.dataType === 'bytea' ? 'Buffer' : column.dataType === 'boolean' ? 'boolean' : column.dataType === 'jsonb' ? 'json' : column.dataType === 'timestamp' ? 'Date' : ['doublePrecision', 'smallint', 'integer'].includes(column.dataType) ? 'number' : 'string', ...common }
}

function modelTable(table: PhysicalTable, singleton: boolean, parentTable: string | undefined, ref: EntityReference, views: ReadonlyMap<string, ReadonlySet<string>>, pageOrder = false): EntitySchema {
  const projected = views.has(table.name)
  const properties: Record<string, PropertyOptions> = {}
  const indexes: Record<string, unknown>[] = []
  const uniques: Record<string, unknown>[] = []
  const checks: Record<string, unknown>[] = []
  for (const column of table.columns) {
    if (views.get(table.name)?.has(column.name)) continue
    // Only physical relationships inside this model's storage owner are database FKs.
    // Content references are checked transactionally by the Content operations layer.
    const target = column.name === 'parent_id' ? parentTable : undefined
    properties[column.name] = property(column, table.name, target, ref)
  }
  if (table.kind === 'localized') {
    uniques.push({ name: constraintName('uq', table.name, 'parent_locale'), properties: ['parent_id', 'locale'] })
    if (!table.columns.some(column => column.unique && column.fieldPath)) indexes.push({ name: constraintName('ix', table.name, 'locale'), properties: ['locale'] })
  }
  // Default editorial order uses mixed directions, including the stable ID tie-breaker.
  if (pageOrder && !singleton) indexes.push({
    name: constraintName('ix', table.name, 'page_order'), properties: ['created_at', 'id'],
    columns: [{ name: 'created_at', sort: 'DESC' }, { name: 'id', sort: 'ASC' }],
  })
  if (singleton && table.kind === 'document') {
    uniques.push({ name: constraintName('uq', table.name, 'singleton'), properties: ['singleton_key'] })
    checks.push({ name: constraintName('ck', table.name, 'singleton'), expression: 'singleton_key = 1' })
  }
  for (const column of table.columns) {
    if (!column.fieldPath || !properties[column.name]) continue
    const path = column.fieldPath.map(physicalIdentifier)
    if (column.unique) uniques.push({ name: constraintName('uq', table.name, ...path), properties: table.kind === 'localized' ? ['locale', column.name] : [column.name] })
    if (column.relationTo) indexes.push({ name: constraintName('ix', table.name, ...path), properties: [column.name] })
  }
  for (const index of table.indexes ?? []) {
    const target = index.unique ? uniques : indexes
    target.push({ name: index.name, properties: [...index.properties], ...(index.where ? { where: index.where } : {}) })
  }
  return new EntitySchema({ name: table.name, tableName: projected ? recordTable(table.name) : table.name, properties, indexes, uniques, checks } as never)
}

function revisionTable(name: string, documentTable: string, ref: EntityReference, inlineBase: boolean): EntitySchema {
  const common = (columnType: string, nullable: boolean) => ({ columnType, nullable })
  return new EntitySchema({
    name, tableName: name,
    properties: {
      id: { type: 'string', primary: true, ...common('text', false), fieldName: 'id' },
      document_id: { kind: 'm:1', entity: ref(documentTable), fieldName: 'document_id', columnType: 'text', nullable: false, deleteRule: 'cascade', updateRule: 'no action', foreignKeyName: foreignKeyName(name, 'document_id', documentTable), index: false },
      status: { type: 'string', fieldName: 'status', ...common('text', false), default: 'historical' },
      ...(inlineBase ? { base_snapshot: { type: 'json', fieldName: 'base_snapshot', ...common('jsonb', true) } } : {}),
      base_version: { type: 'number', fieldName: 'base_version', ...common('int', true) },
      locale: { type: 'string', fieldName: 'locale', ...common('text', true) },
      operation: { type: 'string', fieldName: 'operation', ...common('text', false) },
      operation_id: { type: 'string', fieldName: 'operation_id', ...common('text', true) },
      version: { type: 'number', fieldName: 'version', ...common('int', false) },
      snapshot: { type: 'json', fieldName: 'snapshot', ...common('jsonb', false) },
      created_at: { type: 'Date', fieldName: 'created_at', ...common('timestamptz', false), defaultRaw: 'now()' },
    },
    uniques: [
      { name: constraintName('uq', name, 'draft'), properties: ['document_id'], where: "status = 'draft' AND locale IS NULL" },
      { name: constraintName('uq', name, 'draft_locale'), properties: ['document_id', 'locale'], where: "status = 'draft' AND locale IS NOT NULL" },
    ],
    indexes: [{ name: constraintName('ix', name, 'document_created'), properties: ['document_id', 'created_at'] }, { name: constraintName('ix', name, 'locale'), properties: ['locale'], where: 'locale IS NOT NULL' }],
  } as never)
}

function relationTable(name: string, sourceTable: string, ref: EntityReference): EntitySchema {
  return new EntitySchema({
    name, tableName: name,
    properties: {
      source_id: { kind: 'm:1', entity: ref(sourceTable), fieldName: 'source_id', columnType: 'text', primary: true, nullable: false, deleteRule: 'cascade', updateRule: 'no action', foreignKeyName: foreignKeyName(name, 'source_id', sourceTable), index: false },
      // The target may be owned by an independently managed model or module.
      // Keep its stable logical ID and index it; do not make its schema a DDL dependency.
      target_id: { type: 'string', fieldName: 'target_id', columnType: 'text', primary: true, nullable: false },
      position: { type: 'number', fieldName: 'position', columnType: 'int', nullable: false },
    },
    primaryKeyConstraintName: constraintName('pk', name),
    uniques: [{ name: constraintName('uq', name, 'position'), properties: ['source_id', 'position'] }],
    indexes: [{ name: constraintName('ix', name, 'target'), properties: ['target_id'] }],
  } as never)
}

/** Entity metadata for every model-owned table of the compiled schema. */
export function buildEntitySchemas(schema: PostgresSchema, views: ReadonlyMap<string, ReadonlySet<string>> = new Map()): EntitySchema[] {
  const entities: EntitySchema[] = []
  const registry = new Map<string, EntitySchema>()
  const ref: EntityReference = name => () => registry.get(name)!
  for (const entry of schema.models) {
    const singleton = Boolean(entry.model.singleton)
    entities.push(modelTable(entry.document, singleton, undefined, ref, views, Boolean(entry.localized && entry.model.publishing)))
    if (entry.localized) entities.push(modelTable(entry.localized, singleton, entry.document.name, ref, views))
    if (entry.revisionTable) entities.push(revisionTable(entry.revisionTable, entry.document.name, ref, !entry.model.lifecycle.revisions))
    for (const relation of entry.relations) {
      if (!views.has(relation.name)) entities.push(relationTable(relation.name, relation.sourceTable, ref))
    }
  }
  for (const entity of entities) registry.set(entity.meta.className, entity)
  return entities
}
