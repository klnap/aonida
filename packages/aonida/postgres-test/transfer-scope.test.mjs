import { expect, test } from 'vite-plus/test'
import { Model, text } from '../src/models/declarations.js'
import { importExportModule } from '../../modules/content-transfer/module.js'
import { scenario } from './testing/management.mjs'

const file = (documents) =>
  new File([JSON.stringify({ format: 'aonida-content', version: 1, documents })], 'records.json', {
    type: 'application/json',
  })
const config = { mode: 'create' }

test('a model-scoped import applies only the rows accepted for that collection', () => {
  const models = ['notices', 'bulletins'].map((name) =>
    Model({ name, localization: 'none', schema: { title: text({ required: false }) } }),
  )
  return scenario(
    async ({ services, dashboard }) => {
      const client = await dashboard()
      const input = file([
        { model: 'bulletins', data: { title: 'Out of scope' } },
        { model: 'notices', data: { title: 'In scope' } },
      ])
      expect(await client.validateContentTransfer('notices', input, config)).toMatchObject({
        valid: 1,
        invalid: 1,
      })
      const result = await client.importContentTransfer('notices', input, config)
      expect.soft(result).toMatchObject({ created: 1, failed: 1 })
      expect((await services.api.find({ pagination: { total: true }, model: 'notices' })).results).toMatchObject([
        { title: 'In scope' },
      ])
      expect((await services.api.find({ pagination: { total: true }, model: 'bulletins' })).results).toEqual([])
    },
    [importExportModule],
    undefined,
    undefined,
    undefined,
    { models },
  )
}, 30000)

test(
  'preview counts only the locale selected for execution',
  () =>
    scenario(
      async ({ services, dashboard }) => {
        const client = await dashboard()
        const input = file([
          {
            model: 'categories',
            shared: { identifier: 'missing' },
            locales: { pl: { name: 'Missing' } },
          },
          {
            model: 'categories',
            shared: { identifier: 'selected' },
            locales: { pl: { name: 'Inne' }, en: { name: 'Selected' } },
          },
        ])
        const preview = await client.validateContentTransfer('categories', input, config, 'en')
        const result = await client.importContentTransfer('categories', input, config, 'en')
        expect(result).toMatchObject({ created: 1, failed: 1 })
        expect((await services.api.find({ pagination: { total: true }, model: 'categories', locale: 'en' })).results).toMatchObject(
          [{ name: 'Selected' }],
        )
        expect((await services.api.find({ pagination: { total: true }, model: 'categories', locale: 'pl' })).results).toEqual([])
        expect(preview).toMatchObject({ valid: 1, invalid: 1, creates: 1 })
      },
      [importExportModule],
    ),
  30000,
)

test('nonlocalized updates persist the previewed row and reject invalid neighbors', () => {
  const models = [
    Model({ name: 'notices', localization: 'none', schema: { title: text({ required: false }), note: text({ required: false }) } }),
  ]
  return scenario(
    async ({ services: { api }, dashboard }) => {
      const client = await dashboard()
      const model = 'notices'
      const first = await api.create({ model, data: { title: 'Before', note: 'Retain' } })
      const second = await api.create({ model, data: { title: 'Untouched' } })
      const input = file([
        { model, id: first.id, data: { title: 'After' } },
        { model, id: second.id, data: { title: { invalid: true } } },
      ])
      const options = { mode: 'update' }
      expect(await client.validateContentTransfer(model, input, options)).toMatchObject({
        valid: 1,
        invalid: 1,
        updates: 1,
      })
      const result = await client.importContentTransfer(model, input, options)
      expect.soft(result).toMatchObject({ updated: 1, failed: 1, created: 0 })
      expect
        .soft(await api.findById({ model, id: first.id }))
        .toMatchObject({ title: 'After', note: 'Retain' })
      expect(await api.findById({ model, id: second.id })).toEqual(second)
      expect((await api.find({ pagination: { total: true }, model })).pagination.total.items).toBe(2)
    },
    [importExportModule],
    undefined,
    undefined,
    undefined,
    { models },
  )
}, 30000)

test(
  'misplaced JSON values cannot move shared data into a locale or overwrite translations',
  () =>
    scenario(
      async ({ services: { api }, dashboard }) => {
        const client = await dashboard()
        const model = 'categories'
        const input = file([
          {
            model,
            shared: { name: 'Wrong scope', identifier: 'bad' },
            locales: { en: { name: 'Conflicting' } },
          },
          {
            model,
            shared: { identifier: 'first' },
            locales: { en: { name: 'Other', identifier: 'second' } },
          },
          { model, shared: { identifier: 'valid' }, locales: { en: { name: 'Correct' } } },
        ])
        const preview = await client.validateContentTransfer(model, input, config, 'en')
        expect.soft(preview).toMatchObject({ valid: 1, invalid: 2, creates: 1 })
        expect
          .soft(await client.importContentTransfer(model, input, config, 'en'))
          .toMatchObject({ created: 1, failed: 2 })
        expect((await api.find({ pagination: { total: true }, model, locale: 'en' })).results).toMatchObject([
          { identifier: 'valid', name: 'Correct' },
        ])
      },
      [importExportModule],
    ),
  30000,
)

test('document-localized imports never discard misplaced data and update only selected variants', () => {
  const model = 'notices'
  const models = [Model({ name: model, localization: 'document', schema: { title: text({ required: false }) } })]
  return scenario(
    async ({ services: { api }, dashboard }) => {
      const client = await dashboard()
      const locales = { en: { title: 'Original' }, pl: { title: 'Pierwszy' } }
      const input = file([
        { model, data: { title: 'Lost' }, locales: { en: { title: 'Misplaced' } } },
        { model, locales },
      ])
      expect
        .soft(await client.validateContentTransfer(model, input, config))
        .toMatchObject({ creates: 1, invalid: 1 })
      expect
        .soft(await client.importContentTransfer(model, input, config))
        .toMatchObject({ created: 1, failed: 1 })
      const english = await api.find({ pagination: { total: true }, model, locale: 'en' })
      expect.soft(english.results).toMatchObject([{ title: 'Original' }])
      const { id } = english.results.find((doc) => doc.title === 'Original')
      const update = file([
        { model, id, locales: { en: { title: 'Updated' }, pl: { title: 'Changed' } } },
      ])
      const options = { mode: 'update' }
      expect(await client.validateContentTransfer(model, update, options, 'en')).toMatchObject({
        updates: 1,
        invalid: 0,
      })
      expect(await client.importContentTransfer(model, update, options, 'en')).toMatchObject({
        updated: 1,
        failed: 0,
      })
      expect(await api.findById({ model, id, locale: 'en' })).toMatchObject({ title: 'Updated' })
      expect(await api.findById({ model, id, locale: 'pl' })).toMatchObject({ title: 'Pierwszy' })
    },
    [importExportModule],
    undefined,
    undefined,
    undefined,
    { models },
  )
}, 30000)
