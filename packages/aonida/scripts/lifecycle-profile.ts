import assert from 'node:assert/strict'
import { MikroORM } from '@mikro-orm/postgresql'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { compilePostgresSchema, postgres } from '../src/database/postgres/index.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { diffSchema, migrate } from '../src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const size = Number(process.env.DOCUMENTS ?? 1000)
const edits = Number(process.env.EDITS ?? 65)
const locales = Number(process.env.LANGUAGES ?? 3)
assert(Number.isSafeInteger(size) && size > 0 && size <= 1000000, 'DOCUMENTS must be 1..1000000')
assert(Number.isSafeInteger(edits) && edits > 0 && edits <= 1000, 'EDITS must be 1..1000')
assert(Number.isSafeInteger(locales) && locales >= 1 && locales <= 3, 'LANGUAGES must be 1..3')
assert(process.env.AONIDA_TEST_POSTGRES_ADMIN_URL, 'Use an isolated PostgreSQL cluster')
const emit = (event: string, data: unknown) => console.log(JSON.stringify({ event, data }))
const configurations = [
  { name: 'neither', lifecycle: { drafts: false, revisions: false } },
  { name: 'history-only', lifecycle: { drafts: false, revisions: { max: 50 } } },
  { name: 'draft-only', lifecycle: { drafts: { autosave: { debounce: 1500, maxWait: 5000 } }, revisions: false } },
  { name: 'both', lifecycle: { drafts: { autosave: { debounce: 1500, maxWait: 5000 } }, revisions: { max: 50 } } },
] as const
for (const configuration of configurations) {
  await withDatabase(async (url, sql) => {
    const models = [{ id: 'lifecycle_posts', localization: 'field' as const,
      lifecycle: configuration.lifecycle,
      fields: [
        { name: 'title', type: 'text' as const, localized: true },
        { name: 'body', type: 'text' as const, localized: true },
        { name: 'slug', type: 'text' as const, localized: false },
      ],
    }]
    await migrate({ url, folder: playgroundMigrations })
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
    try { await orm.schema.create() } finally { await orm.close() }
    const plan = await diffSchema({ url, schema })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    assert.deepEqual(await diffSchema({ url, schema }), [])
    const app = await createAppServices({ models, database: postgres({ url, maxConnections: 4 }) })
    try {
      const model = 'lifecycle_posts'
      const locale = 'en'
      const drafts = Boolean(configuration.lifecycle.drafts)
      const history = Boolean(configuration.lifecycle.revisions)
      const revisions = history || drafts
      await sql`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`
      const empty = Number((await sql`SELECT pg_database_size(current_database()) bytes`)[0]!.bytes)
      for (let offset = 1; offset <= size; offset += 10000) {
        const end = Math.min(offset + 9999, size)
        await sql.begin(async tx => {
          if (drafts) await tx`INSERT INTO lifecycle_posts(id,slug,published_at)
            SELECT 'lifecycle_posts_01ma4s8p5qeqr90d71'||lpad(i::text,8,'0'),
              CASE WHEN i%5<3 THEN md5(i::text) END, CASE WHEN i%5<3 THEN now() END
            FROM generate_series(${offset}::int,${end}::int) i`
          else await tx`INSERT INTO lifecycle_posts(id,slug)
            SELECT 'lifecycle_posts_01ma4s8p5qeqr90d71'||lpad(i::text,8,'0'),md5(i::text)
            FROM generate_series(${offset}::int,${end}::int) i`
          await tx`CREATE TEMP TABLE batch ON COMMIT DROP AS
            SELECT 'translation-'||i||'-'||j id,'lifecycle_posts_01ma4s8p5qeqr90d71'||lpad(i::text,8,'0') parent_id,
              (ARRAY['en','pl','de'])[j] locale,(NOT ${drafts}::boolean OR i%5<3 AND j=1) live,md5(i::text) slug,
              md5(concat(i,':',j)) title,repeat(md5(concat(i,':',j)),16) body
            FROM generate_series(${offset}::int,${end}::int) i CROSS JOIN generate_series(1,${locales}::int) j
            WHERE j=1 OR i%j=0`
          if (drafts) await tx`INSERT INTO lifecycle_posts_locales(id,parent_id,locale,title,body,published_at)
            SELECT id,parent_id,locale,CASE WHEN live THEN title END,CASE WHEN live THEN body END,
              CASE WHEN live THEN now() END FROM batch`
          else await tx`INSERT INTO lifecycle_posts_locales(id,parent_id,locale,title,body)
            SELECT id,parent_id,locale,title,body FROM batch`
          if (revisions) await tx`INSERT INTO lifecycle_posts_revisions(id,document_id,locale,status,operation,version,base_version,snapshot)
            SELECT id,parent_id,locale,CASE WHEN live THEN 'historical' ELSE 'draft' END,
              CASE WHEN live AND ${drafts} THEN 'publish' ELSE 'create' END,1,CASE WHEN NOT live THEN 0 END,
              jsonb_build_object('slug',slug,'title',title,'body',body) FROM batch WHERE NOT live OR ${history}`
        })
      }
      await sql`ANALYZE`
      const initial = Number((await sql`SELECT pg_database_size(current_database()) bytes`)[0]!.bytes)
      const storage = revisions ? await sql`SELECT status,count(*),sum(pg_column_size(snapshot)) payload,
        pg_total_relation_size('lifecycle_posts_revisions') bytes FROM lifecycle_posts_revisions GROUP BY status` : []
      const control = await app.api.create({ model, locale, data: { title: 'Control', slug: 'control', body: 'x'.repeat(512) } })
      const key = { model, locale, id: control.id }
      let version = control.version
      const pinned = history ? (await app.api.findRevisions(key)).results[0]!.id : undefined
      if (pinned) await app.api.setRevisionCheckpoint({ ...key, revisionId: pinned, name: 'Baseline' })
      const stats = async () => (await sql`SELECT pg_current_wal_insert_lsn() lsn,sum(calls) calls
        FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())`)[0]!
      const before = await stats()
      const writes: number[] = []
      const update = (title: string) => app.api.update({ ...key, ...(version ? { expectedVersion: version } : {}),
        ...(drafts ? { mode: 'autosave' as const } : {}), data: { title } })
      for (let i = 0; i < edits; i++) {
        const at = performance.now()
        version = (await update('Changed ' + i)).version
        writes.push(performance.now() - at)
      }
      const after = await stats()
      const wal = await sql`SELECT pg_wal_lsn_diff(${after.lsn}::pg_lsn,${before.lsn}::pg_lsn) bytes`
      if (drafts) assert.equal((await update('Changed ' + (edits - 1))).version, version)
      if (pinned) assert.equal((await app.api.findRevision({ ...key, revisionId: pinned }))?.snapshot.title, 'Control')
      const rows = revisions ? await sql`SELECT status,count(*) n FROM lifecycle_posts_revisions
        WHERE document_id=${key.id} GROUP BY status` : []
      const reads: number[] = []
      for (let i = 0; i < 20; i++) {
        const at = performance.now()
        assert.equal((await app.api.findById(key))?.title, 'Changed ' + (edits - 1))
        reads.push(performance.now() - at)
      }
      const race = await Promise.allSettled([update('Left'), update('Right')])
      const outcomes = race.map(r => r.status === 'fulfilled' ? 'saved' : r.reason.code)
      if (version) assert.equal(outcomes.filter(item => item === 'saved').length, 1)
      const median = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)]
      emit('profile', { name: configuration.name, size, locales, edits, initial, growth: initial - empty, storage, rows,
        writeMs: median([...writes]), readMs: median(reads), beforeLimit: median(writes.slice(0, 40)),
        afterLimit: median(writes.slice(51)), calls: Number(after.calls) - Number(before.calls) - 1,
        wal: wal[0]!.bytes, outcomes })
      assert.deepEqual(await diffSchema({ url, schema }), [])
    } finally { await app.close() }
  })
}
