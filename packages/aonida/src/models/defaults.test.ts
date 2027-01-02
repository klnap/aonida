import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../application/app-services.js'
import { Config } from '../application/config.js'
import { Model, text } from './declarations.js'
import { Module } from './module-definition.js'

const defaults = {
  models: {
    localized: true,
    lifecycle: {
      drafts: { autosave: false },
      revisions: { max: 8 },
      actions: { update: false, delete: false },
    },
  },
} as const
const fields = { title: text({ required: true }) }

test('module extraction preserves defaults, identity and compiled storage without mutating declarations', () => {
  const article = Model({
    name: 'article',
    schema: fields,
    lifecycle: { drafts: {}, actions: { update: true } },
  })
  const direct = compileAppSchema(Config({ defaults, models: [article] }))
  const packaged = compileAppSchema(
    Config({ defaults, modules: [Module({ name: 'blog', inheritDefaults: true, models: [article] })] }),
  )
  expect(packaged.models).toEqual(direct.models)
  expect(direct.models[0]).toMatchObject({
    localization: 'document',
    lifecycle: {
      drafts: { autosave: false },
      revisions: { max: 8 },
      actions: { update: true, delete: false },
    },
  })
  expect(compileAppSchema({ models: [article] }).models[0]?.lifecycle.revisions).toBe(false)
})

test('singletons inherit capabilities, explicit booleans reset them and technical records opt out', () => {
  const models = [
    Model({ singleton: true, name: 'settings', schema: fields }),
    Model({
      name: 'contact',
      schema: fields,
      localization: 'none',
      lifecycle: { drafts: false, revisions: true },
    }),
    Model({ name: 'session', schema: fields, technical: true }),
  ]
  expect(compileAppSchema({ defaults, models }).models).toMatchObject([
    { singleton: true, publishing: true, lifecycle: { revisions: { max: 8 } } },
    { localization: 'none', publishing: false, lifecycle: { revisions: { max: 0 } } },
    { localization: 'none', publishing: false, lifecycle: { drafts: false, revisions: false } },
  ])
  expect(() =>
    Config({
      models: [
        Model({ name: 'bad', schema: fields, technical: true, lifecycle: { drafts: true } }),
      ],
    }),
  ).toThrow(/Technical/)
})

test('invalid defaults fail even without inheriting models', () => {
  for (const model of [
    { singleton: "yes" },
    { validate: () => true },
    { indexes: [] },
    { lifecycle: { drafts: null } },
    { lifecycle: { actions: { update: () => true } } },
    { localization: 'all' },
    { retention: { revisions: { maxAge: '180d' } } },
  ])
    expect(() => Config({ defaults: { models: model as never } })).toThrow()
})

test('requested defaults map autosave and revision retention limits into lifecycle compilation', () => {
  const config = Config({ defaults: { models: {
    localized: true,
    lifecycle: { drafts: { autosave: { interval: 1200 } }, revisions: true },
    retention: { revisions: { limit: 100 } },
    system: { createdAt: true, updatedAt: true, createdBy: true, updatedBy: true },
  } }, models: [Model({ name: 'article', schema: fields })] })
  expect(compileAppSchema(config).models[0]).toMatchObject({
    localization: 'document',
    lifecycle: { drafts: { autosave: { interval: 1200 } }, revisions: { max: 100 } },
  })
})


test('application and module defaults require explicit module inheritance and explicit model false wins', () => {
  const defaults = { models: { singleton: true, localized: false, lifecycle: { revisions: true }, retention: { revisions: { limit: 100, maxAge: '180d' } } } } as const
  const explicit = Model({ name: 'plain', singleton: false, localized: true, lifecycle: { revisions: false }, schema: fields })
  const local = compileAppSchema(Config({ defaults, models: [explicit], modules: [
    Module({ name: 'isolated', models: [Model({ name: 'isolatedModel', schema: fields })] }),
    Module({ name: 'enabled', inheritDefaults: true, models: [Model({ name: 'enabledModel', schema: fields })] }),
  ] }))
  expect(local.models.find(model => model.id === 'plain')).toMatchObject({ singleton: false, localization: 'document', lifecycle: { revisions: false } })
  expect(local.models.find(model => model.id === 'isolatedModel')).toMatchObject({ singleton: false, localization: 'document' })
  expect(local.models.find(model => model.id === 'enabledModel')).toMatchObject({ singleton: true, localization: 'none', lifecycle: { revisions: { max: 100, maxAge: '180d' } } })
})

