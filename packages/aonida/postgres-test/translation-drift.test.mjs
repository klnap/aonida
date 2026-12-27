import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { Model, text } from '../src/models/declarations.js'

const model = 'dispatch'
const story = Model({
  name: model,
  localization: 'field',
  lifecycle: { drafts: true, revisions: true },
  schema: { title: text({ required: false, localized: true }), subtitle: text({ required: false, localized: true }), slug: text({ required: false }) },
})
const drift = (exercise) => customScenario([story], exercise, [], { sourceLocale: 'en' })
test(
  'source edits invalidate only reviewed fields that changed and reject stale acknowledgements',
  () =>
    drift(async ({ services: { api }, dashboard }) => {
      const client = await dashboard()
      const { id, version } = await api.create({
        model,
        locale: 'en',
        data: { title: 'News', subtitle: 'Today' },
      })
      const target = await api.createLocale({
        model,
        id,
        locale: 'pl',
        data: { title: 'Wiadomości', subtitle: 'Dzisiaj' },
        expectedVersion: version,
      })
      const reviews = async () =>
        (
          await client.getDocument(model, id, 'pl', undefined, 'draft', true)
        ).workspace.locales.find((item) => item.locale === 'pl').reviews
      const initial = await reviews()
      expect(initial).toMatchObject({
        title: { status: 'not-reviewed' },
        subtitle: { status: 'not-reviewed' },
      })
      const review = (field, baseline, expectedVersion) =>
        client.reviewTranslation(model, id, { locale: 'pl', field, baseline, expectedVersion })
      for (const field of ['title', 'subtitle'])
        await review(field, initial[field].baseline, target.version)
      expect(await reviews()).toMatchObject({
        title: { status: 'up-to-date' },
        subtitle: { status: 'up-to-date' },
      })
      const changed = await api.update({
        model,
        id,
        locale: 'en',
        expectedVersion: target.version,
        data: { title: 'Breaking news' },
      })
      const pending = await reviews()
      expect(pending).toMatchObject({
        title: { status: 'review-needed' },
        subtitle: { status: 'up-to-date' },
      })
      expect(pending.title.baseline).not.toBe(initial.title.baseline)
      for (const [baseline, version] of [
        [initial.title.baseline, changed.version],
        [pending.title.baseline, target.version],
      ]) {
        await expect(review('title', baseline, version)).rejects.toMatchObject({
          code: 'CONCURRENCY_CONFLICT',
        })
      }
      expect(await reviews()).toEqual(pending)
      await review('title', pending.title.baseline, changed.version)
      expect((await reviews()).title.status).toBe('up-to-date')
      expect(await api.findById({ model, id, locale: 'pl', stage: 'draft' })).toMatchObject({
        version: changed.version,
        title: 'Wiadomości',
      })
    }),
  30000,
)

