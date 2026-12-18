import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../application/app-services.js'
import { fakeStorage } from '../testing/fakes.js'
import { normalizeDashboardText, resolveDashboardI18n, resolveDashboardText } from './i18n.js'

const text = (name) => ({ name, type: 'text' })
const model = { id: 'item', localization: 'none', fields: [text('title')] }
const compile = (patch, modules = []) =>
  compileAppSchema({ models: [{ ...model, ...patch }], modules })
const invalid = (run, code) => expect(run).toThrow(expect.objectContaining({ code }))

test('model access, exposure and module registration reject unsupported declarations before execution', () => {
  for (const patch of [
    { idPrefix: 'bad prefix' },
    { access: { modify: true } },
    { access: { read: 'yes' } },
    { content: { public: true, update: true } },
    { labels: { singular: '', plural: 'Items' } },
  ])
    invalid(() => compile(patch), 'INVALID_MODEL')
  for (const patch of [
    { setup: true },
    { subscriptions: [null] },
    { operations: {} },
    { operations: [{ name: 'items.save' }] },
  ])
    invalid(() => compile({}, [{ name: 'catalog', ...patch }]), 'INVALID_CONFIG')
  for (const content of [
    { public: true, media: ['name'] },
    { public: true, sort: 1 },
    { public: true, export: true },
  ])
    invalid(() => compile({ fields: [{ ...text('title'), content }] }), 'INVALID_FIELD')
})

test('filters require compatible source and target scalars and hierarchy assignments require a tree', () => {
  const parent = { name: 'parent', type: 'relationship', relationTo: 'item' }
  const link = (sourceField, targetField) => ({ ...parent, filter: { sourceField, targetField } })
  const build = (field) =>
    compile({ fields: [text('title'), { name: 'rank', type: 'number' }, field] })
  expect(build(link('title', 'title')).models[0].fields[2].filter).toEqual({
    sourceField: 'title',
    targetField: 'title',
  })
  for (const field of [
    link('missing', 'title'),
    link('title', 'missing'),
    link('rank', 'title'),
    link('parent', 'title'),
    { ...parent, assignment: 'non-overlapping' },
  ])
    invalid(() => build(field), 'INVALID_FIELD')
})

test('manual ranking and publication completeness require the right publishing scope', () => {
  for (const publicationCompleteness of ['started-locales', 'all-locales']) {
    const schema = compile({ lifecycle: { drafts: true, revisions: true }, localization: 'document', publicationCompleteness })
    expect(schema.models[0].publicationCompleteness).toBe(publicationCompleteness)
  }
  const rank = { type: 'number', name: 'rank' }
  const ordered = { lifecycle: { drafts: true, revisions: true }, fields: [rank], manualOrderField: 'rank' }
  expect(compile(ordered).models[0].manualOrderField).toBe('rank')
  for (const patch of [
    { lifecycle: { drafts: false, revisions: false } },
    { singleton: true },
    { fields: [{ ...rank, unique: true }] },
    { localization: 'document' },
  ])
    invalid(() => compile({ ...ordered, ...patch }), 'INVALID_FIELD')
  for (const patch of [
    { lifecycle: { drafts: true, revisions: true } },
    { localization: 'document' },
    { lifecycle: { drafts: true, revisions: true }, localization: 'document', publicationCompleteness: 'some' },
  ])
    expect(() => compile({ publicationCompleteness: 'all-locales', ...patch })).toThrow(
      expect.objectContaining({
        code: 'INVALID_LOCALIZATION',
        message: expect.stringContaining('item'),
      }),
    )
})

test('section consistency follows editor order and compares translations independently of key order', () => {
  const field = (name, order, label) => ({
    ...text(name),
    admin: { order, section: { id: 'details', label } },
  })
  const first = field('title', 0, { en: 'Details', pl: 'Opis' })
  const last = field('summary', 2, { pl: 'Opis', en: 'Details' })
  const middle = text('notes')
  invalid(() => compile({ fields: [first, middle, last] }), 'INVALID_FIELD')
  invalid(() => compile({ fields: [first, field('summary', 1, { en: 'Other' })] }), 'INVALID_FIELD')
  const fields = [first, { ...middle, admin: { order: 3 } }, last]
  expect(compile({ fields }).models[0].fields.map((f) => f.name)).toEqual([
    'title',
    'notes',
    'summary',
  ])
})

test('storage capabilities are validated before an adapter can be selected', () => {
  const { adapter } = fakeStorage()
  const check = (media) => compileAppSchema({ models: [], providers: { storage: { media } } })
  for (const patch of [
    { id: 'Bad ID' },
    { close: true },
    { capabilities: null },
    { directUploadContext: { tenant: 10 } },
    ...[
      { publiclyReadable: 1 },
      { directUploadProtocols: ['x', 'x'] },
      { directUploadProtocols: ['Bad protocol'] },
    ].map((extra) => ({ capabilities: { ...adapter.capabilities, ...extra } })),
  ])
    invalid(() => check({ ...adapter, ...patch }), 'INVALID_CONFIG')
  invalid(() => check([adapter]), 'INVALID_CONFIG')
})

test('Dashboard catalogs canonicalize language tags, preserve module namespaces and reject ambiguous resources', () => {
  const result = resolveDashboardI18n(
    {
      defaultLanguage: 'zh-Hant-TW',
      languages: { 'zh-hant': { label: 'Traditional' } },
      translations: { PL: { save: 'Zapisz' } },
    },
    [{ name: 'catalog', dashboardTranslations: { pl: { save: 'Dodaj' } } }],
  )
  expect(result.defaultLanguage).toBe('zh-Hant')
  expect(result.translations.pl.save).toBe('Zapisz')
  expect(result.moduleTranslations.pl.modules.catalog.save).toBe('Dodaj')
  const label = normalizeDashboardText({ 'zh-hant': '標題', en: 'Title' }, 'label')
  expect(resolveDashboardText(label, 'zh-Hant-TW')).toBe('標題')
  expect(resolveDashboardText(label, 'bad_tag')).toBe('Title')
  for (const config of [
    { defaultLanguage: 'pl' },
    { languages: { PL: {}, pl: {} } },
    { languages: { en: { label: ' ' } } },
    { translations: { bad_tag: {} } },
    ...[[], { constructor: 'x' }, { nested: { name: '$t(key)' } }, { title: '' }].map((pl) => ({
      translations: { pl },
    })),
  ])
    expect(() => resolveDashboardI18n(config)).toThrow()
})
