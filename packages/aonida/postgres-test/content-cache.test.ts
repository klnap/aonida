import { applicationPool } from '../src/database/postgres/owned-pool.js'
import { CONTENT_QUERY_PATH, createContentRequestHandler } from '../src/api/content-http.js'
import { bindContentCredential } from '../../modules/content/public/credential-access.js'
import { postgresCache, preparePostgresCache } from '../src/providers/cache/postgres.js'
import { expect, test, vi } from 'vite-plus/test'
import { redisCache } from '../src/providers/cache/redis.js'
import { memoryCache } from '../src/providers/cache/memory.js'
import { MikroORM } from '@mikro-orm/postgresql'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { compilePostgresSchema, postgres, migrate, diffSchema } from '../src/database/postgres/index.js'
import { provisionCache } from '../src/database/postgres/content-cache.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const models = [
  { id: 'landing', singleton: true as const, localization: 'field' as const, content: { public: true },
    fields: [{ name: 'title', type: 'text' as const, localized: true, content: { public: true } },
      { name: 'brand', type: 'text' as const, localized: false, content: { public: true } },
      { name: 'editors', type: 'relationship' as const, localized: false, hasMany: true,
        relationTo: 'authors', content: { public: true } }] },
  { id: 'authors', localization: 'none' as const, content: { public: true }, fields: [{ name: 'name', type: 'text' as const, content: { public: true, sort: true } }] },
  { id: 'briefs', localization: 'field' as const, content: { public: true }, lifecycle: { drafts: true, revisions: true },
    fields: [{ name: 'title', type: 'text' as const, localized: true, content: { public: true } },
      { name: 'author', type: 'relationship' as const, relationTo: 'authors', localized: false, content: { public: true } },
      { name: 'privateNote', type: 'text' as const, localized: false }] },
]
const schema = compileAppSchema({ models })
const physical = compilePostgresSchema(schema)
async function install(url: string) {
  await migrate({ url, folder: playgroundMigrations })
  const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(physical) })
  try { await orm.schema.create() } finally { await orm.close() }
}

test('cache preparation recovers restored trigger IDs and preserves unmarked replacements', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    const epoch = () => sql`SELECT epoch FROM public.aonida_cache_history WHERE singleton`
    const initial = await epoch()
    // A logical restore remaps regclass values but retains the previous handler OIDs.
    await sql`UPDATE public.aonida_cache_sources SET handler = 0`
    await provisionCache(url, schema)
    const rotated = await epoch()
    expect(rotated).not.toEqual(initial)
    expect(await sql`SELECT s.model FROM public.aonida_cache_sources s
      LEFT JOIN pg_trigger t ON t.oid = s.handler AND t.tgrelid = s.relation
      WHERE t.oid IS NULL`).toEqual([])

    await sql`DROP TRIGGER aonida_cache_version ON authors`
    await sql`CREATE TRIGGER aonida_cache_version AFTER INSERT ON authors
      FOR EACH STATEMENT EXECUTE FUNCTION public.aonida_cache_advance()`
    await expect(provisionCache(url, schema)).rejects.toThrow(/already exists/)
    expect(await epoch()).toEqual(rotated)
    expect(await sql`SELECT tgtype FROM pg_trigger WHERE tgrelid = 'authors'::regclass
      AND tgname = 'aonida_cache_version'`).toEqual([{ tgtype: 4 }])
  })
}, 30_000)

test('cache provisioning, rollback, bulk versions and missing trigger detection', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const db = await postgres({ url }).initialize(schema)
    try {
      const current = () => db.content!.version!(['authors', 'briefs'])
      await provisionCache(url, schema)
      const empty = await current()
      expect(empty).toBeTruthy()
      await expect(sql.begin(async tx => {
        await tx`INSERT INTO authors (id,name) VALUES ('one','First')`
        expect(await current()).toBe(empty)
        throw new Error('rollback')
      })).rejects.toThrow('rollback')
      expect(await current()).toBe(empty)
      await sql`INSERT INTO authors(id,name) SELECT i::text,'Item' FROM generate_series(1,100) i`
      expect(await current()).not.toBe(empty)
      expect(await sql`SELECT model FROM public.aonida_cache_versions WHERE slot>=0`).toHaveLength(1)
      const populated = await current()
      await provisionCache(url, schema)
      expect(await current()).not.toBe(populated)
      expect(await diffSchema({ url, schema: physical })).toEqual([])
      await sql`ALTER TABLE authors DISABLE TRIGGER aonida_cache_version`
      expect(await current()).toBeUndefined()
    } finally { await db.close() }
  })
}, 30000)


