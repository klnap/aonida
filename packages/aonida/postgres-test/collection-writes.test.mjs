import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { Model, number, text } from '../src/models/declarations.js'
import { OperationError } from 'aonida/errors'
const model = 'cards'
// Exercise the migration-only rank field on a legacy collection.
const cards = {
  ...Model({
    name: model,
    localization: 'none',
    lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: false }), position: number({ required: false }) },
  }),
  manualOrderField: 'position',
}
const order = '/api/admin/models/cards/order'
const changes = 'models/cards/collection-changes/'
async function create(api, ranks = [10, 20, 30]) {
  const rows = []
  for (const [index, position] of ranks.entries())
    rows.push(await api.create({ model, data: { title: 'Card ' + index, position } }))
  return rows
}
function swap(a, b) {
  return { first: a.id, second: b.id, firstVersion: a.version, secondVersion: b.version }
}
async function state(api) {
  return (await api.find({ model, sort: ['position'] })).results.map(
    ({ id, position, version, title }) => ({ id, position, version, title }),
  )
}
test(
  'manual ranking rejects stale second writes atomically and swaps only adjacent drafts',
  () =>
    customScenario([cards], async ({ services: { api }, request }) => {
      const [a, b, c] = await create(api)
      const original = await state(api)
      await request(order, 'POST', swap(a, a), 400)
      await request(order, 'POST', swap(a, c), 409)
      const [first, second] = [a, b].sort((x, y) => x.id.localeCompare(y.id))
      await request(
        order,
        'POST',
        { ...swap(first, second), secondVersion: second.version + 1 },
        409,
      )
      expect(await state(api)).toEqual(original)
      expect(await request(order, 'POST', swap(a, b))).toEqual({ ok: true })
      const expected = [
        { ...original[1], position: 10, version: b.version + 1 },
        { ...original[0], position: 20, version: a.version + 1 },
        original[2],
      ]
      expect(await state(api)).toEqual(expected)
      await request(order, 'POST', swap(a, b), 409)
      expect(await state(api)).toEqual(expected)
    }),
  60000,
)

test(
  'ambiguous ranks cannot be repaired through a partial swap or bulk overwrite',
  () =>
    customScenario([cards], async ({ services: { api }, request }) => {
      const [a, b, c] = await create(api, [10, 20, 20])
      const original = await state(api)
      await request(order, 'POST', swap(b, c), 400)
      await request(
        changes + 'preview',
        'POST',
        { ids: [a.id, b.id], change: { kind: 'set', field: 'position', value: 1 } },
        400,
      )
      expect(await state(api)).toEqual(original)
    }),
  60000,
)

test('reviewed collection writes report partial rollback and retry only outstanding work', async () => {
  let blocked
  const hook = {
    model,
    afterUpdate({ id }) {
      if (id === blocked)
        throw new OperationError('INVALID_OPERATION', 'Editorial review required.')
    },
  }
  await customScenario(
    [cards],
    async ({ services: { api }, request }) => {
      const [a, b, c] = await create(api)
      blocked = b.id
      const original = await state(api)
      const ids = [a.id, b.id, c.id]
      const change = { kind: 'set', field: 'title', value: 'Approved' }
      const preview = () => request(changes + 'preview', 'POST', { ids, change })
      const execute = (token, status = 200, patch = {}) =>
        request(changes + 'execute', 'POST', { ids, change, token, ...patch }, status)
      const review = await preview()
      expect(review.records.map((row) => row.status)).toEqual(['ready', 'ready', 'ready'])
      await execute(review.token, 409, { change: { ...change, value: 'Unreviewed' } })
      await execute(review.token, 409, { ids: [b.id, a.id, c.id] })
      expect(await state(api)).toEqual(original)
      const result = await execute(review.token)
      expect(result.records.map((row) => row.status)).toEqual(['completed', 'failed', 'completed'])
      const partial = await state(api)
      expect(partial[1]).toEqual(original[1])
      for (const index of [0, 2])
        expect(partial[index]).toEqual({
          ...original[index],
          title: 'Approved',
          version: original[index].version + 1,
        })
      blocked = undefined
      await execute(review.token, 409)
      expect(await state(api)).toEqual(partial)
      const retry = await preview()
      expect(retry.records.map((row) => row.status)).toEqual(['unchanged', 'ready', 'unchanged'])
      expect((await execute(retry.token)).records.map((row) => row.status)).toEqual([
        'unchanged',
        'completed',
        'unchanged',
      ])
      expect(await state(api)).toEqual(
        original.map((row) => ({ ...row, title: 'Approved', version: row.version + 1 })),
      )
    },
    [{ name: 'review', hooks: [hook] }],
  )
}, 60000)
