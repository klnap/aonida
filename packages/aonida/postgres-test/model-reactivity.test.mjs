import { expect, test } from 'vite-plus/test'
import { Model, generated, text, slug, relationship } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const article = Model({
  name: 'stories', useAsTitle: 'headline', localization: 'none',
  lifecycle: { drafts: true, revisions: true },
  schema: {
    headline: text(),
    slug: slug({ computed: { resolve: ({ data }) => data.headline, override: true }, unique: true }),
    heading: generated({ resultType: 'string', expression: { op: 'uppercase', value: { op: 'field', path: 'headline' } } }),
  },
})

test('parallel drafts reserve unique slugs and manual edits survive subsequent saves', () =>
  customScenario([article], async ({ services: { api }, request }) => {
    const model = 'stories'
    const create = () => api.create({ model, data: { headline: 'Białystok' } })
    const docs = await Promise.all([create(), create(), create()])
    expect(docs.map(doc => doc.slug).sort()).toEqual(['bialystok', 'bialystok-2', 'bialystok-3'])
    const { id } = docs[0]
    const patch = (expectedVersion, data) => api.update({ model, id, expectedVersion, data })
    await expect(patch(1, { slug: docs[1].slug })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(await patch(1, { headline: 'First' })).toMatchObject({ slug: 'first', heading: 'FIRST' })
    await patch(2, { slug: 'manual' })
    expect(await patch(3, { headline: 'Second' })).toMatchObject({ slug: 'manual', heading: 'SECOND' })
    const path = '/api/admin/models/stories/documents/' + id
    const headers = { 'Idempotency-Key': crypto.randomUUID() }
    const input = { expectedVersion: 4, mode: 'autosave', data: { headline: 'Third' } }
    for (let i = 0; i < 2; i++) {
      const result = await request(path, 'PATCH', input, 200, headers)
      expect(result.document).toMatchObject({ version: 5, slug: 'manual', heading: 'THIRD' })
    }
    await expect(patch(4, { headline: 'stale' })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    const published = await api.publish({ model, id, expectedVersion: 5 })
    expect((await patch(published.version, { headline: 'Draft' })).slug).toBe('manual')
    expect((await api.findById({ model, id, stage: 'published' })).heading).toBe('THIRD')
  }))

test('retained selections are checked when the source filter changes', () => {
  const regions = Model({ name: 'regions', localization: 'none', schema: { code: text() } })
  const offices = Model({ name: 'offices', localization: 'none', schema: {
    code: text(), region: relationship({ model: 'regions', filter: { sourceField: 'code', targetField: 'code' } }),
  } })
  return customScenario([regions, offices], async ({ services: { api } }) => {
    const region = await api.create({ model: 'regions', data: { code: 'eu' } })
    const office = await api.create({ model: 'offices', data: { code: 'eu', region: region.id } })
    await expect(api.update({ model: 'offices', id: office.id, expectedVersion: office.version, data: { code: 'us' } }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })
})

test('automatic slug follows a restored locale draft until publication', () => {
  const local = Model({ name: 'localStories', localization: 'document', lifecycle: { drafts: true, revisions: true },
    schema: { headline: text(), slug: slug({ computed: { resolve: ({ data }) => data.headline, override: true }, unique: true }) } })
  return customScenario([local], async ({ services: { api } }) => {
    const model = 'localStories'
    const first = await api.create({ model, locale: 'en', data: { headline: 'Original' } })
    const key = { model, id: first.id, locale: 'en' }
    const pl = await api.createLocale({ ...key, locale: 'pl', expectedVersion: first.version, data: { headline: 'Original' } })
    expect(pl.slug).toBe('original')
    const { id: revisionId } = (await api.findRevisions(key)).results.find(row => row.operation === 'create')
    const manual = await api.update({ ...key, expectedVersion: pl.version, data: { slug: 'edited' } })
    const restored = await api.restoreRevision({ ...key, expectedVersion: manual.version, revisionId })
    const next = await api.update({ ...key, expectedVersion: restored.version, data: { headline: 'Follow' } })
    expect(next.slug).toBe('follow')
    const published = await api.publish({ ...key, expectedVersion: next.version, includeShared: true })
    const draft = await api.update({ ...key, expectedVersion: published.version, data: { headline: 'Later' } })
    expect(draft.slug).toBe('follow')
  })
})