test('two instances distinguish draft, published and related state without delivery or cross-grant reuse', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    let calls = 0
    const provider = memoryCache()
    const trace: import('../src/logging.js').LogEntry[] = []
    const lifecycle: typeof trace = []
    const reader = await createAppServices({ models, database: postgres({ url, onQuery: () => { calls++ } }),
      providers: { cache: provider },
      telemetry(entry) {
        if (entry.component === 'content-cache') trace.push(entry)
        if (entry.component === 'content') lifecycle.push(entry)
      },
    })
    const writer = await createAppServices({ models, database: postgres({ url }) })
    try {
      const author = await writer.api.create({ model: 'authors', data: { name: 'Ana' } })
      const key = { model: 'briefs', locale: 'en' }
      const doc = await writer.api.create({ ...key, data: { title: 'Release', author: author.id, privateNote: 'Private' } })
      const target = { ...key, id: doc.id }
      const request = { ...key, select: { title: true, author: { name: true } } } as const
      const read = () => reader.content.query(request)
      expect(await read()).toMatchObject({ results: [] })
      await provisionCache(url, schema)
      await writer.api.publish({ ...target, expectedVersion: 1 })
      trace.length = lifecycle.length = 0
      const correlationId = crypto.randomUUID()
      const initial = await reader.execution.run({ context: { source: 'local-api', correlationId } }, read)
      expect(initial).toEqual(await writer.content.query(request))
      expect(initial).toMatchObject({ results: [{ title: 'Release', author: { name: 'Ana' } }] })
      calls = 0
      expect(await read()).toEqual(initial)
      expect(calls).toBe(1)
      await vi.waitFor(() => expect(trace.at(-1)?.outcome).toBe('hit'))
      await vi.waitFor(() => expect(lifecycle.filter(entry => entry.event === 'released')).toHaveLength(2))
      expect(lifecycle.map(entry => entry.event)).toEqual([
        'admission', 'transaction.enter', 'transaction.setup', 'locale', 'projection', 'driver.dispatch', 'transaction', 'released',
        'admission', 'released',
      ])
      expect(lifecycle.find(entry => entry.event === 'driver.dispatch')?.count).toBeGreaterThan(3)
      expect(lifecycle.find(entry => entry.event === 'transaction')?.outcome).toBe('committed')
      const reads = new Set(trace.map(entry => entry.requestId))
      expect(new Set(lifecycle.map(entry => entry.requestId))).toEqual(reads)
      const firstRead = [...lifecycle, ...trace].filter(entry => entry.requestId === lifecycle[0]?.requestId)
      expect(new Set(firstRead.map(entry => entry.correlationId))).toEqual(new Set([correlationId]))
      expect(lifecycle[0]?.remainingMs).toBeGreaterThan(0)
      expect([...reads].map(id => trace.filter(entry => entry.requestId === id).map(entry => entry.event))).toEqual([
        ['version', 'lookup', 'origin', 'revalidate', 'fill'], ['version', 'lookup'],
      ])
      expect(JSON.stringify(trace)).not.toMatch(/Private|Release|Ana|briefs|aonida:/)
      expect((await reader.diagnostics()).cache).toMatchObject({ hits: 1, fills: 1, entries: 1 })
      await expect(reader.content.query({ ...request, select: { privateNote: true } })).rejects.toBeDefined()
      await expect(reader.content.query({ ...request, draft: true })).rejects.toMatchObject({ code: 'DRAFT_UNAUTHORIZED' })
      for (const app of [reader, writer]) {
        await expect(app.content.query(request, { publishableGrants: [] })).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
      }
      await writer.api.update({ ...target, expectedVersion: 2, data: { title: 'Working' } })
      expect(await read()).toEqual(initial)
      const grant = { expiresAt: Date.now() + 60000, resources: [{ model: key.model, ids: [doc.id], locales: ['en'] }] }
      expect(await reader.content.query({ ...key, select: { title: true }, draft: true }, { draftGrant: grant }))
        .toMatchObject({ results: [{ title: 'Working' }] })
      await writer.api.update({ atomic: true, model: 'authors', id: author.id, data: { name: 'Lee' } })
      const committed = await writer.content.query(request)
      expect(committed).toMatchObject({ results: [{ title: 'Release', author: { name: 'Lee' } }] })
      expect(await read()).toEqual(committed)
      await expect(sql.begin(async tx => {
        await tx`UPDATE authors SET name='Tentative' WHERE id=${author.id}`
        expect(await read()).toEqual(committed)
        throw new Error('rollback related change')
      })).rejects.toThrow('rollback related change')
      expect(await read()).toEqual(await writer.content.query(request))
      expect(await read()).toEqual(committed)
      await writer.api.publish({ ...target, expectedVersion: 3 })
      expect(await read()).toMatchObject({ results: [{ title: 'Working' }] })
      await writer.api.unpublish({ ...target, expectedVersion: 4 })
      expect(await read()).toMatchObject({ results: [] })
      expect((await reader.diagnostics()).cache!.invalidations).toBeGreaterThan(1)
    } finally { await reader.close(); await writer.close() }
  })
}, 30000)

