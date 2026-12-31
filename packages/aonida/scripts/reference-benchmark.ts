import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Pool, type PoolClient } from 'pg'
import { createAppServices, compileAppSchema } from '../src/application/app-services.js'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { MikroORM } from '@mikro-orm/postgresql'

/**
 * Bounded, disposable PostgreSQL comparison for strong-reference persistence.
 * Run with AONIDA_REFERENCE_BENCH_ADMIN_URL pointing at a loopback postgres
 * database. The script creates and drops only its uniquely named database.
 */
const adminUrlText = process.env.AONIDA_REFERENCE_BENCH_ADMIN_URL
if (!adminUrlText) throw new Error('Set AONIDA_REFERENCE_BENCH_ADMIN_URL to a loopback PostgreSQL admin URL.')
const adminUrl = new URL(adminUrlText)
if (!['postgres:', 'postgresql:'].includes(adminUrl.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(adminUrl.hostname) ||
    !['/postgres', '/template1'].includes(adminUrl.pathname) || adminUrl.search || adminUrl.hash) {
  throw new Error('The benchmark only accepts a loopback admin URL for /postgres or /template1 without query options.')
}
const size = Number(process.env.AONIDA_REFERENCE_BENCH_DOCUMENTS ?? 2500)
if (!Number.isSafeInteger(size) || size < 100 || size > 100000) throw new Error('Document count must be between 100 and 100,000.')
const rawOnly = process.env.AONIDA_REFERENCE_BENCH_RAW_ONLY === '1'
if (size > 20000 && !rawOnly) throw new Error('Framework API setup is capped at 20,000 documents; use raw-only mode for larger SQL fixtures.')
const database = `aonida_ref_bench_${randomUUID().replaceAll('-', '')}`
const admin = new Pool({ connectionString: adminUrlText, max: 1 })
await admin.query(`CREATE DATABASE "${database}"`)
const url = new URL(database, adminUrl).href
const pool = new Pool({ connectionString: url, max: 8 })

type Variant = 'fk' | 'unchecked' | 'source-index' | 'shared-index' | 'legacy-page-scan'
const variants: readonly Variant[] = size > 20000
  ? ['fk', 'unchecked', 'source-index', 'shared-index']
  : ['fk', 'unchecked', 'source-index', 'shared-index', 'legacy-page-scan']
const samples = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0
  return { count: values.length, p50Ms: +at(.50).toFixed(3), p95Ms: +at(.95).toFixed(3), p99Ms: +at(.99).toFixed(3), meanMs: +(values.reduce((a, b) => a + b, 0) / Math.max(1, values.length)).toFixed(3) }
}

