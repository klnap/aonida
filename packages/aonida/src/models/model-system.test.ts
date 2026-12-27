import { expect, test } from 'vite-plus/test'
import { Config } from '../application/config.js'
import { compileAppSchema } from '../application/app-services.js'
import { compilePostgresSchema } from '../database/postgres/schema.js'
import { array, group, integer, Model, relationship, slug, text } from './declarations.js'
import { computedValues } from './field-dependencies.js'
import { validateCandidate } from './validation.js'
import { splitAndValidateDocument } from '../../../modules/content/validation.js'

test('resolves reusable root and module declarations without mutating defaults', () => {
  const root = Model({ name: 'orders', lifecycle: { actions: { delete: true } }, schema: { title: text() } })
  const plain = Model({ name: 'plain', lifecycle: false, schema: { title: text() } })
  const moduleModel = Model({ name: 'items', schema: { title: text() } })
  const config = Config({
    database: { url: 'postgresql://localhost/offline' },
    models: [root, plain], modules: [{ name: 'trade', models: [moduleModel] }],
    defaults: { model: { localization: true, timestamps: false, lifecycle: {
      drafts: { autosave: { debounce: 1200, maxWait: 5100 } }, actions: { delete: false }, revisions: { max: 42 },
    } } },
  })
  const first = compileAppSchema(config).models
  expect(first[0]).toMatchObject({ localization: 'field', fields: [{ localized: true }], lifecycle: {
    drafts: { autosave: { debounce: 1200, maxWait: 5100 } }, actions: { delete: true }, revisions: { max: 42 },
  } })
  expect(first[1]?.lifecycle).toMatchObject({ drafts: false, revisions: false, actions: { delete: true } })
  expect(first[2]).toMatchObject({ timestamps: { createdAt: false, updatedAt: false }, lifecycle: { actions: { delete: false } } })
  expect(compileAppSchema({ models: [root] }).models[0]).toMatchObject({
    localization: 'none', timestamps: { createdAt: true, updatedAt: true }, lifecycle: { drafts: false, revisions: false },
  })
  expect(Object.isFrozen(root)).toBe(true)
})

test('infrastructure is separate from editorial discovery and persists on its own', () => {
  const settings = Model({ name: 'privateSettings', internal: true, singleton: true, schema: { token: text({ sensitive: true }) } })
  const compiled = compileAppSchema({ models: [settings], defaults: { model: { localization: true, lifecycle: { drafts: true, revisions: true } } } })
  expect(compiled.models).toEqual([])
  expect(compiled.internalModels?.[0]).toMatchObject({ internal: true, singleton: true, publishing: false,
    contentPublic: false, localization: 'none', timestamps: { createdAt: false, updatedAt: false } })
  expect(compilePostgresSchema(compiled).models.map(m => m.model.id)).toEqual(['privateSettings'])
  for (const key of ['localization', 'dashboard', 'timestamps', 'content', 'lifecycle'])
    expect(() => Model({ name: 'technical', internal: true, schema: {}, [key]: false } as never)).toThrow(key)
  const article = Model({ name: 'item', schema: { private: relationship({ model: 'privateSettings' }) } })
  expect(() => compileAppSchema({ models: [settings, article] })).toThrow(/Internal/)
})

test('validates presence separately from asynchronous rules, preserving nested issue paths', async () => {
  let calls = 0
  const input = Model({ name: 'article', schema: {
    title: text({ unique: true }).trim().min(2).max(8),
    maybe: text().optional(), explicit: text().nullable(), either: integer().nullish(),
    group: group({ schema: { rows: array({ schema: { cost: integer({
      validate: ({ schema }) => schema.refine(async n => { calls++; return n > 0 }),
    }).min(0) } }) } }),
  } })
  const model = compileAppSchema({ models: [input] }).models[0]!
  expect(model.fields[0]).toMatchObject({ unique: true, minLength: 2, maxLength: 8, required: true })
  expect(model.fields[0]?.normalize?.('  hello ')).toBe('hello')
  const good = { title: 'ok', explicit: null, group: { rows: [{ cost: 1 }] } }
  await validateCandidate(model, good, 'create')
  expect(calls).toBe(1)
  await expect(validateCandidate(model, { ...good, group: { rows: [{ cost: 1 }, { cost: 0 }] } }, 'update'))
    .rejects.toMatchObject({ validation: { path: 'document.group.rows[1].cost' } })
  expect(() => splitAndValidateDocument(model.fields, { ...good, maybe: null }, { defaults: false, complete: true })).toThrow()
  await expect(validateCandidate(model, { title: 'ok', group: good.group }, 'create')).rejects.toThrow()
})

