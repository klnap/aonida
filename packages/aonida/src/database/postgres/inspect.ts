import { transitionMarker } from './encryption-maintenance.js'
import type { CompiledSchema } from '../index.js'
import { fieldCatalog } from '../../application/cli-discovery.js'
import { compilePostgresSchema } from './schema.js'
import { modelOwner, registeredStatus } from './registered-owners.js'
import { planSchema, readMigrationStatus } from './migrations.js'
import { buildEntitySchemas } from './entities.js'
import { recordTable, storageEdges } from './reference-pairs.js'
import { createOrm, databaseOf } from './orm/index.js'

export async function inspectModels(schema: CompiledSchema, modules: ReadonlyMap<string, string>, name?: string,
  section?: string, database?: { url: string; folder: string }) {
  const physical = compilePostgresSchema(schema)
  const edges = storageEdges(physical)
  const models = physical.models.filter(item => !name || item.model.id === name).map(item => {
    const { model, document, localized } = item
    const owner = modelOwner(schema, model.id)
    const links = edges.filter(link => link.source.model === model.id)
    const backing = [...new Set(links.filter(link => link.column).map(link => recordTable(link.source.name)))]
    const storage = {
      schema: 'public', document: document.name, locales: localized?.name ?? null, revisions: item.revisionTable ?? null,
      backing, pairs: [...new Set(links.map(link => link.pair))].sort(), relations: item.relations.map(link => link.name),
    }
    const relationships = links.map(link => ({ path: link.path, targetTable: link.target, table: link.pair }))
    const indexes = buildEntitySchemas({ models: [item] }).flatMap(entity =>
      [...entity.meta.indexes, ...entity.meta.uniques].map(index => ({ table: entity.tableName, name: index.name,
        properties: index.properties, unique: entity.meta.uniques.includes(index) })))
    function protectionFields(fields: typeof model.fields): unknown[] {
      return fields.flatMap(field => {
        const columns = [...document.columns, ...localized?.columns ?? []].filter(c => c.fieldPath?.join('.') === field.path)
        const stored = columns.find(c => c.encrypted)
        return [{ path: field.path, encrypted: !!field.encrypted, sensitive: !!field.sensitive,
          source: field.encryptionSource ?? (field.encrypted === false ? 'field' : 'default'),
          storage: columns.map(c => ({ column: c.name, type: c.dataType })),
          lookup: field.exact ? 'exact' : null, unique: field.unique, search: model.search?.fields.some(s => s.path === field.path) ?? false,
          ...(stored && { markers: ['protect','disclose'].map(direction => transitionMarker(model.id, { path: field.path, direction: direction as 'protect' | 'disclose' })) }) },
          ...protectionFields(field.fields ?? []), ...(field.blocks ?? []).flatMap(block => protectionFields(block.fields))]
      })
    }
    return { name: model.id, type: model.singleton ? 'singleton' : 'collection', module: modules.get(model.id) ?? null,
      ...(section === '--encryption' && { encryption: { default: !!model.encrypted, fields: protectionFields(model.fields) }, indexes }),
      migrationOwner: owner ?? 'application',
      ...(!section && { fields: fieldCatalog(model.fields), localization: model.localization }),
      ...(!section || section === '--storage' ? { storage } : {}),
      ...(!section || section === '--relationships' ? { relationships } : {}),
      ...(!section || section === '--indexes' ? { indexes } : {}) }
  }).sort((a, b) => a.name.localeCompare(b.name))
  const configuration = { models }
  if (!database) return { configuration }
  const orm = await createOrm({ url: database.url, maxConnections: 1 })
  try {
    const db = databaseOf(orm.em)
    const status = await registeredStatus(await readMigrationStatus(db, database.folder), schema, database, db)
    const checks = []
    for (const model of models) {
      const owned = physical.models.filter(item => item.model.id === model.name)
      try {
        const diff = await planSchema({ url: database.url, schema: { models: owned } }, 'public', physical, undefined,
          model.migrationOwner !== 'application')
        checks.push({ name: model.name, storage: diff.length ? 'changes-required' : 'compatible' })
      } catch {
        checks.push({ name: model.name, storage: 'review-required' })
      }
    }
    return { configuration, database: { migrations: status.state, checks } }
  } finally { await orm.close() }
}
