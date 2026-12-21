import { nativeStatuses } from './native-owners.js'
import { compilePostgresSchema } from './schema.js'
import { createOrm, databaseOf, sql, type Database } from './orm/index.js'
import { mkdir } from 'node:fs/promises'
import { lifecycleMismatch, planSchema, writeMigration } from './migrations.js'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { CompiledSchema, MigrationStatus } from '../index.js'
import { migrateOwner, migrationOwnerSchema, readOwnerStatuses, OwnerMigrationError } from './owner-migrations.js'
import type { PostgresSchema, PhysicalTable } from './schema.js'

export function registeredOwners(schema: CompiledSchema, options: { url: string; folder: string }) {
  return (schema.owners ?? []).map(({ owner, directory }) => ({
    owner, url: options.url, folder: directory.startsWith('file:') ? fileURLToPath(directory) : join(options.folder, directory),
  }))
}

// Plan every namespace before writing any file. An owner may be missing new model columns,
// but its immutable manifest and existing ledger must already agree.
export async function createRegisteredMigrations(schema: CompiledSchema, options: { url: string; folder: string; name?: string }) {
  const owners = registeredOwners(schema, options)
  const physical = compilePostgresSchema(schema, { includeRetainedModels: true })
  const namespaceFor = (id: string) => {
    const owner = modelOwner(schema, id)
    return owner ? migrationOwnerSchema(owner) : 'public'
  }
  const namespaces = new Map(physical.models.map(model => [model.document.name, namespaceFor(model.model.id)]))
  if (owners.length) {
    for (const owner of owners) await mkdir(owner.folder, { recursive: true })
    const orm = await createOrm({ url: options.url, maxConnections: 1 })
    try {
      const db = databaseOf(orm.em)
      const statuses = await readOwnerStatuses(db, owners)
      for (const owner of owners) {
        if (statuses.get(owner.owner)?.state !== 'up-to-date')
          throw new OwnerMigrationError('Apply or resolve the migration history for ' + owner.owner + ' before generating migrations.')
      }
    } finally { await orm.close() }
  }
  const plans = []
  for (const entry of [{ owner: '', folder: options.folder }, ...owners]) {
    const namespace = entry.owner ? migrationOwnerSchema(entry.owner) : 'public'
    const models = physical.models.filter(model => namespaceFor(model.model.id) === namespace)
    const redirects = entry.owner ? entry.owner === 'module:redirects' && schema.redirects : physical.redirects
    if (entry.owner && !models.length && !redirects) continue
    const input = { ...options, folder: entry.folder, publicEntrypoint: true,
      schema: { models, ...(redirects && { redirects: true as const }) } }
    plans.push({ input, statements: await planSchema(input, namespace, physical, namespaces) })
  }
  const files: string[] = []
  for (const plan of plans) {
    const file = await writeMigration(plan.input, plan.statements)
    if (file) files.push(file)
  }
  return files
}

export async function migrateRegisteredOwners(schema: CompiledSchema, options: { url: string; folder: string }) {
  const owners = registeredOwners(schema, options)
  if (!owners.length) return []
  const orm = await createOrm({ url: options.url, maxConnections: 1 })
  try {
    const inspect = () => registeredStatus({ state: 'up-to-date' }, schema, options, databaseOf(orm.em))
    const before = await inspect()
    if (before.state === 'incompatible' || before.state === 'unavailable')
      throw new OwnerMigrationError(before.detail ?? 'Resolve owner history or storage conflicts before migrating.')
    const results = []
    for (const entry of owners) {
      if (before.owners?.some(item => item.owner === entry.owner && item.state === 'pending'))
        results.push(await migrateOwner(entry))
    }
    const after = await inspect()
    if (after.state !== 'up-to-date') throw new OwnerMigrationError(after.detail ?? 'Registered persistence is incomplete after migration.')
    return results
  } finally { await orm.close() }
}

