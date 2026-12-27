import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../application/app-services.js'
import { Config } from '../application/config.js'
import { Model, reference, text } from './declarations.js'
import { Module } from './module-definition.js'

const exhibit = Model({
  name: 'exhibit',
  allowExtensions: ['museum', 'loans'],
  schema: { title: text(), parent: reference('exhibit', { required: false }) },
})
const atlas = Module({ name: 'atlas', models: [exhibit] })
const inventory = exhibit.extend({ schema: { inventoryNumber: text({ required: false }) } })
const museum = Module({ name: 'museum', modules: { required: ['atlas'] }, extensions: [inventory] })

test('additions are immutable and equivalent at application and module scope', () => {
  const local = compileAppSchema(Config({ models: [exhibit], extensions: [inventory] }))
  const packaged = compileAppSchema(Config({ modules: [museum, atlas] }))
  expect(packaged.models).toEqual(local.models)
  expect(packaged.models).toEqual(compileAppSchema(Config({ modules: [atlas, museum] })).models)
  expect(local.models[0]?.fields.map((field) => field.name)).toEqual([
    'title',
    'parent',
    'inventoryNumber',
  ])
  expect(compileAppSchema(Config({ modules: [atlas] })).models[0]?.fields).toHaveLength(2)
  expect(Object.isFrozen(inventory.fields[0])).toBe(true)
  expect(exhibit.fields).toHaveLength(2)
})

test('conflicts name both contributors regardless of module order', () => {
  const loans = Module({ name: 'loans', modules: { required: ['atlas'] }, extensions: [inventory] })
  for (const modules of [
    [atlas, loans, museum],
    [museum, loans, atlas],
  ])
    expect(() => Config({ modules })).toThrow(/exhibit.inventoryNumber.*museum.*loans/)
  expect(() => Config({ extensions: [inventory] })).toThrow(/Config.extensions\[0\].*exhibit/)
  expect(() => Config({ models: [exhibit], modules: [atlas] })).toThrow(/Config.models.*atlas/)
  expect(() => Config({ models: [exhibit], extensions: [inventory, inventory] })).toThrow(
    /extensions\[1\].*extensions\[0\]/,
  )
  const privateModel = Model({ name: 'locked', allowExtensions: [], schema: { title: text() } })
  expect(() =>
    Config({
      models: [privateModel],
      modules: [
        Module({
          name: 'unauthorized',
          extensions: [privateModel.extend({ schema: { extra: text() } })],
        }),
      ],
    }),
  ).toThrow(/allowExtensions/)
})

test('circular model references do not imply a runtime dependency cycle', () => {
  const left = Model({ name: 'left', schema: { right: reference('right') } })
  const right = Model({ name: 'right', schema: { left: reference('left') } })
  expect(compileAppSchema(Config({ models: [left, right] })).models).toHaveLength(2)
})

test('typed additions cannot substitute imports for module consent or direct dependencies', () => {
  const unknown = Module({
    name: 'unknown',
    modules: { required: ['atlas'] },
    extensions: [inventory],
  })
  expect(() => Config({ modules: [atlas, unknown] })).toThrow(/allowExtensions/)
  const missing = Module({ name: 'museum', extensions: [inventory] })
  expect(() => Config({ modules: [atlas, missing] })).toThrow(/require "atlas"/)
  const closed = Model({ name: 'privateRecord', schema: { key: text() } })
  expect(() =>
    Config({
      models: [closed],
      modules: [
        Module({ name: 'museum', extensions: [closed.extend({ schema: { title: text() } })] }),
      ],
    }),
  ).toThrow(/allowExtensions/)
})
