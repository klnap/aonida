import { expect, test } from 'vite-plus/test'
import { Model, text, textarea, boolean, decimal, integer, array } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

test('native rules validate nested paths, normalize only writes and preserve null and omission', async () => {
  const model = 'invoice'
  const invoice = Model({ name: model, localization: false, schema: {
    title: text().trim().min(1).max(64).regex(/^[A-Z]/).transform(s => s + '!'),
    note: textarea().optional(),
    subtitle: text().nullable(),
    price: decimal().optional(),
    paid: boolean().default(false),
    lines: array({ fields: { count: integer().min(1).refine(async n => n !== 13) } }),
  } })
  await customScenario([invoice], async ({ services: { api } }) => {
    const data = { title: '  Example ', subtitle: null, lines: [{ count: 2 }] }
    const create = changes => api.create({ model, data: { ...data, ...changes } })
    await expect(create({ title: 'lowercase' })).rejects.toMatchObject({ validation: { path: 'document.title' } })
    await expect(create({ lines: [{ count: 2 }, { count: 13 }] })).rejects.toMatchObject({
      validation: { path: 'document.lines[1].count' },
    })
    await expect(create({ note: null })).rejects.toMatchObject({ validation: { path: 'document.note' } })
    const record = await create({})
    expect(record).toMatchObject({ title: 'Example!', subtitle: null, paid: false })
    const key = { model, id: record.id }
    await api.update({ ...key, expectedVersion: 1, data: { paid: true } })
    expect(await api.findById(key)).toMatchObject({ title: 'Example!', subtitle: null, paid: true })
  })
}, 30000)
