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
      expect(await sql`SELECT model FROM aonida_cache.versions WHERE slot>=0`).toHaveLength(1)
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
    const reader = await createAppServices({ models, database: postgres({ url, onQuery: () => { calls++ } }), providers: { cache: provider } })
    const writer = await createAppServices({ models, database: postgres({ url }) })
    try {
      const author = await writer.api.create({ model: 'authors', data: { name: 'Ana' } })
      const key = { model: 'briefs', locale: 'en' }
      const doc = await writer.api.create({ ...key, data: { title: 'Release', author: author.id, privateNote: 'Private' } })
      const target = { ...key, id: doc.id }
      const request = { ...key, select: { title: true, author: { name: true } } }
      const read = () => reader.content.query(request)
      expect(await read()).toMatchObject({ items: [] })
      await provisionCache(url, schema)
      await writer.api.publish({ ...target, expectedVersion: 1 })
      const initial = await read()
      expect(initial).toEqual(await writer.content.query(request))
      expect(initial).toMatchObject({ items: [{ title: 'Release', author: { name: 'Ana' } }] })
      calls = 0
      expect(await read()).toEqual(initial)
      expect(calls).toBe(1)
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
        .toMatchObject({ items: [{ title: 'Working' }] })
      await writer.api.update({ model: 'authors', id: author.id, data: { name: 'Lee' } })
      expect(await read()).toMatchObject({ items: [{ title: 'Release', author: { name: 'Lee' } }] })
      await writer.api.publish({ ...target, expectedVersion: 3 })
      expect(await read()).toMatchObject({ items: [{ title: 'Working' }] })
      await writer.api.unpublish({ ...target, expectedVersion: 4 })
      expect(await read()).toMatchObject({ items: [] })
      expect((await reader.diagnostics()).cache!.invalidations).toBeGreaterThan(1)
    } finally { await reader.close(); await writer.close() }
  })
}, 30000)

test('commit between reading and filling cannot populate the next generation', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    await provisionCache(url, schema)
    const app = await createAppServices({ models, database: postgres({ url }), providers: { cache: memoryCache() } })
    const release = Promise.withResolvers<void>()
    try {
      const row = await app.api.create({ model: 'authors', data: { name: 'Before' } })
      const query = () => app.content.query({ model: 'authors', select: { name: true } })
      const db = app.database!.content!
      const version = db.version!.bind(db)
      const loaded = Promise.withResolvers<void>()
      vi.spyOn(db, 'version').mockImplementationOnce(version).mockImplementationOnce(async ids => {
        loaded.resolve()
        await release.promise
        return version(ids)
      })
      const first = query()
      await Promise.race([loaded.promise, first.then(() => { throw Error('missing validation') })])
      await app.api.update({ model: 'authors', id: row.id, data: { name: 'After' } })
      release.resolve()
      expect(await first).toMatchObject({ items: [{ name: 'Before' }] })
      expect((await app.diagnostics()).cache!.fills).toBe(0)
      for (let i = 0; i < 2; i++) expect(await query()).toMatchObject({ items: [{ name: 'After' }] })
      expect((await app.diagnostics()).cache).toMatchObject({ hits: 1, fills: 1 })
    } finally { release.resolve(); await app.close() }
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
    const open = () => createAppServices({ models, database: postgres({ url }), providers: { cache: {
      ...provider, open() {
        const store = provider.open()
        return { ...store, async get(id, size) { key = id; return store.get(id, size) } }
      },
    } } })
    const writer = await open()
    const control = provider.open()
    const request = { model: 'authors', select: { name: true } }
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
      expect(key).toMatch(/^aonida:content:v1:[\w-]{43}$/)
      const signed = await control.get(key, 1024)
      expect(signed).toContain('Initial')
      await control.set(key, signed!.replace('Initial', 'Forged'), 30000)
      expect(await writer.content.query(request)).toEqual(expected)
      expect((await writer.diagnostics()).cache!.corrupt).toBe(1)
      await writer.api.update({ model: 'authors', id: row.id, data: { name: 'Current' } })
      const peer = await open()
      try {
        expect(await peer.content.query(request)).toMatchObject({ items: [{ name: 'Current' }] })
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
      await app.api.createLocale({ model, id: page.id, locale: 'pl', expectedVersion: 1, data: { title: 'Start' } })
      for (const locale of ['pl', 'en', 'pl', 'en']) expect(await read(locale)).toMatchObject({
        title: locale === 'pl' ? 'Start' : 'Home', brand: 'Old', editors: [{ name: 'A' }, { name: 'B' }],
      })
      expect((await app.diagnostics()).cache).toMatchObject({ hits: 2, fills: 2 })
      await app.api.update({ model, id: page.id, scope: 'shared', expectedVersion: 2, data: { brand: 'New', editors: [b.id, a.id] } })
      for (const locale of ['pl', 'en']) expect(await read(locale)).toMatchObject({
        title: locale === 'pl' ? 'Start' : 'Home', brand: 'New', editors: [{ name: 'B' }, { name: 'A' }],
      })
      await app.database!.transaction(async () => {
        expect(await app.database!.content!.version!([model])).toBeUndefined()
      })
      await Promise.all([a, b].map(({ id }, i) => app.api.update({ model: 'authors', id, data: { name: 'new' + i } })))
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
      expect(await reader.content.query(cursor)).toEqual(await writer.content.query(cursor))
      expect((await reader.diagnostics()).cache).toMatchObject({ bypasses: 1, fills: 4 })
      await writer.api.delete({ model, id: first.id, expectedVersion: first.version })
      for (const request of requests) {
        expect(await reader.content.query(request)).toEqual(await writer.content.query(request))
      }
      expect(await reader.content.query(requests[2]!)).toMatchObject({ items: [] })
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
      const request = { model: 'authors', select: { name: true } }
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
      await app.api.update({ model: 'authors', id: row.id, data: { name: 'After' } })
      const second = query()
      // Release only after the follower either joins or completes independently.
      let completed = false
      void second.then(() => { completed = true }, () => { completed = true })
      while (!completed && !(await app.diagnostics()).cache!.coalesced) {
        await new Promise(resolve => setImmediate(resolve))
      }
      release.resolve()
      expect(await first).toMatchObject({ items: [{ name: 'Before' }] })
      expect(await second).toMatchObject({ items: [{ name: 'After' }] })
      expect((await app.diagnostics()).cache!.coalesced).toBe(0)
      expect(await query()).toMatchObject({ items: [{ name: 'After' }] })
      const context = {
        publishableGrants: [{ model: 'authors', locales: '*' as const, operations: ['find'] as const,
          fields: [{ path: 'name', read: true, filter: false, sort: false, search: false }] }],
        keyScope: { models: ['authors'], locales: '*' as const },
      }
      expect(await app.content.query(request, context)).toMatchObject({ items: [{ name: 'After' }] })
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
        const token = () => tx`SELECT token FROM aonida_cache.versions WHERE model='authors' AND writer=pg_current_xact_id()`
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