test.each(['direct', 'related'])('late %s cache fills cannot cross a commit from another app', async projection => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    const reader = await createAppServices({ models, database: postgres({ url }), providers: { cache: memoryCache() } })
    const writer = await createAppServices({ models, database: postgres({ url }) })
    const release = Promise.withResolvers<void>()
    try {
      const author = await writer.api.create({ model: 'authors', data: { name: 'Before' } })
      const key = { model: 'briefs', locale: 'en' }
      if (projection === 'related') {
        const brief = await writer.api.create({ ...key, data: { title: 'Release', author: author.id } })
        await writer.api.publish({ ...key, id: brief.id, expectedVersion: 1 })
      }
      const request = projection === 'related'
        ? { ...key, select: { title: true, author: { name: true } } } as const
        : { model: 'authors', select: { name: true } } as const
      const result = (name: string) => ({ results: [projection === 'related' ? { author: { name } } : { name }] })
      const db = reader.database!.content!
      const version = db.version!.bind(db)
      const loaded = Promise.withResolvers<void>()
      vi.spyOn(db, 'version').mockImplementationOnce(version).mockImplementationOnce(async ids => {
        loaded.resolve()
        await release.promise
        return version(ids)
      })
      const first = reader.content.query(request)
      await Promise.race([loaded.promise, first.then(() => { throw Error('missing validation') })])
      await writer.api.update({ atomic: true, model: 'authors', id: author.id, data: { name: 'After' } })
      release.resolve()
      expect(await first).toMatchObject(result('Before'))
      expect((await reader.diagnostics()).cache!.fills).toBe(0)
      const current = await writer.content.query(request)
      expect(current).toMatchObject(result('After'))
      expect(await reader.content.query(request)).toEqual(current)
      expect(await reader.content.query(request)).toEqual(current)
      expect((await reader.diagnostics()).cache).toMatchObject({ hits: 1, fills: 1 })
    } finally { release.resolve(); await reader.close(); await writer.close() }
  })
}, 30000)

test.skipIf(!process.env.AONIDA_CACHE_REDIS_URL)('shared stores survive application replacement and reject damaged envelopes', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    const options = { url: process.env.AONIDA_CACHE_REDIS_URL!, namespace: crypto.randomUUID(), secret: crypto.randomUUID(), timeoutMs: 500 }
    const provider = redisCache(options)
    let key = ''
    let offline = false
    const open = () => createAppServices({ models, database: postgres({ url }), providers: { cache: {
      ...provider, open() {
        const store = provider.open()
        return { ...store, async get(id, size) {
          if (offline) throw new Error('unavailable')
          key = id
          return store.get(id, size)
        } }
      },
    } } })
    const writer = await open()
    const control = provider.open()
    const request = { model: 'authors', select: { name: true } } as const
    try {
      const row = await writer.api.create({ model: 'authors', data: { name: 'Initial' } })
      const expected = await writer.content.query(request)
      expect((await writer.diagnostics()).cache!.fills).toBe(1)
      for (let n = 0; n < 2; n++) {
        const peer = await open()
        try {
          expect(await peer.content.query(request)).toEqual(expected)
          expect((await peer.diagnostics()).cache!.hits).toBe(1)
        } finally { await peer.close() }
      }
      const isolated = await createAppServices({ models, database: postgres({ url }), providers: {
        cache: redisCache({ ...options, namespace: crypto.randomUUID(), secret: crypto.randomUUID() }),
      } })
      try {
        expect(await isolated.content.query(request)).toEqual(expected)
        expect((await isolated.diagnostics()).cache).toMatchObject({ hits: 0, misses: 1 })
      } finally { await isolated.close() }
      offline = true
      expect(await writer.content.query(request)).toEqual(expected)
      expect((await writer.diagnostics()).cache!.providerErrors).toBeGreaterThan(0)
      offline = false
      await new Promise(resolve => setTimeout(resolve, 1050))
      const hits = (await writer.diagnostics()).cache!.hits
      expect(await writer.content.query(request)).toEqual(expected)
      expect((await writer.diagnostics()).cache!.hits).toBe(hits + 1)
      expect(key).toMatch(/^aonida:content:v2:[0-9a-f-]{36}:[\w-]{43}$/)
      const signed = await control.get(key, 1024)
      expect(signed).toContain('Initial')
      await control.set(key, signed!.replace('Initial', 'Forged'), 30000)
      expect(await writer.content.query(request)).toEqual(expected)
      expect((await writer.diagnostics()).cache!.corrupt).toBe(1)
      await writer.api.update({ atomic: true, model: 'authors', id: row.id, data: { name: 'Current' } })
      const peer = await open()
      try {
        expect(await peer.content.query(request)).toMatchObject({ results: [{ name: 'Current' }] })
        expect((await peer.diagnostics()).cache!.misses).toBe(1)
      } finally { await peer.close() }
    } finally { await control.close(); await writer.close() }
  })
}, 30000)

