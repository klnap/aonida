import { transitionMarker } from './encryption-maintenance.js'
import type { CompiledSchema } from '../index.js'
import type { CompiledField } from '../../models/schema.js'
import { excludesEncryption } from '../../models/encryption.js'
import { fieldCatalog } from '../../application/cli-discovery.js'
import { compilePostgresSchema } from './schema.js'
import { modelOwner, registeredStatus } from './registered-owners.js'
import { planSchema, readMigrationStatus } from './migrations.js'
import { buildEntitySchemas } from './entities.js'
import { recordTable, storageEdges } from './reference-pairs.js'
import { createOrm, databaseOf } from './orm/index.js'

export async function inspectModels(schema: CompiledSchema, modules: ReadonlyMap<string, string>, name?: string,
  section?: string, database?: { url: string; folder: string },
  extensions = new Map<string, string>(), fieldPath?: string) {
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
    const columns = [...document.columns, ...localized?.columns ?? []]
    // Exact index identifiers depend on installation keys. Only expose logical lookup paths.
    const lookups = new Map(columns.filter(c => c.lookup).map(c => [c.name, c.fieldPath!.join('.') + ' (exact)']))
    const indexes = buildEntitySchemas({ models: [item] }).flatMap(entity =>
      [...entity.meta.indexes, ...entity.meta.uniques].map(index => {
        const properties = [index.properties].flat().map(String)
        const physicalIndex = [...document.indexes ?? [], ...localized?.indexes ?? []].find(i => i.name === index.name)
        const bound = properties.some(key => lookups.has(key)) ||
          [...lookups.keys()].some(key => physicalIndex?.where?.includes(key))
        return { table: entity.tableName, name: bound ? null : index.name,
          properties: properties.map(key => lookups.get(key) ?? key), unique: entity.meta.uniques.includes(index) }
      }))
    const module = modules.get(model.id) ?? null
    const contributors = new Set<string>()
    function auditField(field: CompiledField, root: string, inherited: string, container: boolean) {
      const contributor = extensions.get(model.id + '.' + root)
      if (contributor) contributors.add(contributor)
      const storage = columns.filter(c => c.fieldPath?.join('.') === field.path)
      const path = field.path.replaceAll('[]', '').replace(/\{([^}]+)\}/g, '.$1')
      const origin = field.encryptionSource === 'field' || field.encrypted === false ? 'field' : inherited
      return {
        path: field.path, type: field.type, module: contributor ?? module, localized: field.localized,
        required: field.required, conditionalRequired: typeof field.validate === 'function' && !field.required, conditional: !!field.admin?.condition,
        default: field.initialize ? 'initializer' : field.defaultFrom ? 'sibling' : field.defaultValue !== undefined ? 'static' : 'none',
        trackChanges: field.trackChanges, publicContent: !!field.content?.public,
        validation: !!field.validate, immutable: !!field.immutable, readOnly: !!field.readOnly,
        computed: field.type === 'computed' || field.type === 'generated', dynamicOptions: !!field.resolveOptions || !!field.optionsFrom,
        unique: field.unique, uniqueScope: field.unique ? field.localized ? 'locale' : 'model' : null,
        indexed: field.unique || !!field.index || !!model.indexes?.some(i => i.fields.includes(field.path)),
        encrypted: !!field.encrypted, sensitive: !!field.sensitive, origin,
        supported: !container && !excludesEncryption(model, field), container,
        ...(field.relationTo && { relationTo: field.relationTo }),
        source: field.encryptionSource ?? (field.encrypted === false ? 'field' : 'default'),
        storage: storage.map(c => ({ column: lookups.get(c.name) ?? c.name, type: c.dataType })),
        lookup: storage.some(c => c.lookup) ? 'exact' : null,
        search: model.search?.fields.some(s => s.path === path) ?? false,
        dashboardSearch: model.adminSearch?.fields.some(s => s.path === path) ?? false,
        ...(storage.some(c => c.encrypted) && { markers: ['protect','disclose'].map(direction =>
          transitionMarker(model.id, { path: field.path, direction: direction as 'protect' | 'disclose' })) }),
      }
    }
    const audit: ReturnType<typeof auditField>[] = []
    function visit(field: CompiledField, root: string, inherited: string, container = false) {
      const row = auditField(field, root, inherited, container)
      if (!fieldPath || field.path === fieldPath) audit.push(row)
      const childOrigin = field.encrypted === false || field.encryptionSource === 'field' ? field.path : inherited
      for (const child of [...field.fields ?? [], ...field.columns ?? [], ...field.blocks?.flatMap(b => b.fields) ?? []])
        visit(child, root, childOrigin, container || field.type !== 'group')
    }
    for (const field of model.fields) visit(field, field.name, model.encrypted === undefined ? 'default' : 'model')
    const search = (value: typeof model.search) => value && ({
      titleField: value.titleField, filename: value.filename, fields: value.fields.map(f => ({ path: f.path, weight: f.weight })),
    })
    return { name: model.id, type: model.singleton ? 'singleton' : 'collection', module,
      contributors: [...contributors].sort(), migrationOwner: owner ?? 'application',
      ...(!section || section === '--field' ? { audit, localization: model.localization,
        internal: !!model.internal, timestamps: model.timestamps, provenance: model.provenance,
        publishing: model.publishing, publicationCompleteness: model.publicationCompleteness, lifecycle: model.lifecycle,
        validation: !!model.validate, encrypted: !!model.encrypted, search: search(model.search), dashboardSearch: search(model.adminSearch) } : {}),
      ...(!section && { fields: fieldCatalog(model.fields) }),
      ...(section === '--encryption' && { encryption: { default: !!model.encrypted, fields: audit } }),
      ...(!section || section === '--storage' ? { storage } : {}),
      ...(!section || section === '--relationships' ? { relationships } : {}),
      ...(!section || section === '--indexes' || section === '--encryption' ? { indexes, declaredIndexes: model.indexes ?? [] } : {}) }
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
