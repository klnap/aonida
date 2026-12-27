import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { Model, text, reference, array } from '../src/models/declarations.js'

const content = { public: true }
const model = 'editions'
const editions = Model({
  name: model, localization: 'document', content,
  schema: {
    title: text({ required: false, content }), note: text({ required: false, content }),
    related: reference(model, { required: false, content, many: true }),
    items: array({ required: false, content, fields: { value: text({ required: false, content }) } }),
  },
})

test('localized links and arrays come from one row and a disabled intermediate cuts the chain', () =>
  customScenario([editions], async ({ services: { project, api, content } }) => {
    const locale = 'zh-Hant-TW'
    await project.registerLocale({ code: 'zh-Hant', fallback: 'en' })
    await project.registerLocale({ code: locale, fallback: 'zh-Hant' })
    const target = await api.create({ model, locale: 'en', data: { title: 'Book' } })
    const { id, version } = await api.create({ model, locale: 'en', data: {
      title: 'Library', note: 'Do not inherit', related: [target.id], items: [{ value: 'One' }],
    } })
    const read = () => content.query({ model, operation: 'findById', id, locale,
      select: { title: true, note: true, items: { value: true }, related: { title: true } } })
    expect(await read()).toMatchObject({ title: 'Library', related: [{ title: 'Book' }], items: [{ value: 'One' }] })
    const policy = { mode: 'selected', locales: ['en', locale] }
    await project.setModelLocalePolicy(model, policy, { mode: 'all' })
    expect(await read()).toBeNull()
    await project.resetModelLocalePolicy(model, policy)
    expect(await read()).toMatchObject({ title: 'Library' })
    await api.createLocale({ model, id, locale, expectedVersion: version, data: { title: null, related: [], items: [] } })
    expect(await read()).toEqual({ title: null, note: null, related: [], items: [] })
    expect(await api.findById({ model, id, locale: 'en' })).toMatchObject({ title: 'Library', note: 'Do not inherit' })
  }), 30000)