test('singleton shared changes invalidate both locales and preserve reference order', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    const app = await createAppServices({ models, database: postgres({ url }), providers: { cache: memoryCache() } })
    try {
      const model = 'landing'
      const read = (locale: string) => app.content.query({ operation: 'single', model, locale,
        select: { title: true, brand: true, editors: { name: true } } })
      expect(await read('en')).toBeNull()
      const a = await app.api.create({ model: 'authors', data: { name: 'A' } })
      const b = await app.api.create({ model: 'authors', data: { name: 'B' } })
      const page = await app.api.update({ model, locale: 'en', data: { title: 'Home', brand: 'Old', editors: [a.id, b.id] } })
      await app.api.createLocale({ model, id: page.id, expectedVersion: page.version!, locale: 'pl', data: { title: 'Start' } })
      for (const locale of ['pl', 'en', 'pl', 'en']) expect(await read(locale)).toMatchObject({
        title: locale === 'pl' ? 'Start' : 'Home', brand: 'Old', editors: [{ name: 'A' }, { name: 'B' }],
      })
      expect((await app.diagnostics()).cache).toMatchObject({ hits: 2, fills: 2 })
      const edit = { model, id: page.id, scope: 'shared' as const, data: { brand: 'New', editors: [b.id, a.id] } }
      await expect(app.api.update({ ...edit, expectedVersion: 1 })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await read('en')).toMatchObject({ brand: 'Old' })
      await app.api.update({ ...edit, expectedVersion: 2 })
      for (const locale of ['pl', 'en']) expect(await read(locale)).toMatchObject({
        title: locale === 'pl' ? 'Start' : 'Home', brand: 'New', editors: [{ name: 'B' }, { name: 'A' }],
      })
      await app.database!.transaction(async () => {
        expect(await app.database!.content!.version!([model])).toBeUndefined()
      })
      await Promise.all([a, b].map(({ id }, i) => app.api.update({ atomic: true, model: 'authors', id, data: { name: 'new' + i } })))
      expect(await read('en')).toMatchObject({ editors: [{ name: 'new1' }, { name: 'new0' }] })
      await expect(read('zz')).rejects.toMatchObject({ code: 'INVALID_LOCALE' })
    } finally { await app.close() }
  })
}, 30000)

test('warm filtered and sorted lists match uncached reads across deletion and cursor bypass', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const contentAPI = { cursorSecret: crypto.randomUUID() }
    await provisionCache(url, schema)
    const reader = await createAppServices({ models, contentAPI, database: postgres({ url }), providers: { cache: memoryCache() } })
    const writer = await createAppServices({ models, contentAPI, database: postgres({ url }) })
    try {
      const model = 'authors'
      const first = await writer.api.create({ model, data: { name: 'Ana' } })
      const second = await writer.api.create({ model, data: { name: 'Lee' } })
      const requests = [
        { model, sort: 'name' }, { model, sort: '-name' },
        ...[first, second].map(({ id }) => ({ model, where: { id: { equals: id } } })),
      ]
      for (const request of requests) {
        const expected = await writer.content.query(request)
        expect(await reader.content.query(request)).toEqual(expected)
        expect(await reader.content.query(request)).toEqual(expected)
      }
      expect((await reader.diagnostics()).cache).toMatchObject({ hits: 4, fills: 4 })
      const cursor = { model, pagination: { mode: 'cursor' as const, limit: 1 } }
      // Each token uses a fresh IV. Compare the full page and follow both continuations.
      const page = (value: Awaited<ReturnType<typeof reader.content.query>>) => {
        if (!value || typeof value !== 'object' || !('pagination' in value) || !('results' in value) ||
          !Array.isArray(value.results)) throw Error('Expected a page of results')
        const { pagination } = value
        if (!pagination || typeof pagination !== 'object' || !('mode' in pagination) || pagination.mode !== 'cursor' ||
          !('nav' in pagination) || !pagination.nav || typeof pagination.nav !== 'object' ||
          !('cursors' in pagination.nav)) throw Error('Expected cursor pagination')
        return { ...value, results:value.results, pagination:{ ...pagination, nav:pagination.nav } }
      }
      const cached = page(await reader.content.query(cursor))
      const direct = page(await writer.content.query(cursor))
      const next = (result: typeof cached) => {
        const { cursors } = result.pagination.nav
        if (!cursors || typeof cursors !== 'object' || !('next' in cursors) ||
          typeof cursors.next !== 'string' || !cursors.next) throw Error('Expected a continuation')
        return cursors.next
      }
      expect(cached).toEqual({ ...direct, pagination: {
        ...direct.pagination, nav: { ...direct.pagination.nav, cursors: { prev: null, next: next(cached) } },
      } })
      const follow = (after: string) => writer.content.query({ model, pagination: { ...cursor.pagination, after } })
      const a = page(await follow(next(cached)))
      const b = page(await follow(next(direct)))
      expect(a.results).toHaveLength(1)
      expect(a.results).toEqual(b.results)
      expect((await reader.diagnostics()).cache).toMatchObject({ bypasses: 1, fills: 4 })
      if (first.version === undefined) throw Error('Expected versioned author')
      await writer.api.delete({ model, id: first.id, expectedVersion: first.version })
      for (const request of requests) {
        expect(await reader.content.query(request)).toEqual(await writer.content.query(request))
      }
      expect(await reader.content.query(requests[2]!)).toMatchObject({ results: [] })
    } finally { await reader.close(); await writer.close() }
  })
})

