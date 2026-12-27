import { expect, test } from 'vite-plus/test'
import { customScenario, scenario, indexSearch } from './testing/management.mjs'
import {
  Model,
  text,
  number,
  integer,
  percentage,
  rating,
  duration,
  boolean,
  slider,
} from '../src/models/declarations.js'

const model = 'scores'
const scores = Model({
  name: model,
  localization: 'none',
  schema: {
    name: text({ required: false }),
    price: number({ required: false }),
    count: integer({ required: false }),
    share: percentage({ required: false }),
    stars: rating({ required: false }),
    elapsed: duration({ required: false, unit: 'minutes' }),
    level: slider({ required: false, min: 0, max: 10, step: 1 }),
    enabled: boolean({ required: false }),
  },
})
const path = '/api/admin/models/scores/documents'
async function seed(api) {
  const rows = []
  for (const [name, n] of [
    ['Low', 1],
    ['Mid', 2],
    ['High', 3],
  ])
    rows.push(
      await api.create({
        model,
        data: {
          name,
          price: n + 0.5,
          count: n,
          share: n * 10,
          stars: n,
          elapsed: n * 60,
          level: n,
          enabled: n !== 2,
        },
      }),
    )
  return rows
}

test(
  'collection filters compare numeric values in field units before sorting and pagination',
  () =>
    customScenario([scores], async ({ services: { api }, request }) => {
      const [, mid, high] = await seed(api)
      const { models } = await request('/api/admin/bootstrap')
      expect(models[0].fields.find((field) => field.name === 'elapsed')).toMatchObject({
        unit: 'minutes',
      })
      for (const [key, value] of Object.entries({
        price: 'gte:2.5',
        count: 'gt:1',
        share: 'gte:20',
        stars: 'gt:1',
        elapsed: 'gte:2',
        level: 'gte:2',
      })) {
        const query = path + '?sort=-price&filter.' + key + '=' + value
        for (const [page, row] of [
          [1, high],
          [2, mid],
        ]) {
          const result = await request(query + '&pagination=' + JSON.stringify({ page, limit: 1, total: true }))
          expect(
            result.results.map((doc) => doc.id),
            key,
          ).toEqual([row.id])
          expect(result.pagination.total.items, key).toBe(2)
        }
      }
    }),
  60000,
)

test(
  'collection projections, search and constraints preserve matching identities',
  () =>
    customScenario([scores], async ({ services: { api }, request, sql, url }) => {
      const [low, mid, high] = await seed(api)
      await indexSearch({ sql, url }, [scores])
      const search = await request(path + '?q=ig&filter.enabled=true')
      expect(search.results.map((doc) => doc.id)).toEqual([high.id])
      for (const view of ['selection', 'relationship']) {
        const projected = await request(path + '?q=ig&filter.enabled=true&pagination={"total":true}&view=' + view)
        expect(projected.results.map((doc) => doc.id)).toEqual([high.id])
        expect(projected.pagination.total.items).toBe(1)
      }
      const selected = await request(path + '?filter.enabled=false&view=selection')
      expect(selected.results).toEqual([
        { id: mid.id, createdAt: expect.any(String), updatedAt: expect.any(String) },
      ])
      expect(selected.translations).toEqual({})
      const related = await request(path + '?view=relationship&filter.name=Lo')
      expect(related.results).toMatchObject([{ id: low.id, name: 'Low' }])
      expect(related.results[0]).not.toHaveProperty('price')
      const conditions = [
        { field: 'price', operator: 'gte', value: '2.5' },
        { field: 'enabled', operator: 'isTrue' },
        { field: 'name', operator: 'eq', value: 'Low', join: 'or' },
      ]
      const result = await request(
        path + '?sort=price&filterExpression=' + encodeURIComponent(JSON.stringify(conditions)),
      )
      expect(result.results.map((doc) => doc.id)).toEqual([low.id, high.id])
    }),
  60000,
)

test(
  'malformed filters and ambiguous collection requests fail without falling back to an unrestricted result',
  () =>
    customScenario([scores], async ({ request }) => {
      for (const query of [
        'page=1&page=2',
        'limit=101',
        'page=1000001',
        'view=bad',
        'unknown=value',
        'stage=future',
        'translation=bad',
        'publication=draft',
        'workspace=one',
        'filter.unknown=x',
        'filter.enabled=yes',
        'filter.price=gte:1:2',
        'filter.price=NaN',
        'filter.count=1.5',
        'filter.share=101',
        'filter.stars=6',
        'filter.level=gt:11',
        'q=' + 'a'.repeat(201),
      ]) {
        await request(path + '?' + query, 'GET', undefined, 400)
      }
    }),
  60000,
)

test('localized detail keeps the selected lifecycle when translation lookup omits its default lifecycle', async () => {
  await scenario(async ({ request, services: { api } }) => {
    const draft = await api.create({
      model: 'categories',
      locale: 'en',
      data: { identifier: 'hero', slug: 'hero', name: 'Initial' },
    })
    const identity = { model: 'categories', id: draft.id, stage: 'draft' }
    const full = await api.getTranslations(identity)
    expect(full.lifecycle).toBeDefined()
    const lean = await api.getTranslations({ ...identity, includeLifecycle: false })
    expect(lean).toEqual({ id: draft.id, translations: full.translations })
    const detail = await request(
      '/api/admin/models/categories/documents/' + draft.id + '?locale=en&stage=draft',
    )
    expect(detail.translations).toEqual(full.translations)
    const [selected] = await api.getLifecycleMetadata({
      model: identity.model,
      ids: [draft.id],
      locale: 'en',
    })
    expect(detail.lifecycle).toEqual(selected)
    expect(detail.lifecycle.status).toBe('draft')
  })
}, 30000)
