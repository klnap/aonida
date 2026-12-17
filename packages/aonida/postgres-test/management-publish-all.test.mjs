import { expect, test } from 'vite-plus/test'
import { defineModel, text } from '../src/models/declarations.js'
import { scenario } from './testing/management.mjs'

const model = 'bulletins'
const models = [
  defineModel({
    name: model,
    localization: 'field',
    publishing: true,
    fields: {
      code: text({ required: true }),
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
    }),
  30000,
)
