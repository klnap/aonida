import { expect, test } from 'vite-plus/test'
import { Model, text, select } from '../src/models/declarations.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { customScenario } from './testing/management.mjs'

const name = 'customer'
const model = fields => Model.collection({ name, localization: 'none', fields, lifecycle: { drafts: false, revisions: false } })
test('rejects unknown and circular dependencies and conflicting choice declarations', () => {
  const compile = fields => compileAppSchema({ models: [model(fields)] })
  const options = async () => ['x']
  expect(() => compile({ city: select({ dependsOn: ['country'], options }) })).toThrow()
  expect(() => compile({ city: select({ dependsOn: ['city'], options }) })).toThrow()
  expect(() => compile({ city: select({ dependsOn: ['state'], options }), state: select({ dependsOn: ['city'], options }) })).toThrow()
  expect(() => compile({ city: select({ options: ['A', 'A'] }) })).toThrow()
})

test('async membership uses the final candidate and rejects unavailable or stale choices', () => {
  const calls = []
  const fields = {
    country: select({ options: ['PL', 'DE'] }),
    city: select({ dependsOn: ['country'], options: async ({ document, actor }) => {
      calls.push([document.country, actor.id])
      return document.country === 'PL' ? [{ value: 'waw', label: 'Warsaw' }] : ['ber']
    } }),
    title: text(),
  }
  const customer = model(fields)
  const compiled = compileAppSchema({ models: [customer] }).models[0]
  expect(JSON.stringify(compiled)).not.toContain('resolveOptions')
  return customScenario([customer], async ({ services: { api } }) => {
    const create = data => api.create({ model: name, data, context: { actor: { type: 'system', id: 'import' } } })
    await expect(create({ city: 'waw' })).rejects.toMatchObject({ validation: { path: 'document.city' } })
    expect(calls).toEqual([])
    const first = await create({ country: 'PL', city: 'waw' })
    expect(calls).toEqual([['PL', 'import']])
    const update = data => api.update({ model: name, data, id: first.id, expectedVersion: first.version })
    await expect(update({ country: 'DE' })).rejects.toMatchObject({ validation: { path: 'document.city' } })
    expect((await update({ country: 'DE', city: 'ber' })).city).toBe('ber')
  })
}, 60000)
