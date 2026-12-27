import { expect, test } from 'vite-plus/test'
import { Model, telephone, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

test('stores E.164 before uniqueness checks and leaves legacy values untouched on unrelated updates', async () => {
  const name = 'contacts'
  const model = Model({
    name, localization: 'none', lifecycle: { drafts: false, revisions: false },
    schema: {
      phone: telephone({ required: false, defaultCountry: 'PL', countries: ['PL', 'IT'], unique: true }),
      label: text({ required: false }),
    },
  })
  await customScenario([model], async ({ services: { api }, sql }) => {
    const create = phone => api.create({ model: name, data: { phone } })
    const stored = await create('512 345 678')
    expect(stored.phone).toBe('+48512345678')
    await expect(create('+48 512 345 678')).rejects.toMatchObject({ code: 'UNIQUE_CONFLICT' })
    await expect(create('+44 20 7946 0018')).rejects.toMatchObject({ validation: { path: 'document.phone' } })
    await sql`update contacts set phone='123' where id=${stored.id}`
    const updated = await api.update({ model: name, id: stored.id, expectedVersion: stored.version, data: { label: 'New' } })
    expect(updated.phone).toBe('123')
  })
}, 60000)
