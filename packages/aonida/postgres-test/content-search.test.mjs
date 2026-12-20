import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { Model, text, integer, richText } from '../src/models/declarations.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { preparePostgresSearch, backfillPostgresSearch } from '../src/database/postgres/index.js'

const model = 'guides'
const content = { public: true, search: true }
const guides = Model.collection({
  name: model,
  localization: 'document',
  lifecycle: { drafts: true, revisions: true },
  content: { public: true },
  search: { fields: { title: 'high', description: 'low', internal: 'high' } },
  fields: {
    title: text({ content: { ...content, sort: true, filter: ['equals'] } }),
    description: text({ content }),
    internal: text(),
  },
})
function indexed(exercise) {
  return customScenario([guides], async ({ services: { api, content, search }, sql, url }) => {
    const locale = 'en'
    const schema = compileAppSchema({ models: [guides] })
    const add = async (title, description, publish = true) => {
      const doc = await api.create({
        model,
        locale,
        data: { title, description, internal: 'quasar' },
      })
      if (!publish) return doc
      return api.publish({
        model,
        locale,
        id: doc.id,
        expectedVersion: doc.version,
        includeShared: true,
      })
    }
    const first = await add('Café', 'Coffee café')
    const second = await add('Bakery', 'Coffee and cakes')
    const draft = await add('Coffee draft', 'Unreleased', false)
    const query = (search, extra = {}) =>
      content.query({ operation: 'find', model, locale, search, select: { id: true }, ...extra })
    const editor = (query, grant = {}, extra = {}) =>
      search({
        query,
        stage: 'draft',
        locale,
        visibility: {
          grants: [
            { model, fields: ['title', 'description'], ids: 'all', matchIdentity: true, ...grant },
          ],
        },
        ...extra,
      })
    await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
    await sql`CREATE EXTENSION IF NOT EXISTS unaccent`
    const prepare = () => preparePostgresSearch({ url, schema })
    const backfill = async () => {
      const advance = () => backfillPostgresSearch({ url, schema }, 2)
      const firstBatch = await advance()
      expect(firstBatch).toMatchObject({ ready: false, rows: 2 })
      await expect(query('Coffee')).rejects.toMatchObject({ code: 'SEARCH_INCOMPLETE' })
      let total = firstBatch.rows
      for (let i = 0; i < 12; i++) {
        const progress = await advance()
        total += progress.rows
        if (progress.ready) break
      }
      // Three identities and three translations. Current rows also resolve active drafts.
      expect(total).toBe(6)
      expect(await advance()).toEqual({ ready: true, rows: 0 })
    }
    await exercise({
      api,
      sql,
      url,
      schema,
      first,
      second,
      draft,
      editor,
      query,
      prepare,
      backfill,
      locale,
    })
  })
}
test(
  'search fails closed before preparation and backfill, then publishes only eligible matching records',
  () =>
    indexed(async ({ api, sql, first, second, query, prepare, backfill, locale }) => {
      await expect(query('Coffee')).rejects.toMatchObject({ code: 'SEARCH_UNAVAILABLE' })
      await prepare()
      await expect(query('Coffee')).rejects.toMatchObject({ code: 'SEARCH_INCOMPLETE' })
      await backfill()
      expect(await query('cafe')).toMatchObject({ items: [{ id: first.id }] })
      for (const term of ['quasar', '!!!', 'Unreleased'])
        expect((await query(term)).items, term).toEqual([])
      expect((await query(first.id)).items).toEqual([{ id: first.id }])
      expect(
        await query('Coffee', {
          sort: 'title',
          pagination: { mode: 'page', page: 1, limit: 1, includeTotal: true },
        }),
      ).toMatchObject({ items: [{ id: second.id }], pageInfo: { total: 2, hasNextPage: true } })
      expect((await query('Coffee', { where: { title: { equals: 'Café' } } })).items).toEqual([
        { id: first.id },
      ])
      const key = { model, id: first.id, locale }
      const changed = await api.update({
        ...key,
        expectedVersion: first.version,
        data: { title: 'Alpine', description: 'Mountain' },
      })
      expect((await query('cafe')).items).toEqual([{ id: first.id }])
      expect((await query('Alpine')).items).toEqual([])
      await api.publish({ ...key, expectedVersion: changed.version })
      expect((await query('Alpine')).items).toEqual([{ id: first.id }])
      expect((await query('cafe')).items).toEqual([])
      await sql`UPDATE tbd_search.state SET fingerprint='outdated'`
      await expect(query('Alpine')).rejects.toMatchObject({ code: 'SEARCH_UNAVAILABLE' })
    }),
  60000,
)