test('post-commit readers cannot join an earlier Content flight', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    const app = await createAppServices({ models, database: postgres({ url }), providers: { cache: memoryCache() } })
    const release = Promise.withResolvers<void>()
    try {
      const row = await app.api.create({ model: 'authors', data: { name: 'Before' } })
      const request = { model: 'authors', select: { name: true } } as const
      const query = () => app.content.query(request)
      const db = app.database!.content!
      const read = db.read.bind(db)
      const loaded = Promise.withResolvers<void>()
      vi.spyOn(db, 'read').mockImplementationOnce(async (context, execute) => {
        const result = await read(context, execute)
        loaded.resolve()
        await release.promise
        return result
      })
      const first = query()
      await Promise.race([loaded.promise, first.then(() => { throw Error('missing snapshot') })])
      await app.api.update({ atomic: true, model: 'authors', id: row.id, data: { name: 'After' } })
      const second = query()
      // Release only after the follower either joins or completes independently.
      let completed = false
      void second.then(() => { completed = true }, () => { completed = true })
      while (!completed && !(await app.diagnostics()).cache!.coalesced) {
        await new Promise(resolve => setImmediate(resolve))
      }
      release.resolve()
      expect(await first).toMatchObject({ results: [{ name: 'Before' }] })
      expect(await second).toMatchObject({ results: [{ name: 'After' }] })
      expect((await app.diagnostics()).cache!.coalesced).toBe(0)
      expect(await query()).toMatchObject({ results: [{ name: 'After' }] })
      const context = {
        publishableGrants: [{ model: 'authors', locales: '*' as const, operations: ['find'] as const,
          fields: [{ path: 'name', read: true, filter: false, sort: false, search: false }] }],
        keyScope: { models: ['authors'], locales: '*' as const },
      }
      expect(await app.content.query(request, context)).toMatchObject({ results: [{ name: 'After' }] })
      expect((await app.diagnostics()).cache).toMatchObject({ hits: 1, fills: 1, bypasses: 1 })
    } finally { release.resolve(); await app.close() }
  })
}, 30000)

test('raw bulk statements advance once per transaction and rollback restores the vector', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    const app = await createAppServices({ models, database: postgres({ url }) })
    try {
      const version = () => app.database!.content!.version!(['authors'])
      const before = await version()
      expect(before).toBeTruthy()
      await sql.begin(async tx => {
        await tx`INSERT INTO authors(id,name) SELECT i::text,'One' FROM generate_series(1,16) i`
        const token = () => tx`SELECT token FROM public.aonida_cache_versions WHERE model='authors' AND writer=pg_current_xact_id()`
        const first = await token()
        expect(first).toHaveLength(1)
        await tx`UPDATE authors SET name='Two'`
        expect(await token()).toEqual(first)
        expect(await version()).toBe(before)
      })
      const committed = await version()
      expect(committed).toBeTruthy()
      expect(committed).not.toBe(before)
      await expect(sql.begin(async tx => {
        await tx`DELETE FROM authors`
        expect(await version()).toBe(committed)
        throw Error('abort delete')
      })).rejects.toThrow('abort delete')
      expect(await version()).toBe(committed)
      expect(await sql`SELECT id FROM authors WHERE name='Two'`).toHaveLength(16)
    } finally { await app.close() }
  })
}, 30000)

