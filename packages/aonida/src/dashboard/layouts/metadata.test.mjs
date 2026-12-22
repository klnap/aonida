import { expect, test } from 'vite-plus/test'
import { createTitleWriter, formatDashboardTitle, modelViewTitle } from './metadata.js'

test('localized metadata resolves partial templates once and preserves literal characters', () => {
  const format = (config, view, page) => formatDashboardTitle('Atlas', 'pl-PL', 'Panel', config, view, page)
  expect(format()).toBe('Panel | Atlas')
  expect(format({ title: { default: { pl: 'Raporty' }, template: '{name} — {title}' } })).toBe('Atlas — Raporty')
  expect(format({}, 'Articles', { title: () => 'Reports $& {name}' })).toBe('Reports $& {name} | Atlas')
  expect(format({}, 'Articles', { title: { override: 'Admin' } })).toBe('Admin')
  expect(format({ title: { override: 'Admin' } }, 'Articles')).toBe('Admin')
})

test('model templates require authorized own scalar values for every token', () => {
  const field = { name: 'title' }
  const model = { fields: [field], admin: { views: { detail: { metadata: { title: { en: 'Object {data.title}' } } } } } }
  const title = data => modelViewTitle(model, 'detail', 'en', data)
  expect(title({ title: 'Necklace' })).toBe('Object Necklace')
  expect(title({ title: 0 })).toBe('Object 0')
  expect(title({ title: {} })).toBeUndefined()
  expect(title(Object.create({ title: 'inherited' }))).toBeUndefined()
  for (const fields of [[], [{ ...field, sensitive: true }], [{ ...field, encrypted: true }]]) {
    model.fields = fields
    expect(title({ title: 'restricted' })).toBeUndefined()
  }
})

test('page titles win regardless of mount order and logout clears document titles', () => {
  const values = []
  const write = createTitleWriter(value => values.push(value), 'Dashboard')
  const unmount = write('page', 'Reports')
  const retire = write('route', 'Confidential')
  expect(values.at(-1)).toBe('Reports')
  unmount()
  expect(values.at(-1)).toBe('Confidential')
  retire()
  expect(values.at(-1)).toBe('Dashboard')
})
