import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../application/app-services.js'
import { Config } from '../application/config.js'
import { Model, text } from './declarations.js'
import { Module } from './module-definition.js'

const defaults = {
  model: {
    localization: true,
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
    Config({ defaults, modules: [Module({ name: 'blog', models: [article] })] }),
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
    [],
    null,
    { singleton: true },
    { validate: () => true },
    { indexes: [] },
    { lifecycle: { drafts: null } },
    { lifecycle: { actions: { update: () => true } } },
    { localization: 'all' },
  ])
    expect(() => Config({ defaults: { model: model as never } })).toThrow()
})