test('one public snapshot batches compatible IDs without sharing results across requests', async () => {
  const { Client } = await import('pg')
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    const app = await createAppServices({ models, database: postgres({ url }), providers: { cache: memoryCache() } })
    const model = 'authors'
    const point = (id: string) => ({ model, operation: 'findById' as const, id, select: { name: true } } as const)
    try {
      const ids: string[] = []
      for (let i = 0; i < 12; i++) ids.push((await app.api.create({ model, data: { name: 'Author' + i } })).id)
      const first = point(ids[0]!)
      const last = point(ids[11]!)
      const absent = point('doc_01ar8z5nr9rdqag8m75zcdr001')
      const queries = { last, first, again: last, absent }
      const expected = { last: { name: 'Author11' }, first: { name: 'Author0' }, again: { name: 'Author11' }, absent: null }
      const original = Client.prototype.query
      const statements: string[] = []
      const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: InstanceType<typeof Client>, ...args) {
        const statement: string | { text: string } = args[0]
        statements.push(typeof statement === 'string' ? statement : Reflect.get(statement, 'text'))
        return Reflect.apply(original, this, args)
      })
      try {
        const result = await app.content.query({ queries })
        expect(result).toStrictEqual(expected)
        expect(statements.filter(s => s.includes('AS lookup_id'))).toHaveLength(1)
        expect(statements.filter(s => s.includes('WITH page_rows'))).toHaveLength(0)
        expect(statements.filter(s => /start transaction isolation level repeatable read read only/i.test(s))).toHaveLength(1)
        expect((await app.diagnostics()).cache).toMatchObject({ validations: 0, bypasses: 1 })
        const values = result as typeof expected
        values.last.name = 'Changed'
        expect(values.again.name).toBe('Author11')
        statements.length = 0
        const batch = Object.fromEntries(ids.map((id, i) => ['k' + i, point(id)]))
        expect(await app.content.query({ queries: batch })).toStrictEqual(Object.fromEntries(ids.map((_, i) => ['k' + i, { name: 'Author' + i }])))
        expect(statements.filter(s => s.includes('AS lookup_id'))).toHaveLength(1)
        await expect(app.content.query({ queries: { ...batch, extra: first } })).rejects.toMatchObject({ code: 'QUERY_LIMIT' })
        expect(await app.content.query({ queries: { ...queries, identity: { ...last, select: { id: true } } } }))
          .toStrictEqual({ ...expected, identity: { id: last.id } })
        const denied = new AbortController()
        denied.abort()
        await expect(app.content.query({ queries }, { signal: denied.signal })).rejects.toMatchObject({ code: 'DATABASE_TIMEOUT' })
        await expect(app.content.query({ queries }, { publishableGrants: [] })).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
        expect(await app.content.query({ queries })).toStrictEqual(expected)
        await app.api.update({ atomic: true, model, id: first.id, data: { name: 'New' } })
        expect(await app.content.query({ queries })).toStrictEqual({ ...expected, first: { name: 'New' } })
        await app.api.delete({ model, id: first.id, atomic: true })
        expect(await app.content.query({ queries })).toStrictEqual({ ...expected, first: null })
      } finally { spy.mockRestore() }
    } finally { await app.close() }
  })
}, 30000)

test('ID batches separate locales, publication, nested selections and preview grants', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const app = await createAppServices({ models, database: postgres({ url }) })
    try {
      const author = await app.api.create({ model: 'authors', data: { name: 'Alice' } })
      const key = { model: 'briefs', locale: 'en' }
      const record = (title: string) => app.api.create({ ...key, data: { title, privateNote: 'Hidden', author: author.id } })
      const a = await record('Visible'), b = await record('Working')
      await app.api.publish({ ...key, id: a.id, expectedVersion: 1 })
      const point = (id: string, locale = 'en') => ({ model: key.model, locale, operation: 'findById' as const, id, select: { title: true, author: { name: true } } } as const)
      const queries = { a: point(a.id), b: point(b.id), pl: point(a.id, 'pl') }
      const read = () => app.content.query({ queries })
      expect(await read()).toStrictEqual({ a: { title: 'Visible', author: { name: 'Alice' } }, b: null, pl: null })
      await expect(app.content.query({ queries: { ...queries, bad: { ...point(a.id), select: { privateNote: true } } } })).rejects.toBeDefined()
      await expect(app.content.query({ queries, draft: true })).rejects.toMatchObject({ code: 'DRAFT_UNAUTHORIZED' })
      const grant = { expiresAt: Date.now() + 60000, resources: [{ model: key.model, ids: [b.id], locales: ['en'] }] }
      const preview = { ...point(b.id), select: { title: true } } as const
      expect(await app.content.query({ draft: true, queries: { preview, second: preview } }, { draftGrant: grant }))
        .toStrictEqual({ preview: { title: 'Working' }, second: { title: 'Working' } })
      expect(await read()).toMatchObject({ b: null })
      await app.api.publish({ ...key, id: b.id, expectedVersion: 1 })
      await app.api.update({ atomic: true, model: 'authors', id: author.id, data: { name: 'Bob' } })
      expect(await read()).toMatchObject({ a: { author: { name: 'Bob' } }, b: { title: 'Working', author: { name: 'Bob' } } })
      await app.api.unpublish({ ...key, id: a.id, expectedVersion: 2 })
      expect(await read()).toMatchObject({ a: null })
    } finally { await app.close() }
  })
}, 30000)

