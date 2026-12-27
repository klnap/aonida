import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { Model, text } from '../src/models/declarations.js'

const context = {
  actor: { type: 'user', id: 'reviewer' },
  authorization: { superAdmin: true, roles: [], permissions: [] },
}
const scope = {
  and: [
    { team: { eq: 'books' } },
    { or: [{ owner: { eq: 'alice' } }, { owner: { eq: 'everyone' } }] },
  ],
}
const books = Model({
  name: 'books',
  localization: 'field',
  schema: { team: text({ required: false }), owner: text({ required: false, localized: true }), title: text({ required: false, localized: true }) },
  access: { read: scope, restore: scope },
})
const notes = Model({
  name: 'notes',
  localization: 'none',
  schema: { title: text({ required: false }) },
  access: { read: false },
})
test(
  'Trash titles, search and totals require access to the entire document across working locales',
  () =>
    customScenario([books, notes], async ({ services: { api } }) => {
      const model = 'books'
      async function trashed(title, owner, team = 'books') {
        const { id, version } = await api.create({
          model,
          locale: 'pl',
          data: { team, owner, title },
          context,
        })
        const localized = await api.createLocale({
          expectedVersion: version,
          model,
          id,
          locale: 'en',
          data: { owner: 'everyone', title: 'English ' + id },
          context,
        })
        await api.delete({ model, id, expectedVersion: localized.version, context })
        return id
      }
      const allowed = await trashed('Public', 'alice')
      const mixed = await trashed('Confidential', 'bob')
      await trashed('Unassigned', null)
      await trashed('Other', 'alice', 'records')
      const note = await api.create({ model: 'notes', data: { title: 'Private' }, context })
      await api.delete({ model: 'notes', id: note.id, expectedVersion: note.version, context })
      expect((await api.listTrash({ pagination: { total: true }, context })).pagination.total.items).toBe(5)
      const [receipt] = (await api.listTrash({ pagination: { total: true }, context, query: mixed })).results
      await expect(
        api.restoreTrash({ model, id: mixed, expectedVersion: receipt.version, trashedAt: receipt.trashedAt }),
      ).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect(await api.listTrash({ pagination: { total: true }, query: 'confidential' })).toMatchObject({ results: [], pagination: { total: { items: 0 } } })
      expect(await api.listTrash({ pagination: { total: true } })).toMatchObject({
        pagination: { total: { items: 1 } },
        results: [{ id: allowed, title: 'Public' }],
      })
      expect(await api.listTrash({ pagination: { total: true }, model, query: 'ENGLISH' })).toMatchObject({
        pagination: { total: { items: 1 } },
        results: [{ id: allowed }],
      })
      const [entry] = (await api.listTrash({ pagination: { total: true }, model, query: allowed })).results
      expect(await api.restoreTrash({ model, id: allowed, expectedVersion: entry.version, trashedAt: entry.trashedAt })).toBe(true)
      expect(await api.listTrash({ pagination: { total: true } })).toMatchObject({ results: [], pagination: { total: { items: 0 } } })
      expect((await api.listTrash({ pagination: { total: true }, context })).pagination.total.items).toBe(4)
    }),
  60000,
)

test('record preflight and lifecycle reads honor stored and proposed ownership', () => {
  const context = { actor: { type: 'user', id: 'alice' } }
  const owns = { owner: { eq: 'alice' } }
  const records = Model({
    name: 'records',
    lifecycle: { drafts: true, revisions: true },
    localization: 'none',
    schema: { owner: text({ required: false }), title: text({ required: false }) },
    access: { read: owns, update: owns, restore: owns },
  })
  return customScenario([records, { ...notes, lifecycle: { drafts: true, revisions: true } }], async ({ services: { api } }) => {
    const model = 'records'
    const { id } = await api.create({ model, data: { owner: 'alice', title: 'Visible' } })
    const other = await api.create({ model, data: { owner: 'bob', title: 'Hidden' } })
    const hidden = await api.create({ model: 'notes', data: { title: 'Private' } })
    expect(
      await api.getLifecycleMetadata({ model, ids: [other.id, id, id], context }),
    ).toMatchObject([{ id }])
    expect(await api.getLifecycleMetadata({ model: 'notes', ids: [hidden.id], context })).toEqual(
      [],
    )
    const check = (id, data) =>
      api.assertRecordAccess({ operation: 'update', model, id, data, context })
    const denied = { code: 'RECORD_ACCESS_DENIED' }
    await expect(check(id, { title: 'Allowed' })).resolves.toBeUndefined()
    await expect(check(id, { owner: 'bob' })).rejects.toMatchObject(denied)
    await expect(check(other.id, { owner: 'alice' })).rejects.toMatchObject(denied)
    const restore = (id) => api.assertRecordAccess({ model, id, operation: 'restore', context })
    await expect(restore(id)).rejects.toMatchObject(denied)
    await api.delete({ model, id, expectedVersion: 1 })
    await api.delete({ model, expectedVersion: 1, id: other.id })
    await expect(restore(id)).resolves.toBeUndefined()
    await expect(restore(other.id)).rejects.toMatchObject(denied)
    expect((await api.listTrash({ pagination: { total: true }, model, context })).results.map((row) => row.id)).toEqual([id])
  })
}, 60000)