async function timed<T>(run: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now(); const value = await run(); return { value, ms: performance.now() - start }
}
async function transaction<T>(client: PoolClient, run: () => Promise<T>): Promise<T> {
  await client.query('BEGIN')
  try { const result = await run(); await client.query('COMMIT'); return result }
  catch (error) { await client.query('ROLLBACK'); throw error }
}
async function benchmarkCurrentApp() {
  const migrationFolder = fileURLToPath(new URL('../../../apps/playground/migrations', import.meta.url))
  await migrate({ url, folder: migrationFolder })
  const models = [
    { id: 'benchmark_targets', localization: 'field' as const, lifecycle: { drafts: true, revisions: true }, fields: [{ name: 'title', type: 'text' as const, localized: true }] },
    { id: 'benchmark_sources', localization: 'field' as const, lifecycle: { drafts: true, revisions: true }, fields: [
      { name: 'title', type: 'text' as const, localized: true },
      { name: 'author', type: 'relationship' as const, relationTo: 'benchmark_targets', localized: false },
      { name: 'related', type: 'relationship' as const, relationTo: 'benchmark_targets', hasMany: true, localized: false },
    ] },
  ]
  const compiled = compilePostgresSchema(compileAppSchema({ models }))
  const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(compiled), pool: { min: 0, max: 2 } })
  try { await orm.schema.create() } finally { await orm.close() }
  const app = await createAppServices({ models, database: postgres({ url, maxConnections: 8 }) })
  try {
    await app.project.initialize({ projectName: 'Reference benchmark', locale: { code: 'en', label: 'English' } })
    // The Playground migrations seed the authoritative locale registry.
    const targets: string[] = []
    for (let index = 0; index < size; index++) {
      const target = await app.api.create({ model: 'benchmark_targets', locale: 'en', data: { title: `Target ${index}` } })
      const [targetLifecycle] = await app.api.getLifecycleMetadata({ model: 'benchmark_targets', ids: [target.id] })
      await app.api.publish({ model: 'benchmark_targets', id: target.id, locale: 'en', expectedVersion: targetLifecycle!.version })
      targets.push(target.id)
    }
    const sources: string[] = []
    for (let index = 0; index < size; index++) {
      const source = await app.api.create({ model: 'benchmark_sources', locale: 'en', data: {
        title: `Source ${index}`, author: targets[index]!, related: [targets[(index + 7) % size]!, targets[(index + 31) % size]!],
      } })
      if (source.version === undefined) throw Error('Expected document version')
      await app.api.createLocale({ model: 'benchmark_sources', id: source.id, locale: 'pl', expectedVersion: source.version, data: { title: `Źródło ${index}` } })
      if (index % 5 === 0) {
        const [lifecycle] = await app.api.getLifecycleMetadata({ model: 'benchmark_sources', ids: [source.id] })
        await app.api.publish({ model: 'benchmark_sources', id: source.id, locale: 'en', expectedVersion: lifecycle!.version })
      }
      sources.push(source.id)
    }
    await app.api.reindexReferences({ model: 'benchmark_sources', context: { actor: { type: 'system', id: 'reference-benchmark' } } })
    const incomingDraft: number[] = [], incomingPublished: number[] = [], outgoing: number[] = [], inserts: number[] = [], updates: number[] = [], filterSortPage: number[] = []
    for (let index = 0; index < 40; index++) {
      const start = performance.now()
      await app.api.inspectDependencies({ model: 'benchmark_targets', id: targets[index]!, stage: 'draft', direction: 'incoming' })
      incomingDraft.push(performance.now() - start)
      if (index % 5 === 0) {
        const publishedStart = performance.now()
        await app.api.inspectDependencies({ model: 'benchmark_targets', id: targets[index]!, stage: 'published', direction: 'incoming' })
        incomingPublished.push(performance.now() - publishedStart)
      }
      const outgoingStart = performance.now()
      await app.api.inspectDependencies({ model: 'benchmark_sources', id: sources[index]!, stage: 'draft', direction: 'outgoing' })
      outgoing.push(performance.now() - outgoingStart)
      const insertStart = performance.now()
      await app.api.create({ model: 'benchmark_sources', locale: 'en', data: { title: `Sample ${index}`, author: targets[index]!, related: [] } })
      inserts.push(performance.now() - insertStart)
      const updateStart = performance.now()
      const [lifecycle] = await app.api.getLifecycleMetadata({ model: 'benchmark_sources', ids: [sources[index]!] })
      await app.api.update({ model: 'benchmark_sources', id: sources[index]!, locale: 'en', expectedVersion: lifecycle!.version, data: { author: targets[(index + 1) % size]! } })
      updates.push(performance.now() - updateStart)
      const filterStart = performance.now()
      await app.api.find({ model: 'benchmark_sources', locale: 'en', stage: 'draft', where: { author: { eq: targets[index]! } }, sort: ['title'], pagination: { page: 1, limit: 30 } })
      filterSortPage.push(performance.now() - filterStart)
    }
    return { documents: size, locales: ['en', 'pl'], publishedProjection: 'one fifth of source documents published in en', implementation: 'createAppServices + LocalAPI + PostgreSQL', incomingDraftIntegrityScan: samples(incomingDraft), incomingPublishedIntegrityScan: samples(incomingPublished), outgoingReferenceRead: samples(outgoing), singleCreate: samples(inserts), referenceUpdate: samples(updates), referenceFilterSortPage: samples(filterSortPage) }
  } finally { await app.close() }
}