test('PostgreSQL payload storage has bounded slots, expiry and atomic cross-pool replacement', async () => {
  await withDatabase(async (url, sql) => {
    await preparePostgresCache(url)
    const provider = postgresCache({ url, namespace: 'test', secret: crypto.randomUUID(), maxEntries: 1, timeoutMs: 500 })
    const a = provider.open()
    const b = provider.open()
    try {
      expect(await a.replace!('one', undefined, 'initial', 60000)).toBe(true)
      expect(await b.get('one', 2)).toBeUndefined()
      expect(await b.get('two', 100)).toBeUndefined()
      expect(await b.replace!('two', undefined, 'other', 60000)).toBe(false)
      const outcomes = await Promise.all([a.replace!('one', 'initial', 'a', 60000), b.replace!('one', 'initial', 'b', 60000)])
      expect(outcomes.filter(Boolean)).toHaveLength(1)
      expect(await b.get('one', 100)).toBe(outcomes[0] ? 'a' : 'b')
      await sql`UPDATE public.aonida_cache_results SET expires = now()`
      expect(await a.get('one', 100)).toBeUndefined()
      expect(await b.replace!('two', undefined, 'other', 60000)).toBe(true)
      expect(await sql`SELECT slot FROM public.aonida_cache_results`).toHaveLength(1)
    } finally { await Promise.all([a.close(), b.close()]) }
  })
})

test('fresh publishable grants isolate principals, field changes and revocation before reuse', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    const app = await createAppServices({ models, database: postgres({ url }), providers: { cache: memoryCache({ timeoutMs: 500 }) } })
    try {
      await app.api.create({ model: 'authors', data: { name: 'Author' } })
      const query = { model: 'authors', select: { name: true } } as const
      const read = (id: string, read = true, sort = false) => bindContentCredential(app.content, schema, {
        type: 'machine', id, name: 'reader', kind: 'publishable',
        access: { permissions: ['content:read'], models: ['authors'], locales: '*', content: [
          { model: 'authors', operations: ['find'], locales: '*', fields: [{ path: 'name', read, sort, filter: false, search: false }] },
        ] },
      }, false, false).query(query)
      const initial = await read('key:a')
      expect(await read('key:a')).toEqual(initial)
      expect(await read('key:b')).toEqual(initial)
      expect(await read('key:a', true, true)).toEqual(initial)
      await expect(read('key:a', false)).rejects.toBeDefined()
      expect(await app.content.query(query)).toEqual(initial)
      expect((await app.diagnostics()).cache).toMatchObject({ fills: 4, hits: 1, entries: 4 })
    } finally { await app.close() }
  })
}, 30000)

test('fallback respects grants, never materializes a translation, and invalidates warm reads across instances', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    let calls = 0
    const reader = await createAppServices({ models, database: postgres({ url, onQuery: () => { calls++ } }), providers: { cache: memoryCache() } })
    const writer = await createAppServices({ models, database: postgres({ url }) })
    try {
      const model = 'landing'
      const locale = 'en-US'
      const api = writer.api
      const request = { operation: 'single', model, locale, select: { title: true, brand: true } } as const
      const read = () => reader.content.query(request)
      const page = await api.update({ model, locale: 'en', data: { title: 'Home', brand: 'Catalog' } })
      await writer.project.registerLocale({ code: locale, group: 'English' })
      expect(await read()).toBeNull()
      await writer.project.updateLocale({ code: locale, fallback: 'en' })
      for (let i = 0; i < 2; i++) expect(await read()).toEqual({ title: 'Home', brand: 'Catalog' })
      const handle = createContentRequestHandler(reader.content)
      const get = (tag?: string) => handle(new Request('https://test.local' + CONTENT_QUERY_PATH + '?query=' + encodeURIComponent(JSON.stringify(request)),
        { headers: tag ? { 'If-None-Match': tag } : {} }))
      const firstTag = (await get()).headers.get('etag')!
      expect(firstTag).toBeTruthy()
      expect((await get(firstTag)).status).toBe(304)
      const fields = ['title', 'brand'].map(path => ({ path, read: true, filter: false, sort: false, search: false }))
      const scoped = (key: string[], allowed: string[]) => reader.content.query(request, {
        publishableGrants: [{ model, locales: allowed, operations: ['singleton'], fields }], keyScope: { models: [model], locales: key },
      })
      const both = [locale, 'en']
      expect(await scoped([locale], both)).toBeNull()
      expect(await scoped(both, [locale])).toBeNull()
      await expect(scoped(['en'], both)).rejects.toMatchObject({ code: 'CONTENT_KEY_FORBIDDEN' })
      calls = 0
      expect(await scoped(both, both)).toEqual({ title: 'Home', brand: 'Catalog' })
      const routedCalls = calls
      calls = 0
      await reader.content.query({ ...request, locale: 'en' }, { keyScope: { models: [model], locales: both } })
      expect(routedCalls).toBe(calls)
      expect(await api.get({ model, locale })).toBeNull()
      const edit = await api.update({ model, id: page.id, locale: 'en', scope: 'localized', expectedVersion: page.version!, data: { title: 'Updated' } })
      expect(await read()).toEqual({ title: 'Updated', brand: 'Catalog' })
      const response = await get(firstTag)
      expect(response.status).toBe(200)
      const nextTag = response.headers.get('etag')!
      expect(nextTag).not.toBe(firstTag)
      await writer.project.updateLocale({ code: locale, fallback: null })
      expect((await get(nextTag)).status).toBe(200)
      expect(await read()).toBeNull()
      await writer.project.updateLocale({ code: locale, fallback: 'en' })
      await api.createLocale({ model, id: page.id, locale, expectedVersion: edit.version!, data: { title: '' } })
      expect(await read()).toEqual({ title: '', brand: 'Catalog' })
    } finally { await reader.close(); await writer.close() }
  })
}, 30000)

