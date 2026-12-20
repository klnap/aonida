import { memoryCache } from '../src/providers/cache/memory.js'
import { redisCache } from '../src/providers/cache/redis.js'
import { provisionCache } from '../src/database/postgres/content-cache.js'
import { createOrm, databaseOf, sql as fragment } from '../src/database/postgres/orm/index.js'
import { PostgresQueryCompiler, createQueryId } from 'kysely'
import { postgresDocuments } from '../../modules/content/postgres/documents.js'
import { compileSort, compileWhere } from '../../modules/content/query.js'
import type { Executor } from '../src/database/postgres/types.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { MikroORM } from '@mikro-orm/postgresql'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { compilePostgresSchema, postgres } from '../src/database/postgres/index.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { diffSchema, migrate } from '../src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

function setting(name: string, fallback: number, max: number) {
  const value = Number(process.env[name] ?? fallback)
  assert(Number.isSafeInteger(value) && value > 0 && value <= max, name)
  return value
}
assert(process.env.AONIDA_TEST_POSTGRES_ADMIN_URL, 'Reserve a disposable loopback cluster first')
const size = setting('DOCUMENTS', 1000, 1000000)
const locales = setting('LANGUAGES', 3, 5)
const saves = setting('SAVES', 10, 1000)
const seed = setting('SEED', 1534, 1000000)
const concurrency = setting('CLIENTS', 4, 32)
const fanout = setting('LINKS', 10, 100)
const emit = (event: string, data: unknown) => console.log(JSON.stringify({ event, data }))
// The large fixture models physical payloads, not operation logs or API write throughput.
const storageOnly = process.env.PROFILE === 'storage'
const publicProfile = process.env.PROFILE === 'cache'
const exposure = publicProfile ? { content: { public: true } } : {}
const searchable = publicProfile ? { content: { public: true, filter: ['equals' as const], sort: true } } : {}
const models = [
  ...(process.env.PROFILE === 'links' ? [{
    id: 'profile_orders', localization: 'none' as const,
    fields: [{ name: 'title', type: 'text' as const },
      { name: 'participants', type: 'relationship' as const, relationTo: 'profile_people', hasMany: true }],
  }] : []),
  {
    id: 'profile_people', ...exposure,
    localization: 'none' as const,
    fields: [{ name: 'name', type: 'text' as const, ...exposure }],
  },
  {
    id: 'profile_posts', ...exposure,
    localization: 'field' as const,
    lifecycle: { drafts: true, revisions: true },
    fields: [
      { name: 'title', type: 'text' as const, ...searchable, localized: true },
      { name: 'body', type: 'text' as const, ...searchable, localized: true },
      { name: 'slug', type: 'text' as const, ...searchable, localized: false },
      {
        name: 'author', ...exposure,
        type: 'relationship' as const,
        relationTo: 'profile_people',
        localized: false,
      },
      {
        name: 'credits', ...exposure,
        type: 'relationship' as const,
        relationTo: 'profile_people',
        hasMany: true,
        localized: false,
      },
    ],
  },
]
await withDatabase(async (url, sql) => {
  const measure = async (label: string) => {
    emit(label, {
      totals:
        await sql`SELECT pg_database_size(current_database()) bytes,pg_current_wal_insert_lsn() lsn`,
      relations:
        await sql`SELECT schemaname,relname,n_live_tup,n_dead_tup,pg_table_size(relid) data,
        pg_indexes_size(relid) indexes,pg_relation_size(relid) heap FROM pg_stat_user_tables ORDER BY 1,2`,
    })
  }
  emit('environment', {
    head: execFileSync('git', ['rev-parse', 'HEAD']).toString().trim(),
    size,
    seed,
    storageOnly,
    lifecycle: process.env.PROFILE === 'lifecycle',
    saves,
    locales,
    concurrency,
    fanout,
    runtime: process.version,
    database: await sql`SELECT current_database(),version()`,
    settings: await sql`SELECT name,setting,unit FROM pg_settings WHERE name IN
      ('shared_buffers','work_mem','fsync','synchronous_commit','full_page_writes','max_connections')`,
  })
  await measure('empty')
  await migrate({ url, folder: playgroundMigrations })
  await measure('playground')
  const schema = compilePostgresSchema(compileAppSchema({ models }))
  const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
  try {
    await orm.schema.create()
  } finally {
    await orm.close()
  }
  const plan = await diffSchema({ url, schema })
  await sql.begin(async (tx) => {
    for (const statement of plan) await tx.unsafe(statement)
  })
  assert.deepEqual(await diffSchema({ url, schema }), [])
  await measure('models')
  emit('catalog', {
    plan,
    objects: await sql`SELECT relname,relkind FROM pg_class WHERE relnamespace='public'::regnamespace
      AND relkind IN ('r','v','m','p') ORDER BY relname`,
    triggers: await sql`SELECT tgrelid::regclass,pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal`,
    indexes:
      await sql`SELECT indexdef FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog','information_schema')`,
    constraints:
      await sql`SELECT conrelid::regclass,pg_get_constraintdef(oid) FROM pg_constraint WHERE contype='f'`,
  })
  const mode = publicProfile ? process.env.CACHE ?? 'disabled' : 'disabled'
  assert(['disabled', 'memory', 'redis', 'multi'].includes(mode))
  const cache = mode === 'disabled' ? undefined : mode === 'memory' ? memoryCache() :
    redisCache({ namespace: crypto.randomUUID(), secret: crypto.randomUUID(), url: process.env.AONIDA_CACHE_REDIS_URL! })
  const instance = () => createAppServices({
    models, ...(cache && { providers: { cache } }),
    database: postgres({ url, maxConnections: concurrency }),
  })
  const app = await instance()
  let peer: typeof app | undefined
  try {
    const people: string[] = []
    for (let i = 0; i < fanout; i++)
      people.push(
        (await app.api.create({ model: 'profile_people', data: { name: 'Person ' + i } })).id,
      )
    const model = 'profile_posts'
    const locale = 'en'
    const post = await app.api.create({
      model,
      locale,
      data: {
        slug: 'control',
        title: 'Profile',
        body: 'Intro',
        author: people[0]!,
        credits: people,
      },
    })
    const key = { model, locale, id: post.id }
    const version = async () =>
      (await app.api.getLifecycleMetadata({ model, ids: [post.id] }))[0]!.version
    if (locales > 1)
      await app.api.createLocale({
        ...key,
        locale: 'pl',
        expectedVersion: await version(),
        data: { title: 'Profil' },
      })
    await app.api.publish({ ...key, expectedVersion: await version() })
    emit('control', {
      document: await sql`SELECT * FROM profile_posts`,
      pairs: await sql`SELECT * FROM profile_posts_profile_people`,
      projection:
        await sql`SELECT * FROM aonida_content.content_reference_index WHERE source_model='profile_posts'`,
      revisions: await sql`SELECT * FROM profile_posts_revisions`,
    })
    const times = async (
      label: string,
      count: number,
      run: (i: number) => Promise<unknown>,
      clients = 1,
    ) => {
      const ms: number[] = []
      const start = performance.now()
      await Promise.all(
        Array.from({ length: clients }, async (_, worker) => {
          for (let i = worker; i < count; i += clients) {
            const then = performance.now()
            await run(i)
            ms.push(performance.now() - then)
          }
        }),
      )
      emit(label, { clients, perSecond: (count * 1000) / (performance.now() - start), ms })
    }
    const body = Array.from({ length: 256 }, (_, i) => Bun.hash(seed + '-' + i).toString(36)).join(
      ' ',
    )
    await times('edits', saves, async (i) => {
      await app.api.update({ ...key, expectedVersion: await version(), data: { body: body + i } })
      if ([9, 99, 999].includes(i))
        emit(
          'history',
          await sql`SELECT count(*),sum(pg_column_size(snapshot)) payload,
        pg_total_relation_size('profile_posts_revisions') bytes,pg_current_wal_insert_lsn() lsn FROM profile_posts_revisions`,
        )
    })
    assert.equal((await app.api.findById({ ...key, stage: 'published' }))?.body, 'Intro')
    assert.equal((await app.api.findById({ ...key, stage: 'draft' }))?.body, body + (saves - 1))
    if (locales > 1) {
      assert.equal((await app.api.findById({ ...key, locale: 'pl' }))?.title, 'Profil')
      assert.equal(await app.api.findById({ ...key, locale: 'pl', stage: 'published' }), null)
    }
    await sql`INSERT INTO aonida_localization.cms_content_locales(code,label,direction)
      VALUES ('de','Deutsch','ltr'),('fr','Français','ltr'),('es','Español','ltr') ON CONFLICT DO NOTHING`
    if (!storageOnly) await sql`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`
    const queries = async () =>
      (
        await sql`SELECT sum(calls) n, sum(total_exec_time) execution,(SELECT dealloc FROM pg_stat_statements_info) evictions
      FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())`
      )[0]!
    const observe = async (
      label: string,
      count: number,
      run: (i: number) => Promise<unknown>,
    ) => {
      const start = (await sql`SELECT pg_current_wal_insert_lsn()::text lsn`)[0]!.lsn
      const before = await queries()
      await times(label, count, run)
      const after = await queries()
      emit(label + '-cost', {
        executionMs: Number(after.execution) - Number(before.execution),
        calls:
          before.evictions === after.evictions ? Number(after.n) - Number(before.n) - 1 : null,
        wal: (
          await sql`SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(),${start}::pg_lsn) bytes`
        )[0]!.bytes,
      })
    }
    if (process.env.PROFILE === 'pool') {
      // Comparative controls. The app and the isolated ORM probe use different
      // pools, so these distributions cannot be subtracted as exact stage costs.
      const probe = await createOrm({ url, maxConnections: concurrency })
      try {
        const db = databaseOf(probe.em)
        const compiler = new PostgresQueryCompiler()
        const point = () => fragment`SELECT id FROM profile_posts_records WHERE id=${key.id}`
        await db.execute(point())
        await times('compile-point', 500, async () => compiler.compileQuery(point().toOperationNode(), createQueryId()))
        await times('driver-point', 100, () => sql`SELECT id FROM profile_posts_records WHERE id=${key.id}`)
        await times('orm-point', 100, () => db.execute(point()))
        await times('transaction-point', 50, () => db.transaction(tx => tx.execute(point())))
        await times('application-point', 50, () => app.api.findById(key))
      } finally { await probe.close() }
      const snapshots: Record<string, unknown>[] = []
      const sample = async () => {
        const [row] = await sql`SELECT count(*)::int AS connections,
          count(*) FILTER (WHERE state='active')::int AS active,
          count(*) FILTER (WHERE wait_event_type='Lock')::int AS blocked,
          max(extract(epoch FROM clock_timestamp()-xact_start)*1000)::float AS oldest_ms
          FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()`
        snapshots.push(row!)
      }
      for (const clients of [1, concurrency, 3 * concurrency]) {
        snapshots.length = 0
        let running = true
        const monitoring = (async () => {
          while (running) { await sample(); await Bun.sleep(5) }
        })()
        try {
          await times('readers-' + clients, 120, () => app.api.findById(key), clients)
          const expectedVersion = await version()
          const race = await Promise.allSettled(Array.from({ length: clients }, (_, i) =>
            app.api.update({ ...key, expectedVersion, data: { title: 'Race ' + clients + '-' + i, credits: i % 2 ? people : [...people].reverse() } })))
          const results = race.map(r => r.status === 'fulfilled' ? 'saved' : r.reason.code)
          assert.equal(results.filter(result => result === 'saved').length, 1)
          emit('writers-' + clients, results)
        } finally { running = false; await monitoring }
        emit('pool-' + clients, [...snapshots])
      }
      const published = await version()
      await app.api.publish({ ...key, expectedVersion: published, includeShared: true })
      const revisionId = (await app.api.findRevisions(key)).results[0]!.id
      await observe('restore-discard', 10, async i => {
        await app.api.update({ ...key, expectedVersion: await version(), data: { title: 'Temp ' + i } })
        await app.api.discardDraft({ ...key, expectedVersion: await version() })
        await app.api.restoreRevision({ ...key, revisionId, expectedVersion: await version() })
      })
      const restricted = await createAppServices({
        models: models.map(entry => entry.id === model
          ? { ...entry, access: { read: { slug: { eq: 'control' } } } } : entry),
        database: postgres({ url, maxConnections: concurrency }),
      })
      try {
        assert.equal((await restricted.api.findById(key))?.id, key.id)
        await times('record-policy-point', 50, () => restricted.api.findById(key))
        const hidden = await app.api.create({ model, locale, data: { title: 'Denied', slug: 'private' } })
        assert.equal(await restricted.api.findById({ ...key, id: hidden.id }), null)
        assert.equal((await restricted.api.find({ model, locale })).results.length, 1)
      } finally { await restricted.close() }
      const owner = crypto.randomUUID()
      await sql`INSERT INTO auth."user" (id,name,email,"emailVerified") VALUES (${owner},'Publisher',${owner + '@example.test'},false)`
      await sql`INSERT INTO auth.cms_administrators (user_id,origin) VALUES (${owner},'first-administrator')`
      await sql`INSERT INTO auth.cms_users (user_id,first_name,last_name,status) VALUES (${owner},'Profile','Publisher','active')`
      const releaseDoc = await app.api.create({ model, locale, data: { title: 'Release', slug: 'release' } })
      const release = await app.contentReleases.create({ name: 'Concurrent release', entries: [{
        model, documentId: releaseDoc.id, operation: 'publish', locales: [locale], expectedVersion: releaseDoc.version!, includeShared: true,
      }] }, owner)
      const started = performance.now()
      const publishers = await Promise.allSettled([1, 2].map(() => app.contentReleases.publish(release.id, release.version, owner)))
      const outcomes = publishers.map(result => result.status === 'fulfilled' ? result.value.status : result.reason.code)
      emit('release-race', { outcomes, elapsed: performance.now() - started })
      assert.equal(outcomes.filter(value => value === 'completed').length, 1)
      assert.equal((await app.contentReleases.get(release.id))?.history?.length, 1)
      emit('pool-end', await sql`SELECT deadlocks,temp_bytes,numbackends FROM pg_stat_database WHERE datname=current_database()`)
      return
    }
    if (process.env.PROFILE === 'links') {
      assert(fanout >= 3)
      const model = 'profile_orders'
      const doc = await app.api.create({ model, data: { title: 'Order', participants: people } })
      const links = async () => sql`SELECT target_id, xmin::text AS written FROM profile_orders_profile_people
        WHERE field='participants' AND source_id=${doc.id} ORDER BY position`
      for (const change of ['stable', 'swap', 'reverse']) {
        const original = await links()
        let participants = people
        await observe(change, saves, async i => {
          participants = change === 'stable' || i % 2 ? people : change === 'swap'
            ? [people[1]!, people[0]!, ...people.slice(2)] : [...people].reverse()
          const saved = await app.api.update({ model, id: doc.id, data: { title: change + i, participants } })
          assert.deepEqual(saved.participants, participants)
        })
        const rows = await links()
        assert.deepEqual(rows.map(row => row.target_id), participants)
        emit(change + '-retained', rows.filter((row, i) => row.written === original[i]?.written).length)
      }
      emit('writes', await sql`SELECT left(query,140) statement,calls,rows,wal_bytes,total_exec_time FROM pg_stat_statements
        WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND query ILIKE '%participants%'
        ORDER BY total_exec_time DESC LIMIT 10`)
      return
    }
    if (process.env.PROFILE === 'lifecycle') {
      // Use only public writes so both storage layouts receive the same operations.
      const languages = ['en', 'pl', 'de', 'fr', 'es'].slice(0, locales)
      assert(size <= 1000, 'Use up to 1000 documents for the API lifecycle profile')
      const keys: { target: typeof key; expectedVersion: number }[] = []
      for (let i = 0; i < size; i++) {
        const doc = await app.api.create({
          model,
          locale,
          data: {
            slug: 'post-' + i,
            title: 'Title ' + i,
            body: body + i,
            author: people[0]!,
            credits: people,
          },
        })
        const target = { model, locale, id: doc.id }
        let expectedVersion = 1
        for (const [j, code] of languages.entries()) {
          if (!j || i % (j + 1)) continue
          await app.api.createLocale({
            ...target,
            locale: code,
            expectedVersion,
            data: { title: code + i, body: body + code + i },
          })
          expectedVersion++
        }
        keys.push({ target, expectedVersion })
      }
      await sql`ANALYZE`
      await measure('before-publication')
      await observe('publish', size, async (i) => {
        const entry = keys[i]!
        await app.api.publish({ ...entry.target, expectedVersion: entry.expectedVersion })
        entry.expectedVersion++
      })
      await observe('draft-write', size, async (i) => {
        const entry = keys[i]!
        await app.api.update({
          ...entry.target,
          expectedVersion: entry.expectedVersion,
          data: { title: 'Changed ' + i },
        })
        entry.expectedVersion++
      })
      await sql`ANALYZE`
      for (const stage of ['draft', 'published'] as const) {
        const read = async (i: number) => app.api.findById({ ...keys[i % size]!.target, stage })
        const list = () => app.api.find({ model, locale, stage, pagination: { limit: 25, total: true } })
        const first = await read(0)
        assert.equal(first?.title, stage === 'draft' ? 'Changed 0' : 'Title 0')
        assert.deepEqual(first?.credits, people)
        assert.equal((await list()).results.length, Math.min(25, size + 1))
        await observe(stage + '-read', 50, read)
        await observe(stage + '-list', 20, list)
      }
      await measure('after-draft')
      emit(
        'objects',
        await sql`SELECT relkind,count(*) FROM pg_class
        WHERE relnamespace='public'::regnamespace AND starts_with(relname,'profile_') GROUP BY relkind`,
      )
      emit(
        'triggers',
        await sql`SELECT count(*) FROM pg_trigger JOIN pg_class ON tgrelid=pg_class.oid
        WHERE relnamespace='public'::regnamespace AND starts_with(relname,'profile_') AND NOT tgisinternal`,
      )
      emit(
        'snapshots',
        await sql`SELECT count(*),sum(pg_column_size(snapshot)) payload FROM profile_posts_revisions`,
      )
      // Inspect the same cohort after measurement so EXPLAIN cannot warm the samples.
      const probe = keys[0]!.target
      emit('history-plan', await sql`EXPLAIN (ANALYZE, BUFFERS, WAL, FORMAT JSON)
        SELECT id, document_id, locale, operation, operation_id, version, created_at
        FROM profile_posts_revisions
        WHERE document_id = ${probe.id} AND locale = ${probe.locale}
        ORDER BY created_at DESC, id DESC LIMIT 25`)
      emit('references-plan', await sql`EXPLAIN (ANALYZE, BUFFERS, WAL, FORMAT JSON)
        SELECT target_id FROM profile_posts_profile_people
        WHERE source_id = ${probe.id} AND field = 'credits' AND status = 'published'
        ORDER BY position`)
      // Outside measured samples, race two independent publishers at the same version.
      const peer = await createAppServices({
        models,
        database: postgres({ url, maxConnections: concurrency }),
      })
      try {
        const { target, expectedVersion } = keys[0]!
        const results = await Promise.allSettled(
          [app, peer].map((instance) => instance.api.publish({ ...target, expectedVersion })),
        )
        const statuses = results.map((result) =>
          result.status === 'fulfilled' ? 'published' : result.reason.code,
        )
        emit('publication-race', statuses)
        assert.equal(statuses.filter((status) => status === 'published').length, 1)
        assert(statuses.includes('REFERENCE_BUSY') || statuses.includes('CONCURRENCY_CONFLICT'))
        assert.equal(
          (await app.api.findById({ ...target, stage: 'published' }))?.title,
          'Changed 0',
        )
        assert.equal(
          (await app.api.getLifecycleMetadata({ model, ids: [target.id] }))[0]!.version,
          expectedVersion + 1,
        )
      } finally {
        await peer.close()
      }
      await observe('unpublish', size, async (i) => {
        const { target, expectedVersion } = keys[i]!
        assert.equal(await app.api.unpublish({ ...target, expectedVersion: expectedVersion + Number(i === 0) }), true)
      })
      assert.equal((await sql`SELECT count(*)::int n FROM profile_posts_revisions
        WHERE operation = 'unpublish' AND (snapshot = '{}'::jsonb OR NOT snapshot ? 'title')`)[0]!.n, 0)
      await measure('after-unpublish')
      return
    }
    const idFor = (i: number) => 'profile_posts_01ma4s8p5qeqr90d71' + String(i).padStart(8, '0')
    for (let lower = 0; lower < size;) {
      const upper = Math.min(size, lower ? lower * 10 : 1000)
      for (let offset = lower; offset < upper; offset += 10000) {
        const end = Math.min(offset + 10000, upper)
        await sql.begin(async (tx) => {
          await tx`INSERT INTO profile_posts_records(id,slug,published_at)
            SELECT 'profile_posts_01ma4s8p5qeqr90d71'||lpad(i::text,8,'0'),
              CASE WHEN i%5<3 THEN md5(i::text||':'||${seed}::text) END, CASE WHEN i%5<3 THEN now() END
            FROM generate_series(${offset + 1}::int,${end}::int) i`
          await tx`WITH fixtures AS MATERIALIZED (
            SELECT 'translation-'||i||'-'||j AS id,'profile_posts_01ma4s8p5qeqr90d71'||lpad(i::text,8,'0') AS parent_id,
              (ARRAY['en','pl','de','fr','es'])[j] AS locale, i%5<3 AND j=1 AS live,
              md5(i::text||':'||${seed}::text) AS slug, md5(concat(i,':',j)) AS title,
              (SELECT string_agg(md5(concat(i,':',j,':',w,':',${seed}::text)),' ' ORDER BY w) FROM generate_series(1,16) w) AS body
            FROM generate_series(${offset + 1}::int,${end}::int) i CROSS JOIN generate_series(1,${locales}::int) j
            WHERE j=1 OR i%j=0
          ), translations AS (
            INSERT INTO profile_posts_locales(id,parent_id,locale,title,body,published_at)
            SELECT id,parent_id,locale,CASE WHEN live THEN title END,CASE WHEN live THEN body END,CASE WHEN live THEN now() END FROM fixtures
          )
          INSERT INTO profile_posts_revisions(id,document_id,locale,status,operation,version,base_version,snapshot)
            SELECT id,parent_id,locale,'draft','create',1,0,
              jsonb_build_object('slug',slug,'title',title,'body',body,'author',${people[0]}::text,'credits','[]'::jsonb)
            FROM fixtures WHERE NOT live`
          await tx`INSERT INTO aonida_content.content_reference_index
            (source_model,source_id,target_model,target_id,path,kind,stage,scope)
            SELECT 'profile_posts','profile_posts_01ma4s8p5qeqr90d71'||lpad(i::text,8,'0'),'profile_people',${people[0]},'author','relationship','draft','shared'
            FROM generate_series(${offset + 1}::int,${end}::int) i`
          await tx`INSERT INTO profile_posts_profile_people(status,field,source_id,position,target_id)
            SELECT 'published','author','profile_posts_01ma4s8p5qeqr90d71'||lpad(i::text,8,'0'),0,${people[0]}
            FROM generate_series(${offset + 1}::int,${end}::int) i WHERE i%5<3`
          await tx`INSERT INTO aonida_content.content_reference_index
            (source_model,source_id,target_model,target_id,path,kind,stage,scope)
            SELECT 'profile_posts','profile_posts_01ma4s8p5qeqr90d71'||lpad(i::text,8,'0'),'profile_people',${people[0]},'author','relationship','published','shared'
            FROM generate_series(${offset + 1}::int,${end}::int) i WHERE i%5<3`
        })
        if (end % 100000 === 0) emit('loaded', end)
      }
      lower = upper
      await sql`ANALYZE`
      if (upper >= 5) {
        const published = await app.api.findById({
          model,
          locale,
          id: idFor(5),
          stage: 'published',
        })
        assert.equal(published?.author, people[0])
        assert.equal(
          published?.body,
          (await app.api.findById({ model, locale, id: idFor(5) }))?.body,
        )
      }
      const sample = await app.api.findById({ model, locale, id: idFor(upper) })
      assert.equal(sample?.author, people[0])
      assert.equal((await sql`SELECT count(*)::int n FROM profile_posts_records`)[0]!.n, upper + 1)
      assert.equal(
        (
          await sql`SELECT count(*)::int n FROM profile_posts_profile_people p FULL JOIN
        (SELECT * FROM aonida_content.content_reference_index WHERE source_model='profile_posts' AND stage='published') r
        ON p.source_id=r.source_id AND p.target_id=r.target_id AND p.field=r.path
        AND p.status=r.stage
        WHERE p.source_id IS NULL OR r.source_id IS NULL`
        )[0]!.n,
        0,
      )
      emit(
        'counts',
        await sql`SELECT (SELECT count(*) FROM profile_posts_locales) translations,(SELECT count(*) FROM profile_posts_records WHERE published_at IS NOT NULL) published,(SELECT count(*) FROM profile_posts_profile_people) pairs,(SELECT count(*) FROM aonida_content.content_reference_index) projections`,
      )
      emit('draft-storage', await sql`SELECT status, count(*), avg(pg_column_size(snapshot)) AS average_bytes,
        sum(pg_column_size(snapshot)) AS payload_bytes FROM profile_posts_revisions GROUP BY status`)
      await measure('scale-' + upper)
      if (storageOnly) continue
      if (publicProfile) {
        if (upper < size) continue
        const iterations = setting('SAMPLES', 20, 200)
        const edit = (name: string) => app.api.update({ model: 'profile_people', id: people[0]!, data: { name } })
        emit('cache-mode', mode)
        await observe('edit-before', iterations, i => edit('Before ' + i))
        if (cache) {
          await provisionCache(url, compileAppSchema({ models }))
          if (mode === 'multi') peer = await instance()
          await observe('single-version', iterations, () => app.database!.content!.version!([model]))
          await observe('batch-version', iterations, () => app.database!.content!.version!([model, 'profile_people']))
        }
        await observe('edit-after', iterations, i => edit('After ' + i))
        let index = 0
        const client = () => peer && index++ % 2 === 0 ? peer : app
        const base = { model, locale, select: { title: true, slug: true } }
        const list = { ...base, pagination: { mode: 'page' as const, limit: 25, page: 1, total: true } }
        const point = { ...base, operation: 'findById' as const, id: post.id }
        const cases = {
          point, list, count: { model, locale, operation: 'count' as const },
          deep: { ...list, pagination: { ...list.pagination, page: Math.floor(size / 50) } },
          filter: { ...base, where: { or: [{ title: { equals: 'Profile' } }, { title: { equals: 'Other' } }] } },
          shared: { ...base, where: { slug: { equals: 'control' } } },
          links: { ...point, select: { title: true, author: { name: true }, credits: { name: true } } },
        }
        let sample = ''
        for (const [label, input] of Object.entries(cases)) {
          const start = performance.now()
          const expected = await app.content.query(input)
          if (label === 'list') sample = JSON.stringify(expected)
          emit(label + '-first', { ms: performance.now() - start, bytes: Buffer.byteLength(JSON.stringify(expected)) })
          await observe(label, iterations, async () => assert.deepEqual(await client().content.query(input), expected))
        }
        await observe('distinct', iterations, i => client().content.query({ ...point, id: idFor((i + 1) * 5) }))
        await times('hot', iterations, () => client().content.query(list), concurrency)
        await observe('mixed', iterations, async i => {
          if (i % 5 === 0) await app.api.update({ ...key, expectedVersion: await version(), data: { body: 'Mixed ' + i } })
          await client().content.query(i % 2 ? list : point)
        })
        await observe('refresh', iterations, async i => {
          const name = 'Changed ' + i
          await edit(name)
          const current = await (peer ?? app).content.query(cases.links)
          assert(JSON.stringify(current).includes(name))
        })
        await times('serialization', 200, (() => {
          const payload = sample
          return async () => JSON.stringify(JSON.parse(payload))
        })())
        if (cache) emit('cache-stats', [(await app.diagnostics()).cache, ...(peer ? [(await peer.diagnostics()).cache] : [])])
        emit('memory', process.memoryUsage())
        return
      }
      if (process.env.PROFILE === 'queries') {
        if (upper < size) continue
        const entry = schema.models.find(item => item.model.id === model)!
        const compiler = new PostgresQueryCompiler()
        const plans: { sql: string; parameters: readonly unknown[] }[] = []
        const executor: Executor = {
          async execute(query) {
            plans.push(compiler.compileQuery(query.toOperationNode(), createQueryId()))
            return plans.at(-1)!.sql.includes('total_docs') ? [{ total_docs: upper }] : []
          },
        }
        // Compile the actual adapter statements without timing a mock driver or
        // requiring production instrumentation. Only the real API supplies samples.
        const adapter = postgresDocuments(executor, new Map([[model, entry]]), work => work(executor),
          { read: async () => ({ initialized: true, locales: [{ code: locale }], modelLocaleSelections: [] }) } as unknown as Parameters<typeof postgresDocuments>[3], {} as Parameters<typeof postgresDocuments>[4])
        const requests = [
          { name: 'first' }, { name: 'current', stage: 'published' as const }, { name: 'next', page: 2 },
          { name: 'deep', page: Math.floor(upper * 0.8 / 25) + 1 },
          { name: 'title', sort: ['title'] },
          { name: 'filtered', where: { or: [{ title: { eq: 'Profile' } }, { id: { eq: idFor(5) } }] } },
          { name: 'shared', where: { slug: { eq: 'control' } } },
        ]
        emit('page-index', await sql`SELECT pg_relation_size('ix_profile_posts_page_order') bytes`)
        for (const { name, stage = 'draft', page = 1, sort, where } of requests) {
          const label = 'existing-' + name
          const read = () => app.api.find({ model, locale, stage, pagination: { page, limit: 25, total: true },
            ...(sort && { sort }), ...(where && { where }) })
          const result = await read()
          const ids = result.results.map(doc => doc.id)
          assert.equal(new Set(ids).size, ids.length)
          const start = process.cpuUsage()
          await observe(label, setting('SAMPLES', 20, 200), async () => {
            const next = await read()
            assert.deepEqual(next.results.map(doc => doc.id), ids)
            assert.equal(next.pagination && next.pagination.total?.items, result.pagination && result.pagination.total?.items)
          })
          emit(label + '-process', { cpu: process.cpuUsage(start), rss: process.memoryUsage().rss,
            total: result.pagination && result.pagination.total?.items, bytes: Buffer.byteLength(JSON.stringify(result)) })
          await times(label + '-serialize', 50, async () => JSON.stringify(result))
          plans.length = 0
          const predicate = compileWhere(entry.model, where, stage)
          await adapter.findDocuments({ model, locale, stage, limit: 25, offset: (page - 1) * 25,
            sort: compileSort(entry.model, sort), ...(predicate && { where: predicate }) })
          for (const plan of plans) {
            const kind = plan.sql.includes('total_docs') ? 'count' : 'rows'
            emit(label + '-' + kind, { query: plan.sql,
              plan: await sql.unsafe('EXPLAIN (ANALYZE, BUFFERS, WAL, FORMAT JSON) ' + plan.sql, [...plan.parameters]) })
          }
        }
        emit('connections', await sql`SELECT state,wait_event_type,count(*) FROM pg_stat_activity WHERE datname=current_database() GROUP BY 1,2`)
        emit('locks', await sql`SELECT mode,granted,count(*) FROM pg_locks WHERE database=(SELECT oid FROM pg_database WHERE datname=current_database()) GROUP BY 1,2`)
        emit('maintenance', await sql`SELECT pg_class.relname,n_dead_tup,n_live_tup,last_autovacuum,pg_total_relation_size(reltoastrelid) toast FROM pg_stat_user_tables JOIN pg_class ON pg_class.oid=relid WHERE pg_class.relname LIKE 'profile_%'`)
        return
      }

      for (const [label, statement] of Object.entries({
        view: 'SELECT id,author FROM profile_posts WHERE id=$1',
        direct:
          "SELECT source_id AS id,target_id AS author FROM profile_posts_profile_people WHERE status='published' AND field='author' AND source_id=$1",
        incoming:
          'SELECT source_id FROM profile_posts_profile_people WHERE target_id=$1 ORDER BY status,source_id LIMIT 25',
        sorted: 'SELECT id,slug FROM profile_posts WHERE slug >= $1 ORDER BY slug LIMIT 25',
        deep: 'SELECT id FROM profile_posts ORDER BY id OFFSET $1 LIMIT 25',
      })) {
        const params = [
          label === 'incoming'
            ? people[0]
            : label === 'sorted'
              ? '8'
              : label === 'deep'
                ? Math.floor(upper * 0.8)
                : idFor(upper),
        ]
        emit(
          label + '-plan',
          await sql.unsafe('EXPLAIN (ANALYZE,BUFFERS,WAL,FORMAT JSON) ' + statement, params),
        )
        await times(label, 30, () => sql.unsafe(statement, params))
      }
      for (const limit of [10, 25, 50, 100]) {
        const list = () => app.api.find({ model, locale, stage: 'draft', pagination: { limit, total: true } })
        const result = await list()
        assert.equal(result.results.length, Math.min(limit, upper + 1))
        const before = await queries()
        await times('list-' + limit, 20, list)
        const after = await queries()
        emit('query-count', {
          limit,
          calls:
            after.evictions === before.evictions ? Number(after.n) - Number(before.n) - 1 : null,
          responseBytes: Buffer.byteLength(JSON.stringify(result)),
        })
      }
      await times(
        'lookup',
        100,
        (i) => app.api.findById({ model, locale, id: idFor(1 + (i % upper)) }),
        concurrency,
      )
      for (const stage of ['published', 'draft'] as const) {
        await observe(stage + '-point', 20, () => app.api.findById({ ...key, stage }))
        if (stage === 'published')
          await observe('current-page', 10, () => app.api.find({ model, locale, stage, pagination: { limit: 25, total: true } }))
      }
      // Exercise the real control, never mutate bulk fixtures without publication history.
      let expectedVersion = await version()
      await observe('reorder', 6, (i) => app.api.update({
        ...key, expectedVersion: expectedVersion++,
        data: { title: 'Scale ' + upper, credits: i % 2 ? people : [...people].reverse() },
      }))
      await observe('publish-control', 1, () => app.api.publish({ ...key, expectedVersion, includeShared: true }))
      expectedVersion = await version()
      await observe('withdraw-control', 1, () => app.api.unpublish({ ...key, expectedVersion }))
      assert.equal(await app.api.findById({ ...key, stage: 'published' }), null)
      await app.api.publish({ ...key, expectedVersion: await version() })
      assert.deepEqual((await app.api.findById({ ...key, stage: 'published' }))?.credits, people)
    }
    // Keep conflict and index probes outside the capacity series.
    if (!storageOnly) {
      const peer = await createAppServices({
        models,
        database: postgres({ url, maxConnections: concurrency }),
      })
      try {
        const expectedVersion = await version()
        const outcomes = await Promise.allSettled(
          [app, peer].map((instance, i) =>
            instance.api.update({
              ...key,
              locale: i && locales > 1 ? 'pl' : 'en',
              expectedVersion,
              data: { title: 'Editor ' + i },
            }),
          ),
        )
        const statuses = outcomes.map((r) => (r.status === 'fulfilled' ? 'saved' : r.reason.code))
        emit('race', statuses)
        assert.equal(statuses.filter((status) => status === 'saved').length, 1)
        assert(statuses.includes('REFERENCE_BUSY') || statuses.includes('CONCURRENCY_CONFLICT'))
        await assert.rejects(
          app.api.update({ ...key, expectedVersion, data: { title: 'Stale' } }),
          { code: 'CONCURRENCY_CONFLICT' },
        )
        assert.equal(await version(), expectedVersion + 1)
      } finally {
        await peer.close()
      }
      for (const mode of ['autosave', 'autosave'] as const) {
        const before = await version()
        await app.api.update({
          ...key,
          mode,
          scope: 'localized',
          expectedVersion: before,
          data: { title: 'Autosave' },
        })
        emit(mode, {
          before,
          after: await version(),
          revisions: await sql`SELECT count(*) FROM profile_posts_revisions`,
        })
      }
      const ordered = `SELECT to_jsonb(p),to_jsonb(l) FROM profile_posts p JOIN profile_posts_locales l
        ON l.parent_id=p.id AND l.locale='en' WHERE NOT EXISTS (SELECT 1 FROM aonida_content.content_trash t
          WHERE t.model='profile_posts' AND t.document_id=p.id) ORDER BY p.created_at DESC,p.id ASC LIMIT 25`
      const original = await sql.unsafe(ordered)
      // Reconstruct the no-index control only in this disposable database.
      await sql`DROP INDEX ix_profile_posts_page_order`
      for (const phase of ['baseline', 'indexed']) {
        if (phase === 'indexed') {
          await sql`CREATE INDEX ix_profile_posts_page_order ON profile_posts_records(created_at DESC,id ASC)`
          emit('index-size', await sql`SELECT pg_relation_size('ix_profile_posts_page_order') bytes`)
        }
        assert.deepEqual(await sql.unsafe(ordered), original)
        emit(
          phase + '-plan',
          await sql.unsafe('EXPLAIN (ANALYZE,BUFFERS,WAL,FORMAT JSON) ' + ordered),
        )
        await times(phase, 20, () => sql.unsafe(ordered))
        // Reversible synthetic insert for index maintenance cost.
        await sql.begin(async (tx) => {
          await tx`SAVEPOINT probe`
          emit(
            phase + '-insert',
            await tx`EXPLAIN (ANALYZE,BUFFERS,WAL,FORMAT JSON)
            INSERT INTO profile_posts_records(id,slug) SELECT 'probe-'||i,md5(i::text) FROM generate_series(1,1000) i`,
          )
          await tx`ROLLBACK TO probe`
        })
      }
      for (const table of ['profile_posts', 'profile_posts_records']) {
        await sql.begin(async (tx) => {
          await tx`SAVEPOINT probe`
          emit(
            table + '-write',
            await tx.unsafe(
              'EXPLAIN (ANALYZE,BUFFERS,WAL,FORMAT JSON) UPDATE ' +
                table +
                ' SET slug=slug WHERE id=$1',
              [post.id],
            ),
          )
          await tx`ROLLBACK TO probe`
        })
      }
      emit('spills', await sql`SELECT left(query,160) statement, calls, temp_blks_written, total_exec_time
        FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND temp_blks_written > 0 ORDER BY temp_blks_written DESC LIMIT 10`)
      emit(
        'io',
        await sql`SELECT temp_bytes,deadlocks,blk_read_time,blk_write_time FROM pg_stat_database WHERE datname=current_database()`,
      )
    }
  } finally {
    await peer?.close()
    await app.close()
  }
})
