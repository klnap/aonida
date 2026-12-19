import { expect, test, vi } from 'vite-plus/test'
import { memoryCache } from '../src/providers/cache/memory.js'
import { MikroORM } from '@mikro-orm/postgresql'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { compilePostgresSchema, postgres, migrate, diffSchema } from '../src/database/postgres/index.js'
import { provisionCache } from '../src/database/postgres/content-cache.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const models = [
  { id: 'authors', localization: 'none' as const, content: { public: true }, fields: [{ name: 'name', type: 'text' as const, content: { public: true } }] },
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
