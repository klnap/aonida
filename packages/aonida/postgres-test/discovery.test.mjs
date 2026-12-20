import { expect, test } from 'vite-plus/test'
import { scenario, indexSearch } from './testing/management.mjs'

const model = 'categories'
const discover = (exercise) =>
  scenario(exercise, [], undefined, undefined, undefined, { discovery: true })
test(
  'editorial results distinguish locale drafts, published titles and later modifications',
  () =>
    discover(async context => {
      const { dashboard, services: { api }, request } = context
      await indexSearch(context)
      const client = await dashboard()
      const { id, version } = await api.create({
        model,
        locale: 'en',
        data: { identifier: 'park', slug: 'park', name: 'Park' },
      })
      const query = { q: 'Park', stage: 'draft', locale: 'en' }
      const hits = await client.searchDashboard({ ...query, model })
      expect(hits.results).toMatchObject([{ model, id }])
      expect(await client.searchDashboard({ ...query, model: [model, model] })).toEqual(hits)
      await request('/api/admin/search?q=Park&stage=draft&models=categories', 'GET', undefined, 400)
      const pl = await api.createLocale({
        model,
        id,
        locale: 'pl',
        expectedVersion: version,
        data: { name: 'Ogród', slug: 'ogrod' },
      })
      const feed = async (mode, locale) =>
        (await client.editorialFeed(mode, locale, !locale)).entries
      expect(await feed('drafts', 'en')).toMatchObject([{ id, locale: 'en', status: 'draft' }])
      expect(await feed('published', 'pl')).toEqual([])
      const published = await api.publish({
        model,
        id,
        locale: 'en',
        expectedVersion: pl.version,
        includeShared: true,
      })
      await api.update({
        model,
        id,
        locale: 'en',
        expectedVersion: published.version,
        data: { name: 'Garden' },
      })
      expect(await feed('published', 'en')).toMatchObject([{ id, locale: 'en' }])
      expect(await feed('edited', 'en')).toMatchObject([{ id, locale: 'en', status: 'modified' }])
      // The combined feed lists one entry per document, using its most recent edit.
      expect(await feed('edited')).toMatchObject([{ id, locale: 'en', status: 'modified' }])
      expect(await feed('drafts', 'pl')).toMatchObject([{ id, locale: 'pl', status: 'draft' }])
      const ids = [
        { model, id, locale: 'pl' },
        { model, id, locale: 'en' },
        { model: 'unregistered', id },
      ]
      const refs = async (stage, allLocales, locale = 'en') =>
        (await client.resolveSearchReferences({ ids, locale, stage, allLocales })).references
      const draft = await refs('draft', true)
      expect(draft).toMatchObject([
        { id, available: true, locale: 'pl' },
        { id, available: true, locale: 'en' },
        { id, available: false },
      ])
      expect(draft[2]).not.toHaveProperty('title')
      // All-locales mode keeps the shared parent without substituting a draft title.
      const live = await refs('published', true)
      expect(live).toMatchObject([
        { id, available: true, title: id },
        { id, available: true, locale: 'en', title: 'Park' },
        { available: false },
      ])
      expect(live[0]).not.toHaveProperty('locale')
      expect((await refs('published', false, 'pl'))[0]).toMatchObject({ available: false, id })
      expect(draft[0].title).toBe('Ogród')
      expect(draft[1].title).toBe('Garden')
      expect((await refs('draft', false))[0]).toEqual(draft[1])
    }),
  30000,
)

test('disabled discovery and malformed requests return explicit errors without changing the next read', async () => {
  await scenario(async ({ dashboard }) => {
    const client = await dashboard()
    await expect(client.searchDashboard({ stage: 'draft', q: 'Park' })).rejects.toMatchObject({
      code: 'SEARCH_DISABLED',
    })
    await expect(client.editorialFeed('drafts', 'en', false)).rejects.toMatchObject({
      code: 'METHOD_UNAVAILABLE',
    })
  })
  await discover(async ({ request, dashboard }) => {
    const client = await dashboard()
    for (const query of [
      'editorial-feed?mode=edited&limit=51',
      'editorial-feed?mode=drafts&locale=en&workspace=all',
      'search?q=park&stage=draft&scope=unknown',
      'search?q=park&stage=draft&model=',
      'search?q=park&stage=draft&model=categories,unknown',
      'search?q=park&stage=draft&model=categories,',
      'search/references?stage=draft&refs=bad',
      'search/references?stage=draft&refs=%5Bnull%5D',
      'search/references?stage=wrong',
    ]) {
      expect((await request('/api/admin/' + query, 'GET', undefined, 400)).error.code).toBe(
        'QUERY_VALIDATION_ERROR',
      )
    }
    expect((await client.resolveSearchReferences({ ids: [], stage: 'draft' })).references).toEqual(
      [],
    )
    // The local routes are enabled but no search provider was configured.
    await expect(
      client.searchDashboard({ stage: 'draft', q: 'absent', locale: 'en' }),
    ).rejects.toMatchObject({ status: 503, code: 'SEARCH_UNAVAILABLE' })
  })
}, 30000)
