import { expect, test } from 'vite-plus/test'
import { Model, text } from '../src/models/declarations.js'
import { scenario } from './testing/management.mjs'

const model = 'bulletins'
const models = [
  Model.collection({
    name: model,
    content: { public: true },
    localization: 'field',
    lifecycle: { drafts: true, revisions: true },
    fields: {
      code: text({ required: true, content: { public: true } }),
      title: text({ localized: true, required: true }),
    },
  }),
]
const run = (exercise) => scenario(exercise, [], undefined, undefined, undefined, { models })
async function drafts(api, pl) {
  const first = await api.create({
    model,
    locale: 'en',
    data: { code: 'first', title: 'News' },
    mode: 'draft',
  })
  const second = await api.createLocale({
    model,
    id: first.id,
    locale: 'pl',
    data: pl,
    expectedVersion: first.version,
  })
  const id = first.id
  const read = (locale, stage = 'published') => api.findById({ model, id, locale, stage })
  return {
    id,
    version: second.version,
    read,
    path: 'models/' + model + '/documents/' + id + '/publish-all',
  }
}

test(
  'publishing all locales rolls back earlier writes if the final translation is incomplete',
  () =>
    run(async ({ services: { api }, request }) => {
      const { id, version, read, path } = await drafts(api, {})
      await request(path, 'POST', { expectedVersion: version, confirmShared: true }, 400)
      for (const locale of ['en', 'pl']) {
        expect(await read(locale)).toBeNull()
        expect(await read(locale, 'draft')).toMatchObject({ version })
      }
      const fixed = await api.update({
        model,
        id,
        locale: 'pl',
        scope: 'localized',
        data: { title: 'Wieści' },
        expectedVersion: version,
      })
      await request(path, 'POST', { expectedVersion: version, confirmShared: true }, 409)
      expect(await read('en')).toBeNull()
      const { result } = await request(path, 'POST', {
        expectedVersion: fixed.version,
        confirmShared: true,
      })
      expect(result.publishedLocales.sort()).toEqual(['en', 'pl'])
      expect(await read('en')).toMatchObject({ title: 'News' })
      expect(await read('pl')).toMatchObject({ title: 'Wieści' })
      expect((await request(path, 'POST', { expectedVersion: result.version })).result).toEqual({
        version: result.version,
        sharedChanged: false,
        publishedLocales: [],
      })
    }),
  30000,
)

test(
  'a shared-only publication requires explicit confirmation and preserves both translations',
  () =>
    run(async ({ services: { api }, request }) => {
      const { id, version, read, path } = await drafts(api, { title: 'Wieści' })
      const initial = await api.publishAll({
        model,
        id,
        expectedVersion: version,
        confirmShared: true,
      })
      const saved = await api.update({
        model,
        id,
        scope: 'shared',
        expectedVersion: initial.version,
        data: { code: 'next' },
      })
      const expectedVersion = saved.version
      await request(path, 'POST', { expectedVersion }, 400)
      for (const locale of ['en', 'pl']) expect(await read(locale)).toMatchObject({ code: 'first' })
      const { result } = await request(path, 'POST', { expectedVersion, confirmShared: true })
      expect(result.sharedChanged).toBe(true)
      expect(result.publishedLocales.sort()).toEqual(['en', 'pl'])
      expect(await read('en')).toMatchObject({ code: 'next', title: 'News' })
      expect(await read('pl')).toMatchObject({ code: 'next', title: 'Wieści' })
      const history = await api.findRevisions({ model, id })
      for (const [locale, title] of [['en', 'News'], ['pl', 'Wieści']]) {
        for (const version of [saved.version, result.version]) {
          const rows = history.results.filter(item => item.locale === locale && item.version === version)
          expect(rows).toHaveLength(1)
          expect(await api.findRevision({ model, id, revisionId: rows[0].id }))
            .toMatchObject({ snapshot: { code: 'next', title } })
        }
      }
    }),
  30000,
)

test(
  'an unchanged publish-all preview is usable with default options and cannot be replayed after edits',
  () =>
    run(async ({ services: { api }, request }) => {
      const { id, version, read, path } = await drafts(api, { title: 'Wieści' })
      const preview = async () =>
        (await request(path.replace('/publish-all', '/impact?operation=publish-all'))).impact
      const initial = await preview()
      expect(initial.locales.sort()).toEqual(['en', 'pl'])
      const saved = await api.update({
        model,
        id,
        locale: 'en',
        scope: 'localized',
        expectedVersion: version,
        data: { title: 'Latest' },
      })
      const expectedVersion = saved.version
      const stale = await request(
        path,
        'POST',
        { expectedVersion, impactToken: initial.token },
        409,
      )
      expect(stale.error.code).toBe('IMPACT_CHANGED')
      expect(await read('en')).toBeNull()
      expect(await read('pl')).toBeNull()
      const fresh = await preview()
      expect(fresh.token).not.toEqual(initial.token)
      const { result } = await request(path, 'POST', { expectedVersion, impactToken: fresh.token })
      expect(result.publishedLocales.sort()).toEqual(['en', 'pl'])
      expect(await read('en')).toMatchObject({ title: 'Latest' })
      expect(await read('pl')).toMatchObject({ title: 'Wieści' })
    }),
  30000,
)

