import { expect, test } from 'vite-plus/test'
import { DashboardClient } from './client.js'

const field = {
  name: 'title',
  path: 'title',
  type: 'text',
  dataType: 'string',
  localized: true,
  required: false,
}
const model = {
  id: 'article',
  label: 'Article',
  singleton: false,
  localization: 'document',
  fields: [field],
}
const initial = {
  project: { initialized: false, locales: [], modelLocaleSelections: [] },
  projectInitialized: false,
  setupAvailable: false,
  locales: [],
  models: [model],
}
function bootstrap(overrides = {}, state = {}) {
  const response = { ...initial, models: [{ ...model, ...overrides }], ...state }
  return new DashboardClient('/api/admin', async () => Response.json(response)).getBootstrap()
}
const invalid = { code: 'INVALID_RESPONSE' }

test('bootstrap keeps translation opt-outs inside groups and opt-ins on custom string fields', async () => {
  const fields = [
    {
      ...field,
      type: 'group',
      name: 'meta',
      path: 'meta',
      dataType: 'object',
      admin: { translate: false },
      fields: [{ ...field, path: 'meta.title' }],
    },
    { ...field, type: 'customTitle', admin: { translate: true } },
  ]
  expect((await bootstrap({ fields })).models[0].fields).toEqual(fields)
  for (const translate of ['false', 1, null, {}])
    await expect(bootstrap({ fields: [{ ...field, admin: { translate } }] })).rejects.toMatchObject(
      invalid,
    )
})

test('conditional field settings preserve localized section text and reject ambiguous nested predicates', async () => {
  const admin = {
    section: {
      id: 'details',
      label: 'Details',
      dashboardText: { label: { en: 'Details', pl: 'Szczegóły' } },
    },
    condition: { field: '$root.mode', in: ['a', 'b'] },
    conditionDescription: 'Only selected modes',
  }
  const read = (metadata) => bootstrap({ fields: [{ ...field, admin: metadata }] })
  expect((await read(admin)).models[0].fields[0].admin).toEqual(admin)
  for (const change of [
    { condition: undefined },
    { condition: { field: 'mode', equals: true, notEquals: false } },
    { condition: { field: 'mode', in: [] } },
    { condition: { field: 'mode..name', equals: true } },
    { section: { ...admin.section, dashboardText: { label: { en: 42 } } } },
    { currency: 'EUR' },
    { order: 1.5 },
    { unexpected: true },
  ])
    await expect(read({ ...admin, ...change })).rejects.toMatchObject(invalid)
})

test('bootstrap rejects inconsistent project state before enabling setup or editing a wrong locale', async () => {
  for (const state of [
    { projectInitialized: true },
    { locales: ['en'] },
    { defaultLocale: 'pl' },
    { mutationsAllowed: 'yes' },
    { dashboardModules: ['editor', false] },
  ]) {
    await expect(bootstrap({}, state)).rejects.toMatchObject(invalid)
  }
  expect(await bootstrap({}, { setupAvailable: true, mutationsAllowed: false })).toMatchObject({
    setupAvailable: true,
    mutationsAllowed: false,
  })
})

test('form layout rows and extension inputs are validated before the editor consumes them', async () => {
  const row = { type: 'row', fields: ['title'], aside: true }
  const extension = {
    type: 'extension',
    id: 'review',
    extension: 'editor.review',
    props: { rules: [{ limit: 2 }, null] },
  }
  const read = (layout) => bootstrap({ admin: { layout } })
  expect((await read([row, extension])).models[0].admin.layout).toEqual([row, extension])
  for (const entry of [
    { ...row, fields: [] },
    { ...row, fields: ['a', 'b', 'c', 'd', 'e'] },
    { ...row, aside: 'yes' },
    { ...extension, extension: null },
  ])
    await expect(read([entry])).rejects.toMatchObject(invalid)
})