async function setup(variant: Variant) {
  const schema = `bench_${variant.replaceAll('-', '_')}`
  await pool.query(`CREATE SCHEMA ${schema}`)
  await pool.query(`CREATE TABLE ${schema}.targets (id text PRIMARY KEY, sort_value integer NOT NULL, locale text NOT NULL)`)
  if (variant === 'fk' || variant === 'unchecked' || variant === 'legacy-page-scan') {
    const fk = variant === 'fk' ? ' REFERENCES ' + schema + '.targets(id) ON DELETE RESTRICT' : ''
    await pool.query(`CREATE TABLE ${schema}.sources (id text PRIMARY KEY, author_id text${fk}, category_id text${fk}, locale text NOT NULL, body jsonb NOT NULL DEFAULT '{}'::jsonb)`)
    await pool.query(`CREATE TABLE ${schema}.related (source_id text NOT NULL REFERENCES ${schema}.sources(id) ON DELETE CASCADE, target_id text NOT NULL${variant === 'fk' ? ` REFERENCES ${schema}.targets(id) ON DELETE RESTRICT` : ''}, locale text NOT NULL, PRIMARY KEY(source_id,target_id,locale))`)
    await pool.query(`CREATE INDEX ON ${schema}.sources(author_id)`)
    await pool.query(`CREATE INDEX ON ${schema}.sources(category_id)`)
    await pool.query(`CREATE INDEX ON ${schema}.related(target_id,locale)`)
  } else {
    await pool.query(`CREATE TABLE ${schema}.sources (id text PRIMARY KEY, locale text NOT NULL, body jsonb NOT NULL DEFAULT '{}'::jsonb)`)
    if (variant === 'source-index') {
      await pool.query(`CREATE TABLE ${schema}.source_references (source_id text NOT NULL REFERENCES ${schema}.sources(id) ON DELETE CASCADE, target_model text NOT NULL, target_id text NOT NULL, field_path text NOT NULL, stage text NOT NULL, locale text, PRIMARY KEY(source_id,target_model,target_id,field_path,stage,locale))`)
      await pool.query(`CREATE INDEX ON ${schema}.source_references(target_model,target_id,stage,locale)`)
      await pool.query(`CREATE INDEX ON ${schema}.source_references(source_id)`)
    } else {
      await pool.query(`CREATE TABLE ${schema}.reference_index (source_model text NOT NULL, source_id text NOT NULL, target_model text NOT NULL, target_id text NOT NULL, field_path text NOT NULL, stage text NOT NULL, locale text, PRIMARY KEY(source_model,source_id,target_model,target_id,field_path,stage,locale))`)
      await pool.query(`CREATE INDEX ON ${schema}.reference_index(target_model,target_id,stage,locale)`)
      await pool.query(`CREATE INDEX ON ${schema}.reference_index(source_model,source_id)`)
    }
  }
  await pool.query(`INSERT INTO ${schema}.targets SELECT 'target-' || g, g % 1000, CASE WHEN g % 2 = 0 THEN 'en' ELSE 'pl' END FROM generate_series(1,$1) g`, [size])
  if (variant === 'fk' || variant === 'unchecked' || variant === 'legacy-page-scan') {
    const ref1 = 'author_id'
    await pool.query(`INSERT INTO ${schema}.sources(id,${ref1},category_id,locale,body) SELECT 'source-'||g, 'target-'||(g%$1+1), 'target-'||((g+7)%$1+1), CASE WHEN g%2=0 THEN 'en' ELSE 'pl' END, jsonb_build_object('refs',jsonb_build_array('target-'||(g%$1+1),'target-'||((g+7)%$1+1))) FROM generate_series(1,$2) g`, [size, size])
    await pool.query(`INSERT INTO ${schema}.related SELECT 'source-'||g, 'target-'||((g+31)%$1+1), CASE WHEN g%2=0 THEN 'en' ELSE 'pl' END FROM generate_series(1,$2) g`, [size, size])
  } else {
    await pool.query(`INSERT INTO ${schema}.sources SELECT 'source-'||g, CASE WHEN g%2=0 THEN 'en' ELSE 'pl' END, '{}'::jsonb FROM generate_series(1,$1) g`, [size])
    const table = variant === 'source-index' ? 'source_references' : 'reference_index'
    const prefix = variant === 'source-index' ? '(source_id,target_model,target_id,field_path,stage,locale)' : '(source_model,source_id,target_model,target_id,field_path,stage,locale)'
    const select = variant === 'source-index'
      ? `SELECT 'source-'||g,'authors','target-'||(g%$1+1),'author','draft',CASE WHEN g%2=0 THEN 'en' ELSE 'pl' END FROM generate_series(1,$2) g UNION ALL SELECT 'source-'||g,'categories','target-'||((g+7)%$1+1),'categories','draft',CASE WHEN g%2=0 THEN 'en' ELSE 'pl' END FROM generate_series(1,$2) g UNION ALL SELECT 'source-'||g,'categories','target-'||((g+31)%$1+1),'related','draft',CASE WHEN g%2=0 THEN 'en' ELSE 'pl' END FROM generate_series(1,$2) g`
      : `SELECT 'articles','source-'||g,'authors','target-'||(g%$1+1),'author','draft',CASE WHEN g%2=0 THEN 'en' ELSE 'pl' END FROM generate_series(1,$2) g UNION ALL SELECT 'articles','source-'||g,'categories','target-'||((g+7)%$1+1),'categories','draft',CASE WHEN g%2=0 THEN 'en' ELSE 'pl' END FROM generate_series(1,$2) g UNION ALL SELECT 'articles','source-'||g,'categories','target-'||((g+31)%$1+1),'related','draft',CASE WHEN g%2=0 THEN 'en' ELSE 'pl' END FROM generate_series(1,$2) g`
    await pool.query(`INSERT INTO ${schema}.${table}${prefix} ${select}`, [size, size])
  }
  return schema
}

