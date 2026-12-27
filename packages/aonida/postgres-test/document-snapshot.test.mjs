import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'
import { Model, reference, text } from '../src/models/declarations.js'
import { createAppServices } from '../src/application/app-services.js'
import { postgres } from '../src/database/postgres/index.js'
import { createDocumentId } from '../src/models/identity.js'
import { customScenario } from './testing/management.mjs'

const model = 'notices'
const notices = Model({
  name: model,
  localization: 'none',
  schema: { name: text({ required: false }), owner: text({ required: false }) },
  access: { read: ({ user }) => (user?.id === 'reviewer' ? { owner: { eq: 'mine' } } : true) },
})

// Commit independently before forwarding the second statement.
async function betweenCountAndPage(read, change) {
  const original = Reflect.get(Client.prototype, 'query')
  let firstSubmitted = false
  let changed = false
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (...args) {
    const statement = (typeof args[0] === 'string' ? args[0] : args[0].text).trim()
    const count = statement.includes('AS total_docs')
    const page = statement.startsWith('SELECT to_jsonb')
    if (count) firstSubmitted = true
    if (firstSubmitted && !changed && (page)) {
      changed = true
      return change().then(() => Reflect.apply(original, this, args))
    }
    return Reflect.apply(original, this, args)
  })
  try {
    const result = await read()
    expect(changed, 'both count and page must reach the barrier in order').toBe(true)
    return result
  } finally {
    spy.mockRestore()
  }
}

test(
  'standalone lists keep the counted snapshot across inserts',
  () =>
    customScenario([notices], async ({ services: { api }, sql }) => {
      await api.create({ model, data: { name: 'A' } })
      const read = () => api.find({ model, pagination: { total: true }, sort: ['name'] })
      const id = createDocumentId(model)
      const first = await betweenCountAndPage(
        read,
        () => sql`INSERT INTO notices(id,name) VALUES (${id},'B')`,
      )
      expect([first.pagination.total.items, first.results.length]).toEqual([1, 1])
      expect(first.results[0].name).toBe('A')
      expect(await read()).toMatchObject({ pagination: { total: { items: 2 } }, results: [{ name: 'A' }, { name: 'B' }] })
    }),
  30000,
)

test(
  'deleting the last match preserves the counted page until the next read',
  () =>
    customScenario([notices], async ({ services: { api }, sql }) => {
      await api.create({ model, data: { name: 'A' } })
      const { id } = await api.create({ model, data: { name: 'B' } })
      const last = () => api.find({ model, sort: ['name'], pagination: { page: 2, limit: 1, total: true } })
      expect(await last()).toMatchObject({ pagination: { total: { items: 2, pages: 2 } }, results: [{ name: 'B' }] })
      const page = await betweenCountAndPage(last, () => sql`DELETE FROM notices WHERE id=${id}`)
      expect(page).toMatchObject({ pagination: { total: { items: 2, pages: 2 } }, results: [{ name: 'B' }] })
      expect(await last()).toMatchObject({ pagination: { total: { items: 1, pages: 1 } }, results: [] })
    }),
  30000,
)

test(
  'filtered page and total retain the same record policy membership during an update',
  () =>
    customScenario([notices], async ({ services: { api }, sql }) => {
      for (const [name, owner] of [
        ['A', 'mine'],
        ['B', 'mine'],
        ['C', 'private'],
        ['X', 'mine'],
      ]) {
        await api.create({ model, data: { name, owner } })
      }
      const read = () =>
        api.find({
          model,
          pagination: { page: 2, limit: 1, total: true },
          sort: ['name'],
          where: { name: { in: ['A', 'B', 'C'] } },
          context: { actor: { type: 'user', id: 'reviewer' } },
        })
      const page = await betweenCountAndPage(
        read,
        () => sql`UPDATE notices SET owner='private' WHERE name='B'`,
      )
      expect(page).toMatchObject({ pagination: { total: { items: 2, pages: 2 } }, results: [{ name: 'B' }] })
      expect(await read()).toMatchObject({ pagination: { total: { items: 1, pages: 1 } }, results: [] })
    }),
  30000,
)

test(
  'transaction lists see pending changes without a new transaction or savepoint',
  () =>
    customScenario([notices], async ({ services: { api }, sql }) => {
      await expect(
        api.transaction(async (tx) => {
          const row = await tx.create({ model, data: { name: 'Pending' } })
          expect(await sql`SELECT id FROM notices`).toEqual([])
          const spy = vi.spyOn(Client.prototype, 'query')
          try {
            expect(await tx.find({ model, pagination: { total: true } })).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ id: row.id }] })
            expect(await tx.findOne({ model })).toMatchObject({ id: row.id })
            // The root service also resolves the active ORM transaction.
            expect(await api.find({ model, pagination: { total: true } })).toMatchObject({
              pagination: { total: { items: 1 } },
              results: [{ id: row.id }],
            })
            const statements = spy.mock.calls.map(([q]) => (typeof q === 'string' ? q : q.text))
            expect(
              statements.some((s) => /^(begin|start transaction|savepoint|commit)/i.test(s.trim())),
            ).toBe(false)
            expect(new Set(spy.mock.contexts.map((c) => c.processID)).size).toBe(1)
          } finally {
            spy.mockRestore()
          }
          throw Error('abort snapshot fixture')
        }),
      ).rejects.toThrow('abort snapshot fixture')
      await expect(api.find({ model, sort: ['missing'] })).rejects.toMatchObject({
        code: 'QUERY_VALIDATION_ERROR',
      })
      expect(await api.find({ model, pagination: { total: true } })).toMatchObject({ pagination: { total: { items: 0 } }, results: [] })
    }),
  30000,
)