export async function registeredStatus(base: MigrationStatus, schema: CompiledSchema, options: { url: string; folder: string }, db: Database, physical = compilePostgresSchema(schema, { includeRetainedModels: true })): Promise<MigrationStatus> {
  const entries = registeredOwners(schema, options)
  const statuses = await readOwnerStatuses(db, entries)
  const owners: (MigrationStatus & { owner: string })[] = base.state === 'up-to-date'
    ? await nativeStatuses(db, physical.models.some(entry => entry.model.hierarchy)) : []
  for (const entry of entries) {
    const status = statuses.get(entry.owner)!
    const { applied, pending } = status
    let state = status.state
    if (schema.redirects && entry.owner === 'module:redirects') {
      const namespace = migrationOwnerSchema(entry.owner)
      const rows = await db.execute(sql`SELECT table_schema,table_name,column_name FROM information_schema.columns
        WHERE (table_schema='public' OR table_schema ~ '^aonida_owner_[a-f0-9]{48}$') AND table_name IN ('cms_redirect_scope','cms_redirect_rule')`)
      const required = {
        cms_redirect_scope: ['id','key','name','description','created_at','updated_at'],
        cms_redirect_rule: ['id','scope_id','source_path','destination_path','status_code','enabled','origin','notes','created_at','updated_at'],
      }
      if (rows.some(row => row.table_schema !== namespace) || applied === 0 && rows.length > 0 || state === 'up-to-date' &&
          Object.entries(required).some(([table, columns]) => columns.some(column =>
            !rows.some(row => row.table_name === table && row.column_name === column)))) state = 'incompatible'
    }
    for (const model of physical.models) {
      if (modelOwner(schema, model.model.id) !== entry.owner) continue
      const tables = [model.document.name, model.localized?.name, model.revisionTable, ...model.relations.map(link => link.name)]
        .filter((name): name is string => !!name)
      const namespace = migrationOwnerSchema(entry.owner)
      const rows = await db.execute(sql`SELECT n.nspname, c.relname, c.relkind,
          EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND t.tgname IN ('write_record','insert_link')
            AND t.tgenabled IN ('O','A')) AS writable,
          ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns, obj_description(c.oid,'pg_class') AS tag
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE (n.nspname='public' OR n.nspname ~ '^aonida_owner_[a-f0-9]{48}$') AND c.relname IN (${sql.join(tables)}) AND c.relkind IN ('r','p','v','m','f')`)
      const missingColumn = [model.document, model.localized].some(table => {
        if (!table) return false
        const stored = rows.find(row => row.nspname === namespace && row.relname === table.name)
        return table.columns.some(column => !stored?.columns.includes(column.name))
      })
      if (applied === 0 && rows.length > 0 || rows.some(row => row.nspname !== namespace ||
          !['r', 'p'].includes(row.relkind) && !(row.relkind === 'v' && row.writable && String(row.tag).startsWith('model-pair:'))) ||
          (state === 'up-to-date' && (rows.length !== tables.length || missingColumn))) state = 'incompatible'
    }
    owners.push({ owner: entry.owner, state, ...(applied !== undefined && { applied }), ...(pending !== undefined && { pending }) })
  }
  const states = ['unavailable', 'incompatible', 'pending'] as const
  const state = states.find(value => base.state === value || owners.some(owner => owner.state === value)) ?? 'up-to-date'
  if (state === 'up-to-date' && physical.models.length) {
    const attributes = await db.execute(sql`SELECT n.nspname, c.relname, a.attname FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
      WHERE (n.nspname='public' OR n.nspname ~ '^aonida_owner_[a-f0-9]{48}$')
        AND c.relkind IN ('r','p','v') AND a.attnum>0 AND NOT a.attisdropped
        AND a.attname IN ('id','published_at','base_snapshot','base_version')`)
    const columns = new Set(attributes.map(row => [row.nspname, row.relname, row.attname].join('.')))
    for (const model of physical.models) {
      const owner = modelOwner(schema, model.model.id)
      const namespace = owner ? migrationOwnerSchema(owner) : 'public'
      const has = (table: string, field: string) => columns.has([namespace, table, field].join('.'))
      if (has(model.document.name, 'id') && lifecycleMismatch(model, has))
        return { ...base, owners, state: 'incompatible', detail: 'Review lifecycle transition for ' + model.model.id + ' before starting.' }
    }
  }
  const problem = owners.find(owner => owner.state === state)
  return { ...base, owners, state,
    applied: (base.applied ?? 0) + owners.reduce((sum, item) => sum + (item.applied ?? 0), 0),
    pending: (base.pending ?? 0) + owners.reduce((sum, item) => sum + (item.pending ?? 0), 0),
    ...(problem && state !== 'up-to-date' ? { detail: `Migration owner ${problem.owner} is ${state}.` } : {}),
  }
}

function modelOwner(schema: CompiledSchema, id: string) {
  return [...(schema.owners ?? []), ...(schema.retainedOwners ?? [])]
    .find(item => item.owner === 'model:' + id || item.models?.includes(id))?.owner
}

/** Route every perspective and owned auxiliary table together. Never fall back to public. */
export function routeOwnedModels(schema: CompiledSchema, physical: PostgresSchema): PostgresSchema {
  if (!schema.owners?.length) return physical
  return { ...physical, models: physical.models.map(entry => {
    const owner = modelOwner(schema, entry.model.id)
    if (!owner) return entry
    const prefix = migrationOwnerSchema(owner) + '.'
    const table = (value: PhysicalTable) => ({ ...value, name: prefix + value.name })
    return {
      ...entry, document: table(entry.document),
      ...(entry.localized && { localized: table(entry.localized) }),
      ...(entry.revisionTable && { revisionTable: prefix + entry.revisionTable }),
      relations: entry.relations.map(link => ({
        ...link, name: prefix + link.name, sourceTable: prefix + link.sourceTable,
      })),
    }
  }) }
}