test(
  'editorial search applies ID and field grants before ranking, limiting and title resolution',
  () =>
    indexed(async ({ api, editor, prepare, backfill, first, second, draft, locale }) => {
      await prepare()
      await backfill()
      expect(await editor('Coffee', {}, { limit: 1 })).toMatchObject({
        truncated: true,
        results: [{ id: draft.id, title: 'Coffee draft' }],
      })
      expect(
        await editor('Coffee', { ids: [second.id], fields: ['description'] }, { limit: 1 }),
      ).toMatchObject({ truncated: false, results: [{ id: second.id, title: second.id }] })
      expect(
        (await editor('Coffee', { fields: ['title'] }, { stage: 'published' })).results,
      ).toEqual([])
      expect((await editor('quasar')).results).toEqual([])
      expect(
        (await editor('quasar', { fields: ['internal'], ids: [first.id] })).results,
      ).toMatchObject([{ id: first.id, title: first.id }])
      expect((await editor(second.id, { fields: [] })).results).toMatchObject([
        { id: second.id, tier: 1, title: second.id },
      ])
      expect((await editor(second.id, { matchIdentity: false })).results).toEqual([])
      expect((await editor('Coffee', {}, { locale: 'pl' })).results).toEqual([])
      await api.delete({ model, id: draft.id, expectedVersion: draft.version })
      expect((await editor('Coffee', { fields: ['title'] })).results).toEqual([])
      expect((await editor(draft.id)).results).toEqual([])
      const abort = new AbortController()
      abort.abort(new Error('Stopped'))
      await expect(editor('Coffee', {}, { signal: abort.signal, locale })).rejects.toThrow(
        'Stopped',
      )
    }),
  60000,
)

test(
  'model rebuild resumes bounded batches and preserves a newer title',
  () =>
    indexed(async ({ url, schema, prepare, backfill, query, api, second, locale }) => {
      const { postgresSearchStatus } =
        await import('../src/database/postgres/search-provisioning.js')
      expect(await postgresSearchStatus({ url, schema })).toMatchObject({ prepared: false })
      await prepare()
      await backfill()
      await preparePostgresSearch({ url, schema }, { model })
      await backfillPostgresSearch({ url, schema }, 1)
      expect(await postgresSearchStatus({ url, schema })).toMatchObject({ ready: false, model })
      const changed = await api.update({
        model,
        locale,
        id: second.id,
        expectedVersion: second.version,
        data: { title: 'Kraków' },
      })
      await api.publish({
        model,
        locale,
        id: second.id,
        expectedVersion: changed.version,
        includeShared: true,
      })
      await preparePostgresSearch({ url, schema }, { model })
      for (let i = 0; i < 10; i++)
        if ((await backfillPostgresSearch({ url, schema }, 2)).ready) break
      expect((await query('krakow')).items).toEqual([{ id: second.id }])
      expect((await query('Bakery')).items).toEqual([])
    }),
  30000,
)

