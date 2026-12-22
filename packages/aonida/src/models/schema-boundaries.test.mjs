import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../application/app-services.js'
import { fakeStorage } from '../testing/fakes.js'
import { FieldRegistry } from './registry.js'

const text = (name) => ({ name, type: 'text' })
const story = { id: 'story', allowExtensions: ['news'], localization: 'none', fields: [text('title')] }
const quote = { id: 'quote', summary: ['caption'], fields: [text('caption')] }
const sections = { name: 'sections', type: 'blocks', blocks: ['quote'] }
const extend = (...fields) => ({ model: 'story', fields })
const compile = (module, model = story) =>
  compileAppSchema({ models: [model], modules: [{ name: 'news', ...module }] })
const fails = (run, code = 'INVALID_FIELD') =>
  expect(run).toThrow(expect.objectContaining({ code }))

test('registered blocks and contributed search paths are compiled into isolated model snapshots', () => {
  const module = {
    blocks: [structuredClone(quote)],
    extensions: [extend(sections, text('subtitle'))],
    searchableFields: [{ model: 'story', fields: ['sections.quote.caption', 'subtitle'] }],
  }
  const [compiled] = compile(module).models
  module.blocks[0].fields[0].name = 'changed'
  expect(compiled.fields.map((f) => f.name)).toEqual(['title', 'sections', 'subtitle'])
  expect(compiled.fields[1].blocks).toMatchObject([
    { id: 'quote', summary: ['caption'], fields: [{ path: 'sections{quote}.caption' }] },
  ])
  expect(compiled.search.fields.map((f) => f.path)).toEqual(
    expect.arrayContaining(['sections.quote.caption', 'subtitle']),
  )
  expect(compile({}).models[0].fields.map((f) => f.name)).toEqual(['title'])
})

test('conflicting extensions, circular block graphs and ambiguous summaries stop compilation', () => {
  fails(
    () => compile({ extensions: [{ model: 'other', fields: [text('subtitle')] }] }),
    'UNKNOWN_EXTENSION_TARGET',
  )
  for (const extensions of [
    [extend(text('title'))],
    [extend(text('extra')), extend(text('extra'))],
  ])
    fails(() => compile({ extensions }), 'FIELD_EXTENSION_CONFLICT')
  fails(() => compile({ blocks: [quote, quote] }))
  fails(() => compile({ extensions: [extend(sections)] }))
  fails(() =>
    compile({ blocks: [quote], extensions: [extend({ ...sections, blocks: ['quote', 'quote'] })] }),
  )
  for (const patch of [
    { id: 'Bad ID' },
    { summary: ['unknown'] },
    { summary: ['caption', 'caption'] },
    { fields: [sections] },
    { fields: [{ name: 'caption', type: 'richText' }] },
  ])
    fails(() => compile({ blocks: [{ ...quote, ...patch }], extensions: [extend(sections)] }))
  fails(
    () => compile({ blocks: [{ ...quote, fields: [text('caption'), text('caption')] }] }),
    'DUPLICATE_FIELD',
  )
})

test('search contributions cannot re-enable hidden fields or silently replace quality rules', () => {
  const rule = { id: 'news.title', evaluate: () => [] }
  fails(() => compile({ qualityRules: [rule, rule] }), 'INVALID_CONFIG')
  for (const fields of [[], ['title', 'title']])
    fails(() => compile({ searchableFields: [{ model: 'story', fields }] }), 'INVALID_CONFIG')
  for (const field of [text('apiKey'), { ...text('notes'), trackChanges: false }]) {
    fails(
      () =>
        compile({
          extensions: [extend(field)],
          searchableFields: [{ model: 'story', fields: [field.name] }],
        }),
      'INVALID_MODEL',
    )
  }
})

test('fixed tables preserve column constraints and reject ambiguous or unsupported storage shapes', () => {
  const label = { ...text('label'), label: 'Label', required: true, maxLength: 32 }
  const price = { name: 'price', label: 'Price', type: 'number', min: 0 }
  const table = {
    name: 'prices',
    type: 'table',
    columns: [label, price],
    allowedColumnTypes: ['text', 'number'],
    maxRows: 2000,
  }
  const build = (patch) =>
    compile({}, { ...story, fields: [{ ...table, ...patch }] }).models[0].fields[0]
  expect(build({})).toMatchObject({
    maxRows: 2000,
    columns: [
      { name: 'label', maxLength: 32, required: true },
      { name: 'price', min: 0 },
    ],
  })
  for (const patch of [
    { maxRows: 2001 },
    { maxColumns: 1 },
    { columns: [] },
    { columns: [label, label] },
    { columns: [text('name')] },
    { columns: [{ ...price, localized: true }] },
    { allowedColumnTypes: ['number'] },
    { allowedColumnTypes: ['text', 'text'] },
  ])
    fails(() => build(patch))
})

test('custom validators use the declaring module namespace and only safe scalars opt into search and rendering', () => {
  const fields = new FieldRegistry()
  const field = { type: 'ticker', dataType: 'string', searchText: true }
  fails(() => fields.register(field, 'news', 'news'))
  let key = 'modules.news.invalid'
  fields.register(
    {
      ...field,
      referenceFree: true,
      validateValue: (value) => (value === 'ok' ? undefined : { key }),
    },
    'news',
    'news',
  )
  fields.register({ type: 'opaque', dataType: 'json' }, 'news', 'news')
  expect(fields.dashboardRendererOwner('ticker')).toBe('news')
  expect(fields.dashboardRendererOwner('opaque')).toBeUndefined()
  expect(fields.hasOpaqueReferences('opaque')).toBe(true)
  expect(fields.validateValue('ticker', 'ok', {})).toBeUndefined()
  expect(fields.validateValue('ticker', 'no', {})).toEqual({ key })
  key = 'modules.other.invalid'
  fails(() => fields.validateValue('ticker', 'no', {}), 'INVALID_CONFIG')
})