test(
  'default single-locale impact leaves changed shared content in draft and binds the reviewed locale',
  () =>
    run(async ({ services: { api, project }, request }) => {
      const { id, version, read, path } = await drafts(api, { title: 'Wieści' })
      const initial = await api.publishAll({
        model,
        id,
        expectedVersion: version,
        confirmShared: true,
      })
      const shared = await api.update({
        model,
        id,
        scope: 'shared',
        expectedVersion: initial.version,
        data: { code: 'next' },
      })
      const updated = await api.update({
        model,
        id,
        locale: 'en',
        scope: 'localized',
        expectedVersion: shared.version,
        data: { title: 'Latest' },
      })
      const base = path.replace('publish-all', '')
      const { impact } = await request(base + 'impact?operation=publish&locale=en')
      const { defaultLocale } = await project.get()
      const implicit = await request(base + 'impact?operation=publish')
      const explicit = await request(base + 'impact?operation=publish&locale=' + defaultLocale)
      expect(implicit.impact).toEqual(explicit.impact)
      expect.soft(impact.sharedImpact).toBe(false)
      expect.soft(impact.locales).toEqual(['en'])
      const input = { impactToken: impact.token, expectedVersion: updated.version }
      await request(base + 'publish', 'POST', { ...input, locale: 'pl' }, 409)
      await request(base + 'publish', 'POST', { ...input, locale: 'en', includeShared: true }, 409)
      expect(await read('en')).toMatchObject({ title: 'News', code: 'first' })
      await request(base + 'publish', 'POST', { ...input, locale: 'en' })
      expect(await read('en')).toMatchObject({ title: 'Latest', code: 'first' })
      expect(await read('pl')).toMatchObject({ title: 'Wieści', code: 'first' })
      expect(await read('en', 'draft')).toMatchObject({ code: 'next' })
    }),
  30000,
)

test('publishing a conflicting shared draft uses its original base and rolls back', () =>
  run(async ({ services: { api, content } }) => {
    const { id, version, read } = await drafts(api, { title: 'Wieści' })
    const key = { model, id }
    const initial = await api.publishAll({ ...key, expectedVersion: version, confirmShared: true })
    const en = await api.update({ ...key, locale: 'en', expectedVersion: initial.version,
      data: { code: 'english', title: 'Latest' } })
    const pl = await api.update({ ...key, locale: 'pl', expectedVersion: en.version,
      data: { code: 'polish' } })
    const published = await api.publish({ ...key, locale: 'pl', expectedVersion: pl.version, includeShared: true })
    const query = { operation: 'find', model, locale: 'en', select: { code: true } }
    const draftGrant = { expiresAt: Date.now() + 60000,
      resources: [{ model, ids: [id], locales: ['en'], fields: ['code'] }] }
    expect(await content.query(query)).toMatchObject({ results: [{ code: 'polish' }] })
    await expect(content.query({ ...query, draft: true })).rejects.toMatchObject({ code: 'DRAFT_UNAUTHORIZED' })
    expect(await content.query({ ...query, draft: true }, { draftGrant }))
      .toMatchObject({ results: [{ code: 'english' }] })
    const pending = { model, locale: 'en', stage: 'draft', where: { code: { eq: 'english' } } }
    expect(await api.find({ ...pending, pagination: { total: true } })).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ id, code: 'english' }] })
    expect(await api.count({ ...pending, locale: 'pl' })).toBe(0)
    expect(await api.count({ ...pending, stage: 'published' })).toBe(0)
    const saved = await api.update({ ...key, locale: 'en', expectedVersion: published.version,
      mode: 'autosave', data: { title: 'New headline' } })
    expect(saved).toMatchObject({ code: 'english', title: 'New headline' })
    expect(await read('en', 'draft')).toMatchObject({ code: 'english', title: 'New headline' })
    expect(await read('pl', 'draft')).toMatchObject({ code: 'polish', title: 'Wieści' })
    for (const [locale, hasSharedChanges] of [['en', true], ['pl', false]]) {
      const expected = { version: saved.version, hasSharedChanges }
      expect(await read(locale, 'draft')).toMatchObject(expected)
      expect((await api.getLifecycleMetadata({ model, ids: [id], locale }))[0]).toMatchObject(expected)
      expect((await api.find({ model, locale, stage: 'draft' })).results.find(item => item.id === id)).toMatchObject(expected)
    }
    const autosave = (await api.findRevisions({ ...key, locale: 'en' })).results.find(r => r.version === saved.version)
    const discarded = await api.discardDraft({ ...key, locale: 'en', expectedVersion: saved.version })
    expect(discarded).toMatchObject({ code: 'english', title: 'News' })
    const restored = await api.restoreRevision({ ...key, locale: 'en', expectedVersion: discarded.version, revisionId: autosave.id })
    expect(restored).toMatchObject({ code: 'english', title: 'New headline' })
    const history = await api.findRevisions(key)
    await expect(api.publish({ ...key, locale: 'en', expectedVersion: restored.version, includeShared: true }))
      .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    expect(await api.findRevisions(key)).toEqual(history)
    expect(await read('en')).toMatchObject({ code: 'polish', title: 'News' })
    expect(await read('pl')).toMatchObject({ code: 'polish', title: 'Wieści' })
    await api.publish({ ...key, locale: 'en', expectedVersion: restored.version })
    expect(await read('en')).toMatchObject({ code: 'polish', title: 'New headline' })
  }), 30000)