async function runVariant(variant: Variant) {
  const schema = await setup(variant)
  let roundTrips = 0
  const query = async (client: Pool | PoolClient, text: string, values?: readonly unknown[]) => { roundTrips++; return client.query(text, values as unknown[] | undefined) }
  const single: number[] = []
  for (let i = 0; i < 80; i++) {
    const result = await timed(async () => {
      const client = await pool.connect()
      try { await transaction(client, async () => {
        const sourceId = `single-${variant}-${i}`
        const targetId = `target-${(i % size) + 1}`
        if (variant === 'source-index' || variant === 'shared-index') {
          const index = variant === 'source-index' ? 'source_references' : 'reference_index'
          const targetRefs = [['authors', `target-${(i % size) + 1}`], ['categories', `target-${(i + 7) % size + 1}`], ['categories', `target-${(i + 31) % size + 1}`]] as const
          const targetIds = targetRefs.map(([, id]) => id)
          await query(client, `INSERT INTO ${schema}.sources VALUES ($1,'en','{}')`, [sourceId])
          const lockKeys = targetRefs.map(([model, id]) => `${model}:${id}`).sort()
          await query(client, `SELECT pg_advisory_xact_lock_shared(hashtextextended(lock_key,0)) FROM unnest($1::text[]) AS refs(lock_key) ORDER BY lock_key`, [lockKeys])
          const present = await query(client, `SELECT count(*)::int AS count FROM ${schema}.targets WHERE id=ANY($1::text[])`, [[...new Set(targetIds)]])
          if (present.rows[0]?.count !== new Set(targetIds).size) throw new Error('Reference target disappeared during the benchmark assignment.')
          const refs = variant === 'source-index'
            ? `($1,'authors',$2,'author','draft','en'),($1,'categories',$3,'categories','draft','en'),($1,'categories',$4,'related','draft','en')`
            : `('articles',$1,'authors',$2,'author','draft','en'),('articles',$1,'categories',$3,'categories','draft','en'),('articles',$1,'categories',$4,'related','draft','en')`
          await query(client, `INSERT INTO ${schema}.${index} VALUES ${refs}`, [sourceId, ...targetIds])
        } else {
          const categoryId = `target-${(i + 7) % size + 1}`
          await query(client, `INSERT INTO ${schema}.sources(id,author_id,category_id,locale) VALUES ($1,$2,$3,'en')`, [sourceId,targetId,categoryId])
          await query(client, `INSERT INTO ${schema}.related VALUES ($1,$2,'en')`, [sourceId, `target-${(i + 31) % size + 1}`])
          if (variant !== 'fk') {
            await query(client, `SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))`, [`authors:${targetId}`])
            await query(client, `SELECT 1 FROM ${schema}.targets WHERE id=$1`, [targetId])
          }
        }
      }) } finally { client.release() }
    })
    single.push(result.ms)
  }
  const batch = await timed(async () => {
    const client = await pool.connect()
    try { await transaction(client, async () => {
      for (let base = 0; base < 500; base += 100) {
        const values: string[] = [], params: unknown[] = []
        for (let i = base; i < base + 100; i++) {
          if (variant === 'source-index' || variant === 'shared-index') {
            values.push(`($${params.length + 1},'en','{}')`); params.push(`batch-${variant}-${i}`)
          } else {
            values.push(`($${params.length + 1},$${params.length + 2},$${params.length + 2},'en')`); params.push(`batch-${variant}-${i}`, `target-${(i % size) + 1}`)
          }
        }
        if (variant === 'source-index' || variant === 'shared-index') {
          await query(client, `INSERT INTO ${schema}.sources VALUES ${values.join(',')}`, params)
          const index = variant === 'source-index' ? 'source_references' : 'reference_index'
          const targetRefs: string[] = []
          for (let i = base; i < base + 100; i++) targetRefs.push(`authors:target-${(i % size) + 1}`, `categories:target-${(i + 7) % size + 1}`, `categories:target-${(i + 31) % size + 1}`)
          const lockKeys = [...new Set(targetRefs)].sort()
          await query(client, `SELECT pg_advisory_xact_lock_shared(hashtextextended(lock_key,0)) FROM unnest($1::text[]) AS refs(lock_key) ORDER BY lock_key`, [lockKeys])
          const targetIds = [...new Set(lockKeys.map(key => key.slice(key.indexOf(':') + 1)))]
          const present = await query(client, `SELECT count(*)::int AS count FROM ${schema}.targets WHERE id=ANY($1::text[])`, [targetIds])
          if (present.rows[0]?.count !== targetIds.length) throw new Error('Reference target disappeared during the benchmark batch.')
          const refs: string[] = [], refParams: unknown[] = []
          for (let i = base; i < base + 100; i++) {
            const sourceId = `batch-${variant}-${i}`
            for (const [model, path, offset] of [['authors','author',0],['categories','categories',7],['categories','related',31]] as const) {
              const targetId = `target-${(i + offset) % size + 1}`
              if (variant === 'source-index') {
                refs.push(`($${refParams.length + 1},$${refParams.length + 2},$${refParams.length + 3},$${refParams.length + 4},'draft','en')`)
                refParams.push(sourceId, model, targetId, path)
              } else {
                refs.push(`('articles',$${refParams.length + 1},$${refParams.length + 2},$${refParams.length + 3},$${refParams.length + 4},'draft','en')`)
                refParams.push(sourceId, model, targetId, path)
              }
            }
          }
          await query(client, `INSERT INTO ${schema}.${index} VALUES ${refs.join(',')}`, refParams)
        } else {
          await query(client, `INSERT INTO ${schema}.sources(id,author_id,category_id,locale) VALUES ${values.join(',')}`, params)
          const relatedValues: string[] = [], relatedParams: unknown[] = []
          for (let i = base; i < base + 100; i++) {
            relatedValues.push(`($${relatedParams.length + 1},$${relatedParams.length + 2},'en')`)
            relatedParams.push(`batch-${variant}-${i}`, `target-${(i + 31) % size + 1}`)
          }
          await query(client, `INSERT INTO ${schema}.related VALUES ${relatedValues.join(',')}`, relatedParams)
        }
      }
    }) } finally { client.release() }
  })
  const update: number[] = [], incoming: number[] = [], outgoing: number[] = [], populate: number[] = [], filterPage: number[] = [], dependencyChecks: number[] = []
  for (let i = 0; i < 100; i++) {
    const sourceId = `source-${(i % size) + 1}`, targetId = `target-${(i * 3 % size) + 1}`
    const updateResult = await timed(async () => {
      const client = await pool.connect()
      try { await transaction(client, async () => {
        if (variant === 'source-index' || variant === 'shared-index') {
          await query(client, `SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))`, [`authors:${targetId}`])
          await query(client, `SELECT 1 FROM ${schema}.targets WHERE id=$1`, [targetId])
          const table = variant === 'source-index' ? 'source_references' : 'reference_index'
          const owner = variant === 'shared-index' ? `source_model='articles' AND ` : ''
          await query(client, `DELETE FROM ${schema}.${table} WHERE ${owner}source_id=$1 AND target_model='authors' AND field_path='author'`, [sourceId])
          if (variant === 'source-index') await query(client, `INSERT INTO ${schema}.source_references VALUES ($1,'authors',$2,'author','draft','en')`, [sourceId,targetId])
          else await query(client, `INSERT INTO ${schema}.reference_index VALUES ('articles',$1,'authors',$2,'author','draft','en')`, [sourceId,targetId])
        } else {
          if (variant !== 'fk') {
            await query(client, `SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))`, [`authors:${targetId}`])
            await query(client, `SELECT 1 FROM ${schema}.targets WHERE id=$1`, [targetId])
          }
          await query(client, `UPDATE ${schema}.sources SET author_id=$2 WHERE id=$1`, [sourceId,targetId])
        }
      }) } finally { client.release() }
    })
    update.push(updateResult.ms)
    const refTable = variant === 'source-index' ? 'source_references' : variant === 'shared-index' ? 'reference_index' : undefined
    const incomingResult = await timed(async () => {
      if (variant === 'legacy-page-scan') {
        // Retain a legacy full-scan comparator: page source identities and load each page's
        // snapshots, then extract references in application code instead of using an index.
        let matches = 0
        for (let offset = 0; offset < size; offset += 100) {
          const ids = await query(pool, `SELECT id FROM ${schema}.sources ORDER BY id LIMIT 100 OFFSET $1`, [offset])
          const page = ids.rows.map(row => row.id)
          if (!page.length) break
          const snapshots = await query(pool, `SELECT author_id,category_id FROM ${schema}.sources WHERE id = ANY($1::text[])`, [page])
          matches += snapshots.rows.filter(row => row.author_id === targetId || row.category_id === targetId).length
        }
        return { rowCount: matches, rows: [] }
      }
      return query(pool, refTable
        ? `SELECT source_id FROM ${schema}.${refTable} WHERE target_model='authors' AND target_id=$1 AND stage='draft' AND locale='en' LIMIT 100`
        : `SELECT id FROM ${schema}.sources WHERE author_id=$1 LIMIT 100`, [targetId])
    })
    incoming.push(incomingResult.ms)
    const dependency = await timed(async () => {
      const client = await pool.connect()
      try { await transaction(client, async () => {
        if (variant === 'source-index' || variant === 'shared-index' || variant === 'legacy-page-scan') {
          await query(client, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, [`authors:${targetId}`])
        }
        if (variant === 'source-index' || variant === 'shared-index') {
          const index = variant === 'source-index' ? 'source_references' : 'reference_index'
          await query(client, `SELECT 1 FROM ${schema}.${index} WHERE target_model='authors' AND target_id=$1 AND stage='draft' LIMIT 1`, [targetId])
        } else if (variant === 'legacy-page-scan') {
          let found = false
          for (let offset = 0; offset < size && !found; offset += 100) {
            const ids = await query(client, `SELECT id FROM ${schema}.sources ORDER BY id LIMIT 100 OFFSET $1`, [offset])
            const page = ids.rows.map(row => row.id)
            if (!page.length) break
            const records = await query(client, `SELECT author_id,category_id FROM ${schema}.sources WHERE id=ANY($1::text[])`, [page])
            found = records.rows.some(row => row.author_id === targetId || row.category_id === targetId)
          }
          if (!found) await query(client, `SELECT 1 FROM ${schema}.related WHERE target_id=$1 LIMIT 1`, [targetId])
        } else if (variant === 'fk') {
          await query(client, `SELECT EXISTS (SELECT 1 FROM ${schema}.sources WHERE author_id=$1 OR category_id=$1) OR EXISTS (SELECT 1 FROM ${schema}.related WHERE target_id=$1)`, [targetId])
        } else {
          await query(client, `SELECT EXISTS (SELECT 1 FROM ${schema}.sources WHERE author_id=$1 OR category_id=$1) OR EXISTS (SELECT 1 FROM ${schema}.related WHERE target_id=$1)`, [targetId])
        }
      }) } finally { client.release() }
    })
    dependencyChecks.push(dependency.ms)
    const outgoingResult = await timed(() => query(pool, refTable
      ? `SELECT target_id FROM ${schema}.${refTable} WHERE ${variant === 'shared-index' ? "source_model='articles' AND " : ''}source_id=$1 AND target_model='authors'`
      : `SELECT author_id AS target_id FROM ${schema}.sources WHERE id=$1`, [sourceId]))
    outgoing.push(outgoingResult.ms)
    const populateResult = await timed(() => query(pool, variant === 'source-index' || variant === 'shared-index'
      ? `SELECT s.id,t.id target_id,t.sort_value FROM ${schema}.sources s JOIN ${schema}.${refTable} r ON ${variant === 'shared-index' ? "r.source_model='articles' AND " : ''}r.source_id=s.id AND r.target_model='authors' JOIN ${schema}.targets t ON t.id=r.target_id WHERE s.id=$1 LIMIT 20`
      : `SELECT s.id,t.id target_id,t.sort_value FROM ${schema}.sources s JOIN ${schema}.targets t ON t.id=s.author_id WHERE s.id=$1 LIMIT 20`, [sourceId]))
    populate.push(populateResult.ms)
    const filterResult = await timed(() => query(pool, variant === 'source-index' || variant === 'shared-index'
      ? `SELECT s.id,t.sort_value FROM ${schema}.sources s JOIN ${schema}.${refTable} r ON ${variant === 'shared-index' ? "r.source_model='articles' AND " : ''}r.source_id=s.id AND r.target_model='authors' JOIN ${schema}.targets t ON t.id=r.target_id WHERE t.locale='en' ORDER BY t.sort_value,s.id LIMIT 30 OFFSET 100`
      : `SELECT s.id,t.sort_value FROM ${schema}.sources s JOIN ${schema}.targets t ON t.id=s.author_id WHERE t.locale='en' ORDER BY t.sort_value,s.id LIMIT 30 OFFSET 100`, []))
    filterPage.push(filterResult.ms)
  }
  const explain = await query(pool, variant === 'source-index'
    ? `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT source_id FROM ${schema}.source_references WHERE target_model='authors' AND target_id='target-1' AND stage='draft' AND locale='en'`
    : variant === 'shared-index'
      ? `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT source_id FROM ${schema}.reference_index WHERE target_model='authors' AND target_id='target-1' AND stage='draft' AND locale='en'`
      : variant === 'legacy-page-scan'
        ? `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id FROM ${schema}.sources WHERE body->'refs' ? 'target-1'`
        : `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id FROM ${schema}.sources WHERE author_id='target-1'`)
  const filterExplain = await query(pool, variant === 'source-index' || variant === 'shared-index'
    ? `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT s.id,t.sort_value FROM ${schema}.sources s JOIN ${schema}.${variant === 'source-index' ? 'source_references' : 'reference_index'} r ON r.source_id=s.id AND r.target_model='authors' JOIN ${schema}.targets t ON t.id=r.target_id WHERE t.locale='en' ORDER BY t.sort_value,s.id LIMIT 30 OFFSET 100`
    : `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT s.id,t.sort_value FROM ${schema}.sources s JOIN ${schema}.targets t ON t.id=s.author_id WHERE t.locale='en' ORDER BY t.sort_value,s.id LIMIT 30 OFFSET 100`)
  const footprint = await query(pool, `SELECT pg_total_relation_size(quote_ident(schemaname)||'.'||quote_ident(tablename)) AS bytes FROM pg_tables WHERE schemaname=$1`, [schema])
  const plans = JSON.stringify(explain.rows[0]?.['QUERY PLAN'] ?? [])
  const writers = await timed(async () => {
    let next = 0
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < 100) {
        const index = next++, sourceId = `source-${(index % size) + 1}`, targetId = `target-${(index * 11 % size) + 1}`
        const client = await pool.connect()
        try { await transaction(client, async () => {
          if (variant === 'source-index' || variant === 'shared-index') {
            await query(client, `SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))`, [`authors:${targetId}`])
            await query(client, `SELECT 1 FROM ${schema}.targets WHERE id=$1`, [targetId])
            const table = variant === 'source-index' ? 'source_references' : 'reference_index'
            await query(client, `UPDATE ${schema}.${table} SET target_id=$2 WHERE source_id=$1 AND target_model='authors' AND field_path='author'`, [sourceId,targetId])
          } else {
            if (variant !== 'fk') {
              await query(client, `SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))`, [`authors:${targetId}`])
              await query(client, `SELECT 1 FROM ${schema}.targets WHERE id=$1`, [targetId])
            }
            await query(client, `UPDATE ${schema}.sources SET author_id=$2 WHERE id=$1`, [sourceId,targetId])
          }
        }) } finally { client.release() }
      }
    }))
  })
  return { variant, documents: size, roundTrips, singleInsert: samples(single), batch500Ms: +batch.ms.toFixed(3), referenceUpdate: samples(update), concurrentWriters100Ms: +writers.ms.toFixed(3), incomingLookup: samples(incoming), outgoingLookup: samples(outgoing), relatedPopulation: samples(populate), filterSortPage: samples(filterPage), deletionDependencyCheck: samples(dependencyChecks), bytes: footprint.rows.reduce((total, row) => total + Number(row.bytes), 0), incomingPlan: plans, filterSortPlan: JSON.stringify(filterExplain.rows[0]?.['QUERY PLAN'] ?? []) }
}

try {
  const output = []
  for (const variant of variants) output.push(await runVariant(variant))
  const actual = rawOnly ? undefined : await benchmarkCurrentApp()
  console.log(JSON.stringify({ postgres: (await pool.query('SHOW server_version')).rows[0]?.server_version, documents: size, rawVariants: output,
    ...(actual ? { actualCurrentApp: actual } : { actualCurrentApp: 'skipped by AONIDA_REFERENCE_BENCH_RAW_ONLY' }),
    ...(size > 20000 ? { legacyPageScan: 'omitted above 20,000 documents because it is an intentionally bounded full-table scan comparator' } : {}) }, null, 2))
} finally {
  await pool.end()
  await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`)
  await admin.end()
}