test(
  'ranked lists apply authorized fields, filters and stable pages before counts',
  () =>
    indexed(async ({ api, first, second, prepare, backfill, locale, query }) => {
      await prepare()
      await backfill()
      const find = (search, options = {}) => api.find({ model, locale, search, ...options })
      expect((await find('quasar')).totalDocs).toBe(3)
      const context = {
        actor: { type: 'user', id: 'editor' },
        authorization: {
          superAdmin: false,
          permissions: ['field.guides.title:read'],
          roles: [],
        },
      }
      expect(await find('quasar', { context })).toMatchObject({ docs: [], totalDocs: 0 })
      expect((await find('cafe', { context })).docs.map((doc) => doc.id)).toEqual([first.id])
      expect((await find('coffee', { where: { id: { eq: second.id } } })).totalDocs).toBe(1)
      expect(await find('coffee', { page: 10, limit: 1 })).toMatchObject({ docs: [], totalDocs: 3 })
      expect((await find('coffee', { stage: 'published' })).totalDocs).toBe(2)
      expect((await find('coffee', { sort: ['title'], limit: 1 })).docs[0].id).toBe(second.id)
      expect((await find('   ')).totalDocs).toBe(0)
      expect((await query('quasar')).items).toEqual([])
      for (const [title, term] of [
        ['Łódź', 'lodz'],
        ['żółć', 'zolc'],
        ['München', 'munchen'],
        ['Modern architecture', '"modern architecture"'],
        ['Article', 'articel'],
        ['INV-2026-001', 'INV-2026-001'],
        ['john@example.com', 'john@example.com'],
      ]) {
        const row = await api.create({ model, locale, data: { title } })
        expect((await find(term)).docs[0]?.id, term).toBe(row.id)
      }
    }),
  30000,
)

test('rich text, typed matches and visibility survive direct writes, rollback and schema changes', async () => {
  const define = (exclude) =>
    Model.collection({
      name: 'manual',
      localization: 'none',
      search: false,
      dashboard: { search: { exclude } },
      fields: {
        title: text(),
        value: integer(),
        body: richText(),
        notes: text(),
        apiToken: text(),
      },
    })
  const models = [define([])]
  await customScenario(models, async ({ services: { api }, sql, url }) => {
    await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
    await sql`CREATE EXTENSION IF NOT EXISTS unaccent`
    const index = async (models) => {
      const options = { schema: compileAppSchema({ models }), url }
      await preparePostgresSearch(options)
      expect(await backfillPostgresSearch(options, 50)).toMatchObject({ ready: true })
    }
    await index(models)
    const model = 'manual'
    const body = {
      type: 'doc',
      content: ['Modern', 'architecture'].map((text) => ({
        type: 'paragraph',
        content: [{ type: 'text', text }],
      })),
    }
    const { id } = await api.create({
      model,
      data: { title: 'Starter', value: 12345, body, notes: 'restricted', apiToken: 'secretvalue' },
    })
    const find = (search) => api.find({ model, search })
    for (const term of ['12345', '"modern architecture"', 'restricted'])
      expect((await find(term)).totalDocs, term).toBe(1)
    for (const term of ['1234', 'paragraph', 'secretvalue'])
      expect((await find(term)).totalDocs, term).toBe(0)
    expect(await sql`SELECT field FROM tbd_search.entries WHERE field='apiToken'`).toEqual([])
    await expect(
      sql.begin(async (tx) => {
        await tx`UPDATE manual SET title='Pending' WHERE id=${id}`
        await tx`SAVEPOINT edit`
        await tx`UPDATE manual SET title='Temporary' WHERE id=${id}`
        await tx`ROLLBACK TO SAVEPOINT edit`
        expect(await tx`SELECT normalized FROM tbd_search.entries WHERE field='title'`).toEqual([
          { normalized: 'pending' },
        ])
        expect((await find('Pending')).totalDocs).toBe(0)
        throw new Error('rollback edit')
      }),
    ).rejects.toThrow('rollback edit')
    expect((await find('Starter')).totalDocs).toBe(1)
    await index([define(['notes'])])
    expect(await sql`SELECT field FROM tbd_search.entries WHERE field='notes'`).toEqual([])
    await expect(find('restricted')).rejects.toMatchObject({ code: 'SEARCH_UNAVAILABLE' })
    await index(models)
    expect((await find('restricted')).totalDocs).toBe(1)
    await sql`DELETE FROM manual WHERE id=${id}`
    expect(await sql`SELECT field FROM tbd_search.entries WHERE document_id=${id}`).toEqual([])
  })
}, 30000)