test(
  'Dashboard lists return coherent pages around concurrent inserts',
  () =>
    customScenario([notices], async ({ services: { api }, dashboard, sql }) => {
      const client = await dashboard()
      await api.create({ model, data: { name: 'A' } })
      const list = () => client.listDocuments(model, { pagination: { page: 1, limit: 10, total: true } })
      const first = await betweenCountAndPage(
        list,
        () => sql`INSERT INTO notices(id,name) VALUES (${createDocumentId(model)},'B')`,
      )
      expect([first.pagination.total.items, first.results.length]).toEqual([1, 1])
      expect((await list()).pagination.total.items).toBe(2)
    }),
  30000,
)

test(
  'Management lists keep their total and items together across a commit',
  () =>
    customScenario([notices], async ({ services: { api }, request, sql }) => {
      for (const name of ['A', 'B']) await api.create({ model, data: { name } })
      const management = () => request('models/notices/documents?pagination=' + encodeURIComponent(JSON.stringify({ page: 1, limit: 10, total: true })))
      const next = await betweenCountAndPage(
        management,
        () => sql`INSERT INTO notices(id,name) VALUES (${createDocumentId(model)},'C')`,
      )
      expect([next.pagination.total.items, next.results.length]).toEqual([2, 2])
      const fresh = await management()
      expect([fresh.pagination.total.items, fresh.results.length]).toEqual([3, 3])
    }),
  30000,
)

const stories = Model({
  name: 'stories',
  localization: 'field',
  lifecycle: { drafts: true, revisions: true },
  schema: {
    title: text({ required: false, localized: true }),
    links: reference(model, { required: false, many: true, localized: true }),
  },
})

test(
  'localized working pages keep ordered references and lifecycle metadata in the same snapshot',
  () =>
    customScenario([notices, stories], async ({ services: { api }, url }) => {
      const peer = await createAppServices({
        models: [notices, stories],
        database: postgres({ url }),
      })
      try {
        const a = await api.create({ model, data: { name: 'A' } })
        const b = await api.create({ model, data: { name: 'B' } })
        const en = { model: 'stories', locale: 'en' }
        const initial = await api.create({ ...en, data: { title: 'Initial', links: [a.id, b.id] } })
        const key = { ...en, id: initial.id }
        const live = await api.publish({
          ...key,
          expectedVersion: initial.version,
          includeShared: true,
        })
        const read = () => api.find({ ...en, pagination: { total: true }, stage: 'draft' })
        const page = await betweenCountAndPage(read, () =>
          peer.api.update({
            ...key,
            expectedVersion: live.version,
            data: { title: 'Edited', links: [b.id, a.id] },
          }),
        )
        expect(page).toMatchObject({
          pagination: { total: { items: 1 } },
          results: [{ title: 'Initial', version: live.version, links: [a.id, b.id] }],
        })
        expect(await read()).toMatchObject({
          pagination: { total: { items: 1 } },
          results: [{ title: 'Edited', version: live.version + 1, links: [b.id, a.id] }],
        })
        expect(await api.find({ ...en, pagination: { total: true }, stage: 'published' })).toMatchObject({
          pagination: { total: { items: 1 } },
          results: [{ title: 'Initial', links: [a.id, b.id] }],
        })
        expect(await api.find({ ...en, pagination: { total: true }, locale: 'pl' })).toMatchObject({ pagination: { total: { items: 0 } }, results: [] })
      } finally {
        await peer.close()
      }
    }),
  30000,
)

test(
  'a filtered first page uses the counted snapshot when an update removes a filter match',
  () =>
    customScenario([notices], async ({ services: { api }, sql }) => {
      for (const name of ['A', 'B']) await api.create({ model, data: { name, owner: 'mine' } })
      const read = () =>
        api.find({ model, pagination: { limit: 1, total: true }, sort: ['name'], where: { owner: { eq: 'mine' } } })
      const first = await betweenCountAndPage(
        read,
        () => sql`UPDATE notices SET owner='other' WHERE name='A'`,
      )
      expect(first).toMatchObject({ pagination: { total: { items: 2, pages: 2 } }, results: [{ name: 'A' }] })
      expect(await read()).toMatchObject({ pagination: { total: { items: 1, pages: 1 } }, results: [{ name: 'B' }] })
    }),
  30000,
)