test('model inheritance can opt out and per-model retention overrides default retention', () => {
  const defaults = { models: { singleton: true, localized: false, lifecycle: { revisions: true }, retention: { revisions: { limit: 20, maxAge: '30d' } } } } as const
  const app = compileAppSchema(Config({ defaults, models: [
    Model({ name: 'plain', inheritDefaults: false, localized: true, schema: fields }),
    Model({ name: 'retained', retention: { revisions: { limit: 7, maxAge: '90d' } }, schema: fields }),
    Model({ name: 'technicalRecord', technical: true, schema: fields }),
  ] }))
  expect(app.models[0]).toMatchObject({ singleton: false, localization: 'document', lifecycle: { revisions: false } })
  expect(app.models[1]).toMatchObject({ singleton: true, lifecycle: { revisions: { max: 7, maxAge: '90d' } } })
  expect(app.models[2]).toMatchObject({ singleton: false, localization: 'none', lifecycle: { revisions: false } })
})

test('model settings stay scoped by owner and explicit denials win across app instances', () => {
  const local = Model({ name: 'local', inheritDefaults: true, system: { createdAt: false }, content: { public: false }, schema: fields })
  const excluded = Model({ name: 'excluded', inheritDefaults: false, schema: fields })
  const modules = [Module({ name: 'blog', models: [local] }), Module({ name: 'catalog', inheritDefaults: true, models: [excluded] })]
  const defaults = { models: {
    content: { public: true }, system: { createdAt: true, updatedAt: true },
    lifecycle: { drafts: { autosave: { debounce: 1200, maxWait: 5000 } } },
  } } as const
  const inherited = compileAppSchema(Config({ defaults, modules }))
  expect(inherited.models.find(model => model.id === 'local')).toMatchObject({
    system: { createdAt: false, updatedAt: true }, contentPublic: false,
    lifecycle: { drafts: { autosave: { interval: 1200, maxWait: 5000 } } },
  })
  expect(inherited.models.find(model => model.id === 'excluded')).toMatchObject({ contentPublic: false, publishing: false })
  expect(compileAppSchema(Config({ modules })).models.find(model => model.id === 'local')).toMatchObject({
    system: { createdAt: false }, contentPublic: false, publishing: false,
  })
  expect(() => Config({ defaults: { models: { singleton: true, orderable: true } } })).toThrow(/Singleton/)
  expect(() => Config({ defaults: { model: {}, models: {} } })).toThrow(/defaults.models/)
})

test('Presentation is disabled by default, inherits defaults, and is enabled globally only when configured', () => {
  const plain = Model({ name: 'plain', schema: fields })
  const optedOut = Model({ name: 'optedOut', presentation: false, schema: fields })
  expect(compileAppSchema(Config({ models: [plain] })).models[0]).not.toHaveProperty('presentation')
  expect(compileAppSchema(Config({ presentation: { url: 'https://web.example', secret: 'a'.repeat(24) }, models: [plain, optedOut] })).models)
    .toMatchObject([{ presentation: true }, { presentation: false }])
  expect(compileAppSchema(Config({ defaults: { presentation: true }, models: [plain, optedOut] })).models)
    .toMatchObject([{ presentation: true }, { presentation: false }])
  expect(compileAppSchema(Config({ defaults: { presentation: false }, models: [plain] })).models)
    .toMatchObject([{ presentation: false }])
  expect(compileAppSchema(Config({ defaults: { presentation: true }, models: [
    Model({ name: 'isolated', inheritDefaults: false, schema: fields }),
  ] })).models[0]).not.toHaveProperty('presentation')
})
