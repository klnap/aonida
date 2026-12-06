import postgres from 'postgres'
import { OperationError } from '@klnap/cms'
import type { CompiledSchema } from '@klnap/cms/database'
import { compilePostgresSchema } from './schema.js'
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
  const client = postgres(url, { max: 1, connect_timeout: 10 })
  try {
    await client.begin(async tx => {
      await tx`SET LOCAL statement_timeout = '30s'`
      await tx`SET LOCAL lock_timeout = '5s'`
      await tx`SET LOCAL standard_conforming_strings = on`
      await tx`SELECT pg_advisory_xact_lock(94071330)`
      const [database] = await tx`SELECT current_schema() AS schema, current_setting('server_version_num')::integer AS version,
        current_setting('server_encoding') AS encoding`
      if (!database || typeof database.schema !== 'string' || database.version < 180000 || database.encoding !== 'UTF8') {
        throw migrationError('Content search requires PostgreSQL 18 or newer, UTF8, and a writable content schema on the provisioning search path.')
      }
      const ownerSchema = database.schema
      const extensions = await tx`SELECT e.extname, n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
        WHERE e.extname IN ('pg_trgm', 'unaccent')`
      const extension = (name: string) => extensions.find(entry => entry.extname === name)?.nspname as string | undefined
      const trigram = extension('pg_trgm')
      const unaccent = extension('unaccent')
      if (!trigram || !unaccent) throw migrationError('Install pg_trgm and unaccent with the database provisioning role before preparing content search.')
      await tx.unsafe(searchInfrastructure(unaccent, trigram)).simple()
      const [current] = await tx`SELECT fingerprint, source_schema, trigram_schema, unaccent_schema, environment FROM tbd_search.state`
      const [metadata] = await tx`SELECT tbd_search.environment() AS environment`
      if (typeof metadata?.environment !== 'string') throw migrationError('The required extension dictionaries are unavailable.')
      if (current && (current.source_schema !== ownerSchema || current.trigram_schema !== trigram || current.unaccent_schema !== unaccent)) {
        throw migrationError('Content or extension schema changed. Restore the original schemas or remove the derived search schema with the database owner before reprovisioning.')
      }
      if (current?.fingerprint === fingerprint && current.environment === metadata.environment && !options.rebuild) return
      const existing = await tx`SELECT source, handler FROM tbd_search.sources ORDER BY source`
      // Lock content first, in a consistent order, before taking the projection table lock.
      const sourceNames = new Set([...existing.map(item => String(item.source)), ...sources.map(source => source.table)])
      for (const name of [...sourceNames].sort()) {
        const nameSql = qualified(ownerSchema, name)
        const [relation] = await tx`SELECT to_regclass(${nameSql})::text AS name`
        if (relation?.name) await tx.unsafe(`LOCK TABLE ${nameSql} IN SHARE ROW EXCLUSIVE MODE`)
      }
      const next = new Set(sources.map(source => source.table))
      for (const source of sources) {
        const table = qualified(ownerSchema, source.table)
        const columns = await tx`SELECT attname FROM pg_attribute WHERE attrelid = to_regclass(${table}) AND attnum > 0 AND NOT attisdropped`
        const existing = new Set(columns.map(column => String(column.attname)))
        if (source.columns.some(column => !existing.has(column))) {
          throw migrationError(`Apply the authoritative content migrations before preparing search for "${source.table}".`)
        }
      }
      for (const old of existing) {
        if (next.has(String(old.source))) continue
        const name = qualified(ownerSchema, String(old.source))
        const [row] = await tx`SELECT to_regclass(${name})::text AS name`
        if (row?.name) await tx.unsafe(`DROP TRIGGER IF EXISTS tbd_search_sync ON ${name}`)
        await tx.unsafe(`DROP FUNCTION IF EXISTS ${dbObject(String(old.handler))}(jsonb, boolean)`)
      }
      await tx`TRUNCATE tbd_search.entries, tbd_search.sources`
      for (const source of sources) {
        await tx.unsafe(installSource(source, ownerSchema)).simple()
        await tx`INSERT INTO tbd_search.sources (source, handler) VALUES (${source.table}, ${source.handler})`
      }
      await tx`INSERT INTO tbd_search.state (fingerprint, source_schema, trigram_schema, unaccent_schema, environment, ready)
        VALUES (${fingerprint}, ${ownerSchema}, ${trigram}, ${unaccent}, ${metadata.environment}, false)
        ON CONFLICT (singleton) DO UPDATE SET fingerprint = EXCLUDED.fingerprint, environment = EXCLUDED.environment, ready = false`
    })
  } finally { await client.end({ timeout: 5 }) }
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
  const client = postgres(url, { max: 1, connect_timeout: 10 })
  try {
    return await client.begin(async tx => {
      await tx`SET LOCAL statement_timeout = '20s'`
      await tx`SET LOCAL lock_timeout = '3s'`
      await tx`SELECT pg_advisory_xact_lock(94071330)`
      const [state] = await tx`SELECT fingerprint, ready, source_schema, environment = tbd_search.environment() AS compatible FROM tbd_search.state`
      if (state?.fingerprint !== fingerprint || !state.compatible) throw migrationError('Prepare search for this schema and database environment before running its backfill.')
      if (state.ready) return { ready: true, rows: 0 }
      const [progress] = await tx`SELECT source, cursor FROM tbd_search.sources WHERE NOT done ORDER BY source LIMIT 1`
      if (!progress) {
        await tx`UPDATE tbd_search.state SET ready = true`
        return { ready: true, rows: 0 }
      }
      const source = sources.find(item => item.table === progress.source)
      if (!source) throw migrationError('Search backfill source does not match the compiled schema.')
      const keys = source.id.split(', ')
      const cursor = progress.cursor as string[] | null
      const columns = keys.map(key => `r.${identity(key)}`).join(', ')
      const after = cursor ? `WHERE (${columns}) > (${keys.map((_, index) => '$' + (index + 2) + '::text').join(', ')})` : ''
      const records = await tx.unsafe(`
        WITH batch AS MATERIALIZED (
          SELECT r.* FROM ${qualified(String(state.source_schema), source.table)} r
          ${after} ORDER BY ${columns} LIMIT $1 FOR UPDATE OF r
        )
        SELECT jsonb_build_array(${keys.map(key => `batch.${identity(key)}`).join(', ')}) AS cursor,
          ${dbObject(source.handler)}(to_jsonb(batch.*), false)
        FROM batch ORDER BY ${keys.map(key => `batch.${identity(key)}`).join(', ')}
      `, [limit, ...(cursor ?? [])])
      const end = records.at(-1)?.cursor
      const done = records.length < limit
      await tx`UPDATE tbd_search.sources SET cursor = ${tx.json(end ?? cursor)}, done = ${done} WHERE source = ${source.table}`
      const [pending] = await tx`SELECT EXISTS (SELECT 1 FROM tbd_search.sources WHERE NOT done) AS incomplete`
      if (!pending?.incomplete) await tx`UPDATE tbd_search.state SET ready = true`
      return { ready: !pending?.incomplete, rows: records.length, source: source.table }
    })
  } finally { await client.end({ timeout: 5 }) }
}
