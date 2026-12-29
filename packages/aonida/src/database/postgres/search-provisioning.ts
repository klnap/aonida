import { createOrm, databaseOf } from './orm/index.js'
import { sql } from './orm/sql.js'
import { OperationError } from '../../errors.js'
import type { CompiledSchema } from '../index.js'
import { recordTable } from './reference-pairs.js'
import { compilePostgresSchema } from './schema.js'
import { dbObject, identity, installSource, qualified, searchFingerprint, searchInfrastructure, searchSources } from '../../../../modules/content/postgres/search-schema.js'

export interface PostgresSearchProvisioning {
  readonly url: string
  readonly schema: CompiledSchema
}

const migrationError = (message: string) => new OperationError('DATABASE_MIGRATION_ERROR', message)

function sourceRelation(name: string, fallback: string) {
  return { schema: fallback, table: name, qualifiedName: qualified(fallback, name), owned: false }
}

export async function postgresSearchStatus({ url, schema }: PostgresSearchProvisioning) {
  const orm = await createOrm({ url, maxConnections: 1 })
  try {
    return (await readSearchStatus(databaseOf(orm.em), compilePostgresSchema(schema)))!
  } finally { await orm.close() }
}

// The standalone status command requires extensions. Diagnostics can also observe an unused installation.
export async function readSearchStatus(db: import('./types.js').Executor, physical: ReturnType<typeof compilePostgresSchema>, required?: boolean) {
  const [info] = await db.execute(sql`SELECT to_regclass('public.aonida_search_state') IS NOT NULL AS installed,
    (SELECT count(*) FROM pg_extension WHERE extname IN ('pg_trgm','unaccent')) = 2 AS extensions`)
  const absent = { prepared: false, ready: false, pending: 0, model: undefined }
  if (required === false && !info?.installed) return null
  if (!info?.extensions && required !== undefined) return absent
  if (!info?.extensions) throw migrationError('Provision pg_trgm and unaccent with the database owner before indexing.')
  if (!info.installed) return absent
  const [state] = await db.execute(sql`SELECT fingerprint, ready, to_jsonb(s)->>'rebuild_model' AS model,
    source_schema = current_schema() AND environment = public.aonida_search_environment() AS compatible,
    (SELECT count(*)::int FROM public.aonida_search_sources WHERE NOT done) AS pending FROM public.aonida_search_state s`)
  if (!state?.compatible || state.fingerprint !== searchFingerprint(physical)) return absent
  return { prepared: true, ready: Boolean(state.ready), pending: Number(state.pending), model: state.model ? String(state.model) : undefined }
}