test(
  'reviewing a missing or empty target fails without inheriting an earlier translation review',
  () =>
    drift(async ({ services: { api }, dashboard }) => {
      const client = await dashboard()
      const { id, version } = await api.create({
        model,
        locale: 'en',
        data: { title: 'Original', subtitle: 'Detail' },
      })
      const read = async () =>
        (
          await client.getDocument(model, id, 'pl', undefined, 'draft', true)
        ).workspace.locales.find((item) => item.locale === 'pl')
      const pl = await api.createLocale({
        model,
        id,
        locale: 'pl',
        data: { title: 'Tytuł' },
        expectedVersion: version,
      })
      const { reviews } = await read()
      expect(reviews.subtitle).toBeUndefined()
      const input = {
        field: 'title',
        locale: 'pl',
        baseline: reviews.title.baseline,
        expectedVersion: pl.version,
      }
      for (const change of [{ locale: 'en' }, { field: 'slug' }, { baseline: 'invalid' }]) {
        await expect(
          client.reviewTranslation(model, id, { ...input, ...change }),
        ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      }
      expect((await read()).reviews).toEqual(reviews)
      await client.reviewTranslation(model, id, input)
      expect((await read()).reviews.title.status).toBe('up-to-date')
      await api.deleteLocale({ model, id, locale: 'pl', expectedVersion: pl.version })
      const missing = await read()
      expect(missing.status).toBe('missing')
      expect(missing.reviews).toBeUndefined()
      const { version: current } = await api.findById({ model, id, locale: 'en', stage: 'draft' })
      await expect(
        client.reviewTranslation(model, id, { ...input, expectedVersion: current }),
      ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      const next = await api.createLocale({
        model,
        id,
        locale: 'pl',
        data: { subtitle: 'Szczegóły' },
        expectedVersion: current,
      })
      await expect(
        client.reviewTranslation(model, id, { ...input, expectedVersion: next.version }),
      ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await api.update({
        model,
        id,
        locale: 'pl',
        data: { title: 'Nowy tytuł' },
        expectedVersion: next.version,
      })
      expect((await read()).reviews.title.status).toBe('not-reviewed')
    }),
  30000,
)

test('all-language sheets have a write version even without publication or an active translation', () =>
  customScenario([Model({ name: model, localization: 'field', schema: { title: text({ required: false, localized: true }) } })],
    async ({ services: { api }, dashboard }) => {
      const client = await dashboard()
      const { id, version } = await api.create({ model, locale: 'en', data: { title: 'News' } })
      const read = () => client.getDocument(model, id, 'pl', undefined, 'draft', true)
      const initial = await read()
      expect(initial.document).toBeNull()
      expect(initial.workspace.version).toBe(version)
      const input = { model, id, locale: 'pl', expectedVersion: initial.workspace.version, data: { title: 'Wiadomości' } }
      const updated = await api.createLocale(input)
      expect((await read()).workspace.version).toBe(updated.version)
      expect(updated.version).toBeGreaterThan(version)
    }), 30000)

test('batch review checks every baseline atomically and collection counts follow source edits', () =>
  drift(async ({ services: { api }, dashboard }) => {
    const client = await dashboard()
    const { id, version } = await api.create({
      model, locale: 'en', data: { title: 'Kit', subtitle: 'New', slug: 'kit' },
    })
    const other = await api.create({ model, locale: 'en', data: { title: 'Lens' } })
    const target = await api.createLocale({
      model, id, locale: 'pl', data: { title: 'Zestaw', subtitle: 'Nowy' }, expectedVersion: version,
    })
    const read = async () => (await api.getLocalization({ model, id })).locales.find(item => item.locale === 'pl')
    const counts = () => api.getTranslationCounts({ model, ids: [id, other.id], reviewLocale: 'pl' })
    const { reviews, coverage } = await read()
    expect(coverage).toEqual({ applicable: 2, translated: 2, reviewed: 0, outdated: 0, unreviewed: 2 })
    expect((await counts())[1].coverage).toMatchObject({ applicable: 1, translated: 0, reviewed: 0 })
    const batch = additional => client.reviewTranslation(model, id, {
      field: 'title', locale: 'pl', expectedVersion: target.version, baseline: reviews.title.baseline, additional,
    })
    await expect(batch([{ field: 'subtitle', baseline: reviews.title.baseline }])).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    await expect(batch([{ field: 'title', baseline: reviews.title.baseline }])).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect((await read()).coverage).toEqual(coverage)
    await batch([{ field: 'subtitle', baseline: reviews.subtitle.baseline }])
    expect((await read()).coverage.reviewed).toBe(2)
    const update = await api.update({ model, id, locale: 'en', expectedVersion: target.version, data: { subtitle: 'Updated' } })
    const summary = (await read()).coverage
    expect(summary).toEqual({ applicable: 2, translated: 2, reviewed: 1, outdated: 1, unreviewed: 0 })
    expect((await counts())[0].coverage).toEqual(summary)
    await api.update({ model, id, locale: 'en', expectedVersion: update.version, data: { subtitle: 'New' } })
    expect((await counts())[0].coverage.reviewed).toBe(2)
  }), 30000)
