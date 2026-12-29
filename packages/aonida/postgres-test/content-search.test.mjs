import { expect, test } from 'vite-plus/test'
import { customScenario, scenario } from './testing/management.mjs'
import { Model, text, integer, richText } from '../src/models/declarations.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { preparePostgresSearch, backfillPostgresSearch } from '../src/database/postgres/index.js'

const model = 'guides'
const content = { public: true, search: true }
const guides = Model({
  name: model,
  localization: 'document',
  lifecycle: { drafts: true, revisions: true },
  content: { public: true },
  search: { fields: { title: 'high', description: 'low', internal: 'high' } },
  schema: {
    title: text({ required: false, content: { ...content, sort: true, filter: ['equals'] } }),
    description: text({ required: false, content }),
    internal: text({ required: false }),
  },
})
function indexed(exercise) {
  return customScenario([guides], async ({ services: { api, content, search, diagnostics }, sql, url }) => {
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
      searchCheck: async () => (await diagnostics()).checks.find(check => check.capability === 'search'),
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
      expect(await query('cafe')).toMatchObject({ results: [{ id: first.id }] })
      for (const term of ['quasar', '!!!', 'Unreleased'])
        expect((await query(term)).results, term).toEqual([])
      expect((await query(first.id)).results).toEqual([{ id: first.id }])
      expect(await query(first.id, { where: { title: { eq: 'Bakery' } }, pagination: { total: true } }))
        .toMatchObject({ results: [], pagination: { total: { items: 0 } } })
      expect(
        await query('Coffee', {
          sort: 'title',
          pagination: { mode: 'page', page: 1, limit: 1, total: true },
        }),
      ).toMatchObject({ results: [{ id: second.id }], pagination: { total: { items: 2 }, nav: { has: { next: true } } } })
      expect((await query('Coffee', { where: { title: { equals: 'Café' } } })).results).toEqual([
        { id: first.id },
      ])
      const key = { model, id: first.id, locale }
      const changed = await api.update({
        ...key,
        expectedVersion: first.version,
        data: { title: 'Alpine', description: 'Mountain' },
      })
      expect((await query('cafe')).results).toEqual([{ id: first.id }])
      expect((await query('Alpine')).results).toEqual([])
      await api.publish({ ...key, expectedVersion: changed.version })
      expect((await query('Alpine')).results).toEqual([{ id: first.id }])
      expect((await query('cafe')).results).toEqual([])
      await sql`UPDATE public.aonida_search_state SET fingerprint='outdated'`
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
      expect(await editor('Coffee', {}, { pagination: { limit: 1 } })).toMatchObject({
        pagination: { nav: { has: { next: true } } },
        results: [{ id: draft.id, title: 'Coffee draft' }],
      })
      expect(
        await editor('Coffee', { ids: [second.id], fields: ['description'] }, { pagination: { limit: 1 } }),
      ).toMatchObject({ pagination: { nav: { has: { next: false } } }, results: [{ id: second.id, title: second.id }] })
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
    indexed(async ({ url, schema, prepare, backfill, query, api, second, locale, searchCheck }) => {
      const { postgresSearchStatus } =
        await import('../src/database/postgres/search-provisioning.js')
      expect(await postgresSearchStatus({ url, schema })).toMatchObject({ prepared: false })
      expect(await searchCheck()).toMatchObject({ status: 'degraded', remediation: expect.stringContaining('search:status') })
      await prepare()
      await backfill()
      await preparePostgresSearch({ url, schema }, { model })
      await backfillPostgresSearch({ url, schema }, 1)
      expect(await postgresSearchStatus({ url, schema })).toMatchObject({ ready: false, model })
      expect(await searchCheck()).toMatchObject({ status: 'degraded', message: expect.stringContaining(model) })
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
      expect(await searchCheck()).toMatchObject({ status: 'healthy', message: expect.stringContaining('Pending sources: 0') })
      expect((await query('krakow')).results).toEqual([{ id: second.id }])
      expect((await query('Bakery')).results).toEqual([])
    }),
  30000,
)

test(
  'ranked lists apply authorized fields, filters and stable pages before counts',
  () =>
    indexed(async ({ api, first, second, prepare, backfill, locale, query }) => {
      await prepare()
      await backfill()
      const find = (search, options = {}) => api.find({ model, locale, search, pagination: { total: true }, ...options })
      expect((await find('quasar')).pagination.total.items).toBe(3)
      const context = {
        actor: { type: 'user', id: 'editor' },
        authorization: {
          superAdmin: false,
          permissions: ['field.guides.title:read'],
          roles: [],
        },
      }
      expect(await find('quasar', { context })).toMatchObject({ results: [], pagination: { total: { items: 0 } } })
      expect((await find('cafe', { context })).results.map((doc) => doc.id)).toEqual([first.id])
      expect((await find('coffee', { where: { id: { eq: second.id } } })).pagination.total.items).toBe(1)
      expect(await find('coffee', { pagination: { page: 10, limit: 1, total: true } })).toMatchObject({ results: [], pagination: { total: { items: 3 } } })
      expect((await find('coffee', { stage: 'published' })).pagination.total.items).toBe(2)
      expect((await find('coffee', { sort: ['title'], pagination: { limit: 1 } })).results[0].id).toBe(second.id)
      expect((await find('   ')).pagination.total.items).toBe(0)
      expect((await query('quasar')).results).toEqual([])
      for (const [title, term] of [
        ['Łódź', 'lodz'],
        ['żółć', 'zolc'],
        ['München', 'munchen'],
        ['Biżuteria', 'bizuteria'],
        ['Kraków', '  KRAKOW  '],
        ['Gdańsk', 'gdansk'],
        ['Wrocław', 'wroclaw'],
        ['Christmas gift guide', 'christ'],
        ['iPhone', 'iphnoe'],
        ['SKU-123', 'SKU-123'],
        ["O'Brien", "o'brien"],
        ['Winter   sale', 'winter sale'],
        ['Modern architecture', '"modern architecture"'],
        ['Article', 'articel'],
        ['INV-2026-001', 'INV-2026-001'],
        ['john@example.com', 'john@example.com'],
      ]) {
        const row = await api.create({ model, locale, data: { title } })
        expect((await find(term)).results[0]?.id, term).toBe(row.id)
        if (title === 'Article') expect((await find('article')).results[0].id).toBe(row.id)
      }
    }),
  30000,
)

test('rich text, typed matches and visibility survive direct writes, rollback and schema changes', async () => {
  const define = (exclude) =>
    Model({
      name: 'manual',
      localization: 'none',
      search: false,
      dashboard: { search: { exclude } },
      schema: {
        title: text({ required: false }),
        value: integer({ required: false }),
        body: richText({ required: false }),
        notes: text({ required: false }),
        apiToken: text({ required: false }),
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
    const block = (type, ...content) => ({ type, content })
    const leaf = text => ({ type: 'text', text, marks: [{ type: 'link', attrs: { href: 'secret' } }] })
    const doc = block('doc', block('heading', leaf('Christ'), leaf('mas')),
      block('blockquote', block('paragraph', leaf('guide'))),
      block('bulletList', block('listItem', block('paragraph', leaf('gift')),
        block('orderedList', block('listItem', block('paragraph', leaf('ideas')))))),
      block('table', block('tableRow', block('tableCell', block('paragraph', leaf('price'))))),
      block('figure', block('caption', leaf('photo'))), block('unknown', leaf('hidden')))
    expect((await sql`SELECT public.aonida_search_prose(${JSON.stringify(doc)}::jsonb) AS body`)[0].body).toBe('Christmas guide gift ideas price photo')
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
    const find = (search) => api.find({ model, search, pagination: { total: true } })
    for (const term of ['12345', '"modern architecture"', 'restricted'])
      expect((await find(term)).pagination.total.items, term).toBe(1)
    for (const term of ['1234', 'paragraph', 'secretvalue'])
      expect((await find(term)).pagination.total.items, term).toBe(0)
    expect(await sql`SELECT field FROM public.aonida_search_entries WHERE field='apiToken'`).toEqual([])
    await expect(
      sql.begin(async (tx) => {
        await tx`UPDATE manual SET title='Pending' WHERE id=${id}`
        await tx`SAVEPOINT edit`
        await tx`UPDATE manual SET title='Temporary' WHERE id=${id}`
        await tx`ROLLBACK TO SAVEPOINT edit`
        expect(await tx`SELECT normalized FROM public.aonida_search_entries WHERE field='title'`).toEqual([
          { normalized: 'pending' },
        ])
        expect((await find('Pending')).pagination.total.items).toBe(0)
        throw new Error('rollback edit')
      }),
    ).rejects.toThrow('rollback edit')
    expect((await find('Starter')).pagination.total.items).toBe(1)
    await index([define(['notes'])])
    expect(await sql`SELECT field FROM public.aonida_search_entries WHERE field='notes'`).toEqual([])
    await expect(find('restricted')).rejects.toMatchObject({ code: 'SEARCH_UNAVAILABLE' })
    await index(models)
    expect((await find('restricted')).pagination.total.items).toBe(1)
    const repeated = block('doc', block('paragraph', { type: 'text', text: 'Christmas '.repeat(180) }))
    const incidental = await api.create({ model, data: { title: 'Calendar', body: repeated } })
    const exact = await api.create({ model, data: { title: 'Christmas', body: repeated } })
    expect((await find('Christmas')).results.map(row => row.id)).toEqual([exact.id, incidental.id])
    for (const term of ['!', ' ', 'zz']) expect((await find(term)).results).toEqual([])
    await sql`DELETE FROM manual WHERE id=${id}`
    expect(await sql`SELECT field FROM public.aonida_search_entries WHERE document_id=${id}`).toEqual([])
  })
}, 30000)

test('public global ranking precedes cursor pagination and groups continue independently', async () => {
  const models = ['searchProducts', 'searchArticles'].map(name => Model({
    name, localization: 'none', content: { public: true }, search: { fields: { title: 'high' } },
    schema: { title: text({ required: false, content: { ...content, filter: ['equals'] } }), privateNote: text({ required: false }) },
  }))
  await scenario(async ({ services: { api, content }, sql, url }) => {
    const schema = compileAppSchema({ models })
    await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
    await sql`CREATE EXTENSION IF NOT EXISTS unaccent`
    for (const model of ['searchProducts', 'searchArticles']) for (const title of ['Coffee', 'Coffee and cakes'])
      await api.create({ model, data: { title, privateNote: 'invisible' } })
    await preparePostgresSearch({ url, schema })
    let progress = await backfillPostgresSearch({ url, schema }, 100)
    for (let i = 0; i < 8 && !progress.ready; i++) progress = await backfillPostgresSearch({ url, schema }, 100)
    expect(progress.ready).toBe(true)
    const search = options => content.query({ operation: 'search', query: 'Coffee', ...options })
    const model = ['searchProducts', 'searchArticles']
    const restricted = { publishableGrants: [{ model: 'searchProducts', locales: '*', operations: ['find'],
      fields: [{ path: 'title', read: true, search: true, filter: false, sort: false }] }] }
    const scoped = await content.query({ operation: 'search', query: 'Coffee', highlight: true,
      select: { title: true }, pagination: { total: true } }, restricted)
    expect(scoped.pagination.total.items).toBe(2)
    expect(scoped.results.map(hit => hit.model)).toEqual(['searchProducts', 'searchProducts'])
    expect(scoped.results[0].meta.highlights).toEqual({ title: [{ text: 'Coffee', matched: true }] })
    await expect(content.query({ operation: 'search', query: 'Coffee', model: 'searchProducts',
      where: { title: { eq: 'Coffee' } } }, restricted)).rejects.toMatchObject({ code: 'INVALID_FILTER' })
    const first = await search({ model, pagination: { mode: 'cursor', limit: 2, total: true } })
    expect(first.results[0]).not.toHaveProperty('meta')
    const projected = await search({ highlight: true, model: {
      searchProducts: { where: { title: { eq: 'Coffee' } }, select: { title: true } },
      searchArticles: { select: { id: true } },
    } })
    expect(projected.results).toHaveLength(3)
    for (const hit of projected.results) expect(hit.meta.highlights).toEqual(hit.model === 'searchProducts'
      ? { title: [{ text: 'Coffee', matched: true }] } : {})
    await expect(search({ highlight: 'yes' })).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(first.pagination.total).toEqual({ items: 4 })
    expect(first.results.map(row => row.data.title)).toEqual(['Coffee', 'Coffee'])
    const second = await search({ model, pagination: { mode: 'cursor', after: first.pagination.nav.cursors.next } })
    expect(second.results.map(row => row.data.title)).toEqual(['Coffee and cakes', 'Coffee and cakes'])
    expect(JSON.stringify([...first.results, ...second.results])).not.toContain('invisible')
    const groups = await search({ groupBy: 'model', model: {
      searchProducts: { pagination: { mode: 'cursor', limit: 1 } }, searchArticles: { pagination: false, select: { title: true } },
    } })
    expect(groups.results.searchArticles).toEqual([{ title: 'Coffee' }, { title: 'Coffee and cakes' }])
    expect(groups.pagination.searchArticles).toBe(false)
    const next = await search({ highlight: true, groupBy: 'model', model: { searchProducts: {
      pagination: { mode: 'cursor', after: groups.pagination.searchProducts.nav.cursors.next }, select: { title: true },
    } } })
    expect(next.meta.highlights.searchProducts).toEqual([{ title: [{ text: 'Coffee', matched: true }, { text: ' and cakes', matched: false }] }])
    expect(next.results).toEqual({ searchProducts: [{ title: 'Coffee and cakes' }] })
    const title = 'Łódź Café'.normalize('NFD')
    await api.create({ model: model[0], data: { title, privateNote: 'lodz' } })
    const folded = await search({ query: '  LODZ  cafe ', highlight: true })
    expect(folded.results[0].meta.highlights).toEqual({ title: [{ text: folded.results[0].data.title, matched: true }] })
    await api.create({ model: model[0], data: { title: 'Article' } })
    const fuzzy = await search({ query: 'articel', model: model[0], highlight: true })
    expect(fuzzy.results).toMatchObject([{ data: { title: 'Article' }, meta: { highlights: {} } }])
    expect(Object.keys(fuzzy.results[0].meta.highlights)).toEqual([])
  }, [], undefined, undefined, undefined, { models, contentAPI: { cursorSecret: crypto.randomUUID() } })
})

test('delivery search matches only the selected public translation while editorial reads stay exact', () =>
  customScenario([guides], async ({ services: { project, api, content }, sql, url }) => {
    const { indexSearch } = await import('./testing/management.mjs')
    await project.registerLocale({ code: 'fr', group: 'French', fallback: 'en' })
    await project.registerLocale({ code: 'fr-CA', group: 'French', fallback: 'fr' })
    const locale = 'fr-CA'
    const { id, version } = await api.create({ model, locale: 'en', data: { title: 'Coffee', internal: 'Secret' } })
    await api.publish({ model, id, locale: 'en', expectedVersion: version, includeShared: true })
    await indexSearch({ sql, url }, [guides])
    const read = search => content.query({ model, locale, select: { title: true }, ...(search && { search }) }).then(r => r.results)
    expect(await read('Coffee')).toEqual([{ title: 'Coffee' }])
    expect(await read('Secret')).toEqual([])
    expect(await api.findById({ model, id, locale })).toBeNull()
    const source = await api.findById({ model, id, locale: 'en' })
    const draft = await api.createLocale({ model, id, locale: 'fr', data: { title: 'Boisson' }, expectedVersion: source.version })
    expect(await read('Boisson')).toEqual([])
    expect(await read()).toEqual([{ title: 'Coffee' }])
    await api.publish({ model, id, locale: 'fr', expectedVersion: draft.version, includeShared: true })
    expect(await read('Coffee')).toEqual([])
    expect(await read('Boisson')).toEqual([{ title: 'Boisson' }])
    expect(await read(id)).toEqual([{ title: 'Boisson' }])
    const current = await api.findById({ model, id, locale: 'fr' })
    await api.unpublish({ model, id, locale: 'fr', expectedVersion: current.version })
    expect(await read('Boisson')).toEqual([])
    expect(await read('Coffee')).toEqual([{ title: 'Coffee' }])
  }), 30000)