export async function preparePostgresSearch({ url, schema }: PostgresSearchProvisioning, options: { readonly rebuild?: boolean; readonly model?: string } = {}): Promise<void> {
  const physical = compilePostgresSchema(schema)
  const sources = searchSources(physical)
  const fingerprint = searchFingerprint(physical)
  const orm = await createOrm({ url, maxConnections: 1 })
  try {
    await databaseOf(orm.em).transaction(async tx => {
      await tx.execute(sql`SET LOCAL statement_timeout = '30s'`)
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`)
      await tx.execute(sql`SET LOCAL standard_conforming_strings = on`)
      await tx.execute(sql`SELECT pg_advisory_xact_lock(94071330)`)
      const [database] = await tx.execute(sql`SELECT current_schema() AS schema, current_setting('server_version_num')::integer AS version,
        current_setting('server_encoding') AS encoding`)
      if (!database || typeof database.schema !== 'string' || database.version < 180000 || database.encoding !== 'UTF8') {
        throw migrationError('Content search requires PostgreSQL 18 or newer, UTF8, and a writable content schema on the provisioning search path.')
      }
      const ownerSchema = database.schema
      const extensions = await tx.execute(sql`SELECT e.extname, n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
        WHERE e.extname IN ('pg_trgm', 'unaccent')`)
      const extension = (name: string) => extensions.find(entry => entry.extname === name)?.nspname as string | undefined
      const trigram = extension('pg_trgm')
      const unaccent = extension('unaccent')
      if (!trigram || !unaccent) throw migrationError('Install pg_trgm and unaccent with the database provisioning role before preparing content search.')
      await tx.execute(sql.raw(searchInfrastructure(unaccent, trigram)))
      const [current] = await tx.execute(sql`SELECT fingerprint, ready, rebuild_model, source_schema, trigram_schema, unaccent_schema, environment FROM public.aonida_search_state`)
      const [metadata] = await tx.execute(sql`SELECT public.aonida_search_environment() AS environment`)
      if (typeof metadata?.environment !== 'string') throw migrationError('The required extension dictionaries are unavailable.')
      if (current && (current.source_schema !== ownerSchema || current.trigram_schema !== trigram || current.unaccent_schema !== unaccent)) {
        throw migrationError('Content or extension schema changed. Restore the original schemas or remove the derived search schema with the database owner before reprovisioning.')
      }
      const scoped = options.model
      if (scoped !== undefined) {
        if (!schema.models.some(model => model.id === scoped) || !sources.some(source => source.model === scoped))
          throw migrationError('Select an active searchable model.')
        if (current?.fingerprint !== fingerprint || current.environment !== metadata.environment)
          throw migrationError('Run a full search reindex after schema or environment changes.')
        if (!current.ready) {
          if (current.rebuild_model === scoped) return
          throw migrationError('Resume the pending search reindex first.')
        }
      }
      if (current?.fingerprint === fingerprint && current.environment === metadata.environment && !options.rebuild && scoped === undefined) return
      const existing = await tx.execute(sql`SELECT source, handler FROM public.aonida_search_sources ORDER BY source`)
      // Lock content first, in a consistent order, before taking the projection table lock.
      const sourceNames = new Set([...existing.map(item => String(item.source)), ...sources.map(source => source.table)])
      const backing = new Map<string, string>()
      for (const name of [...sourceNames].sort()) {
        if (scoped && !sources.some(source => source.table === name && (source.model === scoped || name === 'media'))) continue
        const { schema, table, qualifiedName: nameSql } = sourceRelation(name, ownerSchema)
        const [relation] = await tx.execute(sql`SELECT relkind, obj_description(oid, 'pg_class') AS tag FROM pg_class WHERE oid=to_regclass(${nameSql})`)
        if (!relation) continue
        // Search reads the projection, but PostgreSQL AFTER triggers belong on its backing row.
        const storage = relation.relkind === 'v' && String(relation.tag).startsWith('model-pair:') ? recordTable(table) : table
        backing.set(name, storage)
        await tx.execute(sql.raw(`LOCK TABLE ${qualified(schema, storage)} IN SHARE ROW EXCLUSIVE MODE`))
      }
      if (scoped) {
        const media = physical.models.some(entry => entry.model.id === scoped && entry.model.upload)
        await tx.execute(sql`DELETE FROM public.aonida_search_entries WHERE model = ${scoped}`)
        for (const source of sources) {
          if (!source.triggerOnly && (source.model === scoped || (media && source.table === 'media')))
            await tx.execute(sql`UPDATE public.aonida_search_sources SET cursor = NULL, done = false WHERE source = ${source.table}`)
        }
        await tx.execute(sql`UPDATE public.aonida_search_state SET ready = false, rebuild_model = ${scoped}`)
        return
      }
      const next = new Set(sources.map(source => source.table))
      for (const source of sources) {
        const table = sourceRelation(source.table, ownerSchema).qualifiedName
        const columns = await tx.execute(sql`SELECT attname FROM pg_attribute WHERE attrelid = to_regclass(${table}) AND attnum > 0 AND NOT attisdropped`)
        const existing = new Set(columns.map(column => String(column.attname)))
        if (source.columns.some(column => !existing.has(column))) {
          throw migrationError(`Apply the authoritative content migrations before preparing search for "${source.table}".`)
        }
      }
      for (const old of existing) {
        if (next.has(String(old.source))) continue
        const { schema, table } = sourceRelation(String(old.source), ownerSchema)
        const name = qualified(schema, backing.get(String(old.source)) ?? table)
        const [row] = await tx.execute(sql`SELECT to_regclass(${name})::text AS name`)
        if (row?.name) await tx.execute(sql.raw(`DROP TRIGGER IF EXISTS tbd_search_sync ON ${name}`))
        await tx.execute(sql.raw(`DROP FUNCTION IF EXISTS ${dbObject(String(old.handler))}(jsonb, boolean)`))
      }
      await tx.execute(sql`TRUNCATE public.aonida_search_entries, public.aonida_search_sources`)
      for (const source of sources) {
        const { schema, table, owned } = sourceRelation(source.table, ownerSchema)
        await tx.execute(sql.raw(installSource({ ...source, table: backing.get(source.table) ?? table }, schema, owned)))
        await tx.execute(sql`INSERT INTO public.aonida_search_sources (source, handler, done) VALUES (${source.table}, ${source.handler}, ${source.triggerOnly === true})`)
      }
      await tx.execute(sql`INSERT INTO public.aonida_search_state (fingerprint, source_schema, trigram_schema, unaccent_schema, environment, ready)
        VALUES (${fingerprint}, ${ownerSchema}, ${trigram}, ${unaccent}, ${metadata.environment}, false)
        ON CONFLICT (singleton) DO UPDATE SET fingerprint = EXCLUDED.fingerprint, environment = EXCLUDED.environment, ready = false, rebuild_model = NULL`)
    })
  } finally { await orm.close() }
}

export interface SearchBackfillProgress {
  readonly ready: boolean
  readonly rows: number
  readonly source?: string
}

/** One bounded, resumable batch. The caller deliberately schedules any subsequent batches. */
export async function backfillPostgresSearch({ url, schema }: PostgresSearchProvisioning, limit = 100): Promise<SearchBackfillProgress> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw migrationError('Search backfill batch size must be from 1 to 500.')
  const physical = compilePostgresSchema(schema)
  const sources = searchSources(physical)
  const fingerprint = searchFingerprint(physical)
  const orm = await createOrm({ url, maxConnections: 1 })
  try {
    return await databaseOf(orm.em).transaction(async tx => {
      await tx.execute(sql`SET LOCAL statement_timeout = '20s'`)
      await tx.execute(sql`SET LOCAL lock_timeout = '3s'`)
      await tx.execute(sql`SELECT pg_advisory_xact_lock(94071330)`)
      const [state] = await tx.execute(sql`SELECT fingerprint, ready, rebuild_model, source_schema, environment = public.aonida_search_environment() AS compatible FROM public.aonida_search_state`)
      if (state?.fingerprint !== fingerprint || !state.compatible) throw migrationError('Prepare search for this schema and database environment before running its backfill.')
      if (state.ready) return { ready: true, rows: 0 }
      const [progress] = await tx.execute(sql`SELECT source, cursor FROM public.aonida_search_sources WHERE NOT done ORDER BY source LIMIT 1`)
      if (!progress) {
        await tx.execute(sql`UPDATE public.aonida_search_state SET ready = true`)
        return { ready: true, rows: 0 }
      }
      const source = sources.find(item => item.table === progress.source)
      if (!source) throw migrationError('Search backfill source does not match the compiled schema.')
      const keys = source.id.split(', ')
      const cursor = progress.cursor as string[] | null
      const columns = keys.map(key => `r.${identity(key)}`).join(', ')
      const after = cursor ? sql`WHERE (${sql.raw(columns)}) > (${sql.join(cursor.map(value => sql`${value}::text`))})` : sql``
      const mediaScope = source.table === 'media' && state.rebuild_model
        ? sql`${cursor ? sql`AND` : sql`WHERE`} r.model = ${state.rebuild_model}` : sql``
      const records = await tx.execute(sql`
        WITH batch AS MATERIALIZED (
          SELECT r.* FROM ${sql.raw(sourceRelation(source.table, String(state.source_schema)).qualifiedName)} r
          ${after} ${mediaScope} ORDER BY ${sql.raw(columns)} LIMIT ${limit} FOR UPDATE OF r
        )
        SELECT jsonb_build_array(${sql.raw(keys.map(key => `batch.${identity(key)}`).join(', '))}) AS cursor,
          ${sql.raw(dbObject(source.handler))}(to_jsonb(batch.*), false)
        FROM batch ORDER BY ${sql.raw(keys.map(key => `batch.${identity(key)}`).join(', '))}
      `)
      const end = records.at(-1)?.cursor
      const done = records.length < limit
      await tx.execute(sql`UPDATE public.aonida_search_sources SET cursor = ${JSON.stringify(end ?? cursor ?? null) === 'null' ? null : JSON.stringify(end ?? cursor)}::jsonb, done = ${done} WHERE source = ${source.table}`)
      const [pending] = await tx.execute(sql`SELECT EXISTS (SELECT 1 FROM public.aonida_search_sources WHERE NOT done) AS incomplete`)
      if (!pending?.incomplete) await tx.execute(sql`UPDATE public.aonida_search_state SET ready = true`)
      return { ready: !pending?.incomplete, rows: records.length, source: source.table }
    })
  } finally { await orm.close() }
}
