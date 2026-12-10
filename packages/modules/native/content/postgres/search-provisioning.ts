import { createOrm, databaseOf, sql } from '../../../../runtime/src/postgres/orm/index.js'
import type { Database } from '../../../../runtime/src/postgres/orm/index.js'
import { OperationError } from '../../../../runtime/src/errors.js'
import type { CompiledSchema } from '@aonida/runtime/database'
import { compilePostgresSchema } from '../../../../runtime/src/postgres/schema.js'
import { dbObject, identity, installSource, qualified, searchFingerprint, searchInfrastructure, searchSources } from './search-schema.js'

export interface PostgresSearchProvisioning {
  readonly url: string
  readonly schema: CompiledSchema
}

const migrationError = (message: string) => new OperationError('DATABASE_MIGRATION_ERROR', message)

export async function preparePostgresSearch({ url, schema }: PostgresSearchProvisioning, options: { readonly rebuild?: boolean } = {}): Promise<void> {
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
      const [current] = await tx.execute(sql`SELECT fingerprint, source_schema, trigram_schema, unaccent_schema, environment FROM tbd_search.state`)
      const [metadata] = await tx.execute(sql`SELECT tbd_search.environment() AS environment`)
      if (typeof metadata?.environment !== 'string') throw migrationError('The required extension dictionaries are unavailable.')
      if (current && (current.source_schema !== ownerSchema || current.trigram_schema !== trigram || current.unaccent_schema !== unaccent)) {
        throw migrationError('Content or extension schema changed. Restore the original schemas or remove the derived search schema with the database owner before reprovisioning.')
      }
      if (current?.fingerprint === fingerprint && current.environment === metadata.environment && !options.rebuild) return
      const existing = await tx.execute(sql`SELECT source, handler FROM tbd_search.sources ORDER BY source`)
      // Lock content first, in a consistent order, before taking the projection table lock.
      const sourceNames = new Set([...existing.map(item => String(item.source)), ...sources.map(source => source.table)])
      for (const name of [...sourceNames].sort()) {
        const nameSql = qualified(ownerSchema, name)
        const [relation] = await tx.execute(sql`SELECT to_regclass(${nameSql})::text AS name`)
        if (relation?.name) await tx.execute(sql.raw(`LOCK TABLE ${nameSql} IN SHARE ROW EXCLUSIVE MODE`))
      }
      const next = new Set(sources.map(source => source.table))
      for (const source of sources) {
        const table = qualified(ownerSchema, source.table)
        const columns = await tx.execute(sql`SELECT attname FROM pg_attribute WHERE attrelid = to_regclass(${table}) AND attnum > 0 AND NOT attisdropped`)
        const existing = new Set(columns.map(column => String(column.attname)))
        if (source.columns.some(column => !existing.has(column))) {
          throw migrationError(`Apply the authoritative content migrations before preparing search for "${source.table}".`)
        }
      }
      for (const old of existing) {
        if (next.has(String(old.source))) continue
        const name = qualified(ownerSchema, String(old.source))
        const [row] = await tx.execute(sql`SELECT to_regclass(${name})::text AS name`)
        if (row?.name) await tx.execute(sql.raw(`DROP TRIGGER IF EXISTS tbd_search_sync ON ${name}`))
        await tx.execute(sql.raw(`DROP FUNCTION IF EXISTS ${dbObject(String(old.handler))}(jsonb, boolean)`))
      }
      await tx.execute(sql`TRUNCATE tbd_search.entries, tbd_search.sources`)
      for (const source of sources) {
        await tx.execute(sql.raw(installSource(source, ownerSchema)))
        await tx.execute(sql`INSERT INTO tbd_search.sources (source, handler) VALUES (${source.table}, ${source.handler})`)
      }
      await tx.execute(sql`INSERT INTO tbd_search.state (fingerprint, source_schema, trigram_schema, unaccent_schema, environment, ready)
        VALUES (${fingerprint}, ${ownerSchema}, ${trigram}, ${unaccent}, ${metadata.environment}, false)
        ON CONFLICT (singleton) DO UPDATE SET fingerprint = EXCLUDED.fingerprint, environment = EXCLUDED.environment, ready = false`)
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
      const [state] = await tx.execute(sql`SELECT fingerprint, ready, source_schema, environment = tbd_search.environment() AS compatible FROM tbd_search.state`)
      if (state?.fingerprint !== fingerprint || !state.compatible) throw migrationError('Prepare search for this schema and database environment before running its backfill.')
      if (state.ready) return { ready: true, rows: 0 }
      const [progress] = await tx.execute(sql`SELECT source, cursor FROM tbd_search.sources WHERE NOT done ORDER BY source LIMIT 1`)
      if (!progress) {
        await tx.execute(sql`UPDATE tbd_search.state SET ready = true`)
        return { ready: true, rows: 0 }
      }
      const source = sources.find(item => item.table === progress.source)
      if (!source) throw migrationError('Search backfill source does not match the compiled schema.')
      const keys = source.id.split(', ')
      const cursor = progress.cursor as string[] | null
      const columns = keys.map(key => `r.${identity(key)}`).join(', ')
      const after = cursor ? sql`WHERE (${sql.raw(columns)}) > (${sql.join(cursor.map(value => sql`${value}::text`))})` : sql``
      const records = await tx.execute(sql`
        WITH batch AS MATERIALIZED (
          SELECT r.* FROM ${sql.raw(qualified(String(state.source_schema), source.table))} r
          ${after} ORDER BY ${sql.raw(columns)} LIMIT ${limit} FOR UPDATE OF r
        )
        SELECT jsonb_build_array(${sql.raw(keys.map(key => `batch.${identity(key)}`).join(', '))}) AS cursor,
          ${sql.raw(dbObject(source.handler))}(to_jsonb(batch.*), false)
        FROM batch ORDER BY ${sql.raw(keys.map(key => `batch.${identity(key)}`).join(', '))}
      `)
      const end = records.at(-1)?.cursor
      const done = records.length < limit
      await tx.execute(sql`UPDATE tbd_search.sources SET cursor = ${JSON.stringify(end ?? cursor ?? null) === 'null' ? null : JSON.stringify(end ?? cursor)}::jsonb, done = ${done} WHERE source = ${source.table}`)
      const [pending] = await tx.execute(sql`SELECT EXISTS (SELECT 1 FROM tbd_search.sources WHERE NOT done) AS incomplete`)
      if (!pending?.incomplete) await tx.execute(sql`UPDATE tbd_search.state SET ready = true`)
      return { ready: !pending?.incomplete, rows: records.length, source: source.table }
    })
  } finally { await orm.close() }
}
