import { expect, test } from 'vite-plus/test'
import { Model, text, select, radioGroup, segmentedControl, buttonGroup, cardSelect, multiSelect, checkboxGroup } from '../src/models/declarations.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { customScenario } from './testing/management.mjs'

const name = 'customer'
const model = fields => Model({ name, localization: 'none', schema: fields, lifecycle: { drafts: false, revisions: false } })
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
    country: select({ required: false, options: ['PL', 'DE'] }),
    city: select({ dependsOn: ['country'], options: async ({ document, actor }) => {
      calls.push([document.country, actor.id])
      return document.country === 'PL' ? [{ value: 'waw', label: 'Warsaw' }] : ['ber']
    } }),
    title: text({ required: false }),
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

test('Dashboard binds declared dependencies and the authenticated actor only', () => {
  const calls = []
  const customer = model({
    enabled: select({ options: ['yes', 'no'] }),
    city: select({ dependsOn: ['enabled'], options: ({ actor, parent, document, signal }) => {
      calls.push({ actor: actor.type, parent, document, cancelled: signal.aborted })
      return parent.enabled === 'yes' ? ['Warsaw'] : []
    } }),
  })
  return customScenario([customer], async ({ request, anonymous, dashboard }) => {
    const endpoint = '/api/admin/models/customer/field-options'
    const { models } = await request('/api/admin/bootstrap')
    expect(models[0].fields.find(field => field.name === 'city').optionSource).toEqual({ path: 'city', dependsOn: ['enabled'] })
    const body = { field: 'city', values: ['yes'] }
    await anonymous(endpoint, "POST", body, 401)
    for (const bad of [{ ...body, actor: 'admin' }, { ...body, values: [] }, { ...body, values: [{ eq: true }] }, { ...body, field: 'enabled' }]) {
      const response = await request(endpoint, 'POST', bad, 'raw')
      expect([400, 403, 422]).toContain(response.status)
    }
    expect(calls).toEqual([])
    const result = await request(endpoint, 'POST', body, 'raw')
    expect(result.headers.get('cache-control')).toContain('no-store')
    expect(await result.json()).toEqual({ options: [{ value: 'Warsaw', label: 'Warsaw' }] })
    expect(calls).toEqual([{ actor: 'user', parent: { enabled: 'yes' }, document: { enabled: 'yes' }, cancelled: false }])
    const client = await dashboard()
    expect(await client.fieldOptions(name, "city", ["no"], undefined, new AbortController().signal)).toEqual([])
  })
}, 60000)

test('all contextual choice controls validate each submitted member and selection counts', () => {
  const options = () => ['a', 'b', 'c']
  const customer = model({
    radio: radioGroup({ options }), segment: segmentedControl({ options }),
    button: buttonGroup({ options }), card: cardSelect({ options }),
    many: multiSelect({ options, maxSelections: 2 }), checks: checkboxGroup({ options }),
  })
  return customScenario([customer], async ({ services: { api } }) => {
    const data = { radio: 'a', segment: 'a', button: 'a', card: 'a', many: ['a', 'b'], checks: ['c'] }
    const create = values => api.create({ model: name, data: values })
    expect(await create(data)).toMatchObject(data)
    for (const key of Object.keys(data)) {
      const invalid = Array.isArray(data[key]) ? ['a', 'bogus'] : 'bogus'
      await expect(create({ ...data, [key]: invalid })).rejects.toMatchObject({ validation: { path: 'document.' + key } })
    }
    for (const many of [['a', 'a'], ['a', 'b', 'c']])
      await expect(create({ ...data, many })).rejects.toMatchObject({ validation: { path: 'document.many' } })
  })
}, 60000)