test('rejects invalid overrides, incompatible keys and disabled clock indexes', () => {
  const root = Model({ name: 'items', schema: { title: text() }, indexes: [{ on: ['title', 'createdAt'] }] })
  expect(() => compileAppSchema({ models: [root] })).not.toThrow()
  for (const model of [{ timestamps: false }, { localization: true }, { timestamps: null },
    { lifecycle: { drafts: undefined } }, { access: { read: true } }])
    expect(() => compileAppSchema({ models: [root], defaults: { model } } as never)).toThrow()
  expect(() => compileAppSchema({ models: [Model({ name: 'duplicateLocked', schema: {}, lifecycle: { actions: { create: false, duplicate: true } } })] })).toThrow(/duplicate/)
  expect(() => compileAppSchema({ models: [Model({ name: 'bad', schema: {}, lifecycle: { actions: { publish: true } } })] })).toThrow(/publish/)
})

test('evaluates stored dependencies in read order, with normalized slug and cycle diagnostics', () => {
  const models = [Model({ name: 'catalog', schema: {
    label: text({ computed: ({ data }) => data.slug }),
    slug: slug({ computed: ({ data }) => data.title }),
    title: text(),
  } })]
  const fields = compileAppSchema({ models }).models[0]!.fields
  expect(computedValues(fields, { title: 'Łódź 2026' })).toEqual({ label: 'lodz-2026', slug: 'lodz-2026' })
  const cycle = Model({ name: 'cycle', schema: {
    a: text({ computed: ({ data }) => data.b }), b: text({ computed: ({ data }) => data.a }),
  } })
  expect(() => computedValues(compileAppSchema({ models: [cycle] }).models[0]!.fields, {})).toThrow(/a -> b -> a/)
})

test('snapshots declarations without freezing configuration supplied by the caller', () => {
  const actions = { delete: false }
  const input = Model({ name: 'stock', schema: { sku: text() }, lifecycle: { actions } })
  actions.delete = true
  expect(Object.isFrozen(input.fields)).toBe(true)
  expect(Object.isFrozen(input.fields[0])).toBe(true)
  expect(input.lifecycle.actions.delete).toBe(false)
})

test('factories receive native object shapes and cannot silently transform a candidate', async () => {
  const source = Model({ name: 'boxes', schema: {
    dimensions: group({ schema: { width: integer(), height: integer() },
      validate: ({ schema }) => schema.refine(row => schema.shape.width.safeParse(row.width).success) }),
  }, validate: ({ schema }) => schema.refine(row => schema.shape.dimensions.safeParse(row.dimensions).success) })
  const model = compileAppSchema({ models: [source] }).models[0]!
  await validateCandidate(model, { dimensions: { width: 10, height: 20 } }, 'create')
  const transform = Model({ name: 'badRule', schema: { title: text({ validate: ({ schema }) => schema.trim() }) } })
  await expect(validateCandidate(compileAppSchema({ models: [transform] }).models[0]!, { title: ' untrimmed ' }, 'create'))
    .rejects.toThrow(/normalization chain/)
})

test('inherited timings, manual saves, capability resets and prerequisites remain independent', () => {
  const policy = { drafts: { autosave: { debounce: 1200, maxWait: 5100 } }, revisions: { max: 42 } }
  const defaults = { model: { lifecycle: policy } }
  const compile = (lifecycle: import('./defaults.js').ModelDefaults['lifecycle']) =>
    compileAppSchema({ defaults, models: [Model({ name: 'items', schema: { name: text() },
      ...(lifecycle !== undefined && { lifecycle }) })] }).models[0]!.lifecycle
  for (const drafts of [true, {}, { autosave: true }]) expect(compile({ drafts, revisions: true })).toMatchObject(policy)
  expect(compile({ drafts: { autosave: false } }).drafts).toEqual({ autosave: false })
  expect(compile({ drafts: false })).toMatchObject({ drafts: false, revisions: { max: 42 } })
  expect(compile({ revisions: false })).toMatchObject({ drafts: policy.drafts, revisions: false })
  expect(compile({ actions: { create: false, update: false, publish: false } }).actions)
    .toMatchObject({ duplicate: false, restore: false, publish: false, unpublish: false })
  expect(compile(false)).toMatchObject({ drafts: false, revisions: false })
})

test('upload models keep the catalog ordering and concurrency tokens under disabled clock defaults', () => {
  const assets = Model({ name: 'assets', upload: true, schema: { name: text() } })
  const model = compileAppSchema({ defaults: { model: { timestamps: false } }, models: [assets] }).models[0]!
  expect(model.timestamps).toEqual({ createdAt: true, updatedAt: true })
  expect(model.provenance?.['timestamps.updatedAt']).toBe('capability')
  expect(() => compileAppSchema({ models: [Model({
    name: 'assets', upload: true, timestamps: { updatedAt: false }, schema: { name: text() },
  })] })).toThrow(/timestamps/)
})
