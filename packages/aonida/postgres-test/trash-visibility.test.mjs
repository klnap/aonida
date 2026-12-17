import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { defineModel, text } from '../src/models/declarations.js'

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
const books = defineModel({
  name: 'books',
  localization: 'field',
  fields: { team: text(), owner: text({ localized: true }), title: text({ localized: true }) },
  access: { read: scope, restore: scope },
})
const notes = defineModel({
  name: 'notes',
  localization: 'none',
  fields: { title: text() },
  access: { read: false },
})
test(
  'Trash titles, search and totals require access to the entire document across working locales',
  () =>
    customScenario([books, notes], async ({ services: { api } }) => {
      const model = 'books'
      async function trashed(title, owner, team = 'books') {
        const { id } = await api.create({
          model,
          locale: 'pl',
          data: { team, owner, title },
          context,
        })
        await api.createLocale({
          model,
          id,
          locale: 'en',
          data: { owner: 'everyone', title: 'English ' + id },
          context,
        })
        await api.delete({ model, id, context })
        return id
      }
      const allowed = await trashed('Public', 'alice')
      const mixed = await trashed('Confidential', 'bob')
      await trashed('Unassigned', null)
      await trashed('Other', 'alice', 'records')
      const note = await api.create({ model: 'notes', data: { title: 'Private' }, context })
      await api.delete({ model: 'notes', id: note.id, context })
      expect((await api.listTrash({ context })).total).toBe(5)
      const [receipt] = (await api.listTrash({ context, query: mixed })).entries
      await expect(
        api.restoreTrash({ model, id: mixed, trashedAt: receipt.trashedAt }),
      ).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect(await api.listTrash({ query: 'confidential' })).toEqual({ entries: [], total: 0 })
      expect(await api.listTrash({})).toMatchObject({
        total: 1,
        entries: [{ id: allowed, title: 'Public' }],
      })
      expect(await api.listTrash({ model, query: 'ENGLISH' })).toMatchObject({
        total: 1,
        entries: [{ id: allowed }],
      })
      const [entry] = (await api.listTrash({ model, query: allowed })).entries
      expect(await api.restoreTrash({ model, id: allowed, trashedAt: entry.trashedAt })).toBe(true)
      expect(await api.listTrash({})).toEqual({ entries: [], total: 0 })
      expect((await api.listTrash({ context })).total).toBe(4)
    }),
  60000,
)