test('storage aliases share one provider, but competing adapter identities and raw namespace reuse fail before startup', () => {
  const { adapter } = fakeStorage()
  const build = (storage) => compileAppSchema({ models: [], providers: { storage } })
  expect(build({ media: adapter, archive: adapter }).models).toEqual([])
  for (const storage of [
    { media: adapter, archive: fakeStorage().adapter },
    { media: adapter, archive: adapter.raw },
    { media: { ...adapter, raw: adapter }, archive: adapter },
    { media: { ...adapter, get: undefined } },
    { media: { ...adapter, capabilities: {} } },
    { Media: adapter },
  ])
    fails(() => build(storage), 'INVALID_CONFIG')
})

test('startup preserves the database error while closing each configured provider once and redacting cleanup details', async () => {
  const events = [],
    closed = []
  const storage = {
    ...fakeStorage().adapter,
    close() {
      closed.push(this.id)
      throw Error('private provider detail')
    },
  }
  const email = {
    name: 'mail',
    delivers: true,
    send: async () => ({ accepted: true }),
    async close() {
      closed.push(this.name)
    },
  }
  const failure = new Error('initialization failed')
  await expect(
    createAppServices({
      models: [],
      logger: (event) => events.push(event),
      providers: { storage: { media: storage, archive: storage }, email },
      database: {
        id: 'offline',
        initialize: async () => {
          throw failure
        },
      },
    }),
  ).rejects.toBe(failure)
  expect(closed.sort()).toEqual(['local', 'mail'])
  expect(events).toContainEqual(expect.objectContaining({ event: 'provider.cleanup.failed' }))
  expect(JSON.stringify(events)).not.toContain('private provider detail')
})

test('invalid API exposure and provider selections cannot reach database initialization', async () => {
  let opened = 0
  for (const config of [
    { contentAPI: { anonymous: 'yes' } },
    { contentAPI: { publicMediaCollections: ['asset', 'asset'] } },
    { contentAPI: { cursorSecret: 'short' } },
    { contentAPI: { publicMediaUrl: true } },
    { contentAPI: { redirectsPublic: 1 } },
    { providers: { unknown: {} } },
    { translation: { provider: 'remote' } },
    { storage: {} },
  ]) {
    await expect(
      createAppServices({
        ...config,
        models: [],
        database: {
          id: 'closed',
          initialize: async () => {
            opened++
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
  }
  expect(opened).toBe(0)
})

test('translation exclusions are boolean and explicit scalar opt-in cannot send built-in non-text data', () => {
  const field = (type, translate) => ({ type, name: 'caption', admin: { translate } })
  const schema = (type, translate) =>
    compile(
      { fields: [{ type: 'ticker', dataType: 'string', referenceFree: true }] },
      { ...story, localization: 'document', fields: [field(type, translate)] },
    )
  expect(schema('ticker', true).models[0].fields[0].admin.translate).toBe(true)
  expect(schema('text', false).models[0].fields[0].admin.translate).toBe(false)
  for (const value of [1, 'false', null]) fails(() => schema('text', value))
  fails(() => schema('number', true))
})

test('editorial discovery is independent of public search and never infers sensitive fields', () => {
  const fields = ['title', 'notes', 'passwordHash', 'apiSecret', 'otpSecret', 'recoveryCodes'].map(text)
  const model = { ...story, fields, search: false }
  const [admin] = compile({}, model).models
  expect(admin.search).toBeUndefined()
  expect(admin.adminSearch.fields.map(field => field.path)).toEqual(['title', 'notes'])
  const [restricted] = compile({}, { ...model, admin: { search: { exclude: ['notes'] } } }).models
  expect(restricted.adminSearch.fields.map(field => field.path)).toEqual(['title'])
  const [disabled] = compile({}, { ...story, admin: { search: false } }).models
  expect(disabled.search.titleField).toBe('title')
  expect(disabled.adminSearch).toBeUndefined()
  for (const exclude of [['unknown'], ['title', 'title'], 'title', false])
    fails(() => compile({}, { ...story, admin: { search: { exclude } } }), 'INVALID_MODEL')
})

test('Dashboard view metadata is declarative and can reference only safe detail fields', () => {
  const model = (title, view = 'detail', fields = story.fields) =>
    compile({}, { ...story, fields, admin: { views: { [view]: { metadata: { title } } } } })
  expect(model({ en: '{data.title}' }).models[0].admin.views.detail.metadata.title).toEqual({ en: '{data.title}' })
  for (const title of [() => 'secret', '{data.hidden}', '{data.title.name}']) {
    fails(() => model(title), 'INVALID_MODEL')
  }
  fails(() => model('{data.title}', 'list'), 'INVALID_MODEL')
  expect(() => model('{data.title}', 'detail', [{ ...text('title'), sensitive: true }])).toThrow()
})

test('invalid notification and quality contributions fail as configuration errors', () => {
  for (const contribution of [
    { notifications: {} },
    { notifications: [null] },
    { notifications: [{ name: 'news.created', channels: 'inApp' }] },
    { qualityRules: {} },
    { qualityRules: [null] },
  ]) fails(() => compile(contribution), 'INVALID_CONFIG')
})