test('HTTP cancellation precedes pool recovery both while queued and during a blocked statement', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const reader = await createAppServices({ models, database: postgres({ url, maxConnections: 1 }),
      telemetry() { throw Error('export unavailable') },
    })
    const peer = await createAppServices({ models, database: postgres({ url, maxConnections: 1 }) })
    try {
      const pool = await applicationPool(reader.database)
      if (!pool) throw Error('Expected the reader pool')
      expect(await applicationPool(peer.database)).not.toBe(pool)
      const query = { model: 'authors', select: { name: true } } as const
      const handle = createContentRequestHandler(reader.content)
      const read = (signal?: AbortSignal) => handle(new Request('https://test.local' + CONTENT_QUERY_PATH +
        '?query=' + encodeURIComponent(JSON.stringify(query)), signal ? { signal } : {}))
      const phases: string[] = []
      pool.on('acquire', () => phases.push('acquired'))
      pool.on('release', () => phases.push('released'))
      const recovered = () => vi.waitFor(() => {
        expect(pool.waitingCount).toBe(0)
        expect(pool.idleCount).toBe(1)
      }, { interval: 5, timeout: 3000 })

      const holder = await pool.connect()
      try {
        const queued = new AbortController()
        const response = read(queued.signal)
        await vi.waitFor(() => expect(pool.waitingCount).toBe(1), { interval: 5 })
        queued.abort()
        expect((await response).status).toBe(504)
        phases.push('queued-cancelled')
        expect(await peer.content.query(query)).toMatchObject({ results: [] })
      } finally { holder.release() }
      await recovered()
      expect(phases).toEqual(['acquired', 'queued-cancelled', 'released', 'acquired', 'released'])
      expect((await read()).status).toBe(200)

      phases.length = 0
      await sql.begin(async tx => {
        await tx`LOCK TABLE authors IN ACCESS EXCLUSIVE MODE`
        const running = new AbortController()
        const response = read(running.signal)
        await vi.waitFor(async () => {
          const waiting = await tx`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`
          expect(waiting).toHaveLength(1)
        }, { interval: 5, timeout: 1000 })
        running.abort()
        expect((await response).status).toBe(504)
        phases.push('running-cancelled')
        expect(pool.idleCount).toBe(0)
      })
      await recovered()
      expect(phases).toEqual(['acquired', 'running-cancelled', 'released'])
      expect((await read()).status).toBe(200)
      expect(phases.slice(3)).toEqual(['acquired', 'released'])
      expect((await reader.diagnostics()).telemetry?.dropped).toBeGreaterThan(0)
    } finally { await Promise.all([reader.close(), peer.close()]) }
  })
}, 30000)

test('overlapping applications borrow their own one-client pool for PostgreSQL cache reads', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    await preparePostgresCache(url)
    const sessions = async () => (await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
      AND backend_type='client backend' AND pid<>pg_backend_pid()`).length
    await vi.waitFor(async () => expect(await sessions()).toBe(0))
    const cache = postgresCache({ url, namespace: 'shared', secret: crypto.randomUUID(), timeoutMs: 500 })
    const start = () => createAppServices({ models, database: postgres({ url, maxConnections: 1 }), providers: { cache } })
    const apps = await Promise.allSettled([start(), start()])
    try {
      const [reader, peer] = apps.map(result => {
        if (result.status === 'rejected') throw result.reason
        return result.value
      })
      if (!reader || !peer) throw Error('Expected two applications')
      const query = { model: 'authors', select: { name: true } } as const
      await reader.content.query(query)
      await peer.content.query(query)
      expect((await peer.diagnostics()).cache).toMatchObject({ hits: 1 })
      const pools = await Promise.all([applicationPool(reader.database), applicationPool(peer.database)])
      expect(new Set(pools).size).toBe(2)
      expect(pools.map(pool => pool?.totalCount)).toEqual([1, 1])
      await vi.waitFor(async () => expect(await sessions()).toBe(2))
    } finally {
      await Promise.all(apps.filter(result => result.status === 'fulfilled').map(result => result.value.close()))
    }
    await vi.waitFor(async () => expect(await sessions()).toBe(0))
  })
}, 30000)
