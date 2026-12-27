import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
import {
  Model,
  text,
  number,
  decimal,
  bigInteger,
  array,
  group,
  boolean,
} from '../src/models/declarations.js'

const content = { public: true }
const model = 'shipments'
const shipments = Model({
  name: model,
  localization: 'none',
  content,
  schema: {
    label: text({
      required: false,
      content: {
        ...content,
        sort: true,
        filter: ['equals', 'notEquals', 'in', 'startsWith', 'contains', 'endsWith'],
      },
    }),
    priority: number({
      required: false,
      content: {
        ...content,
        sort: true,
        filter: ['gt', 'gte', 'lt', 'lte', 'exists', 'in', 'equals', 'notEquals'],
      },
    }),
    items: array({
      required: false,
      content: { ...content, filter: ['exists'] },
      fields: {
        quantity: number({ required: false, content: { ...content, filter: ['gt', 'lte'] } }),
        confirmed: boolean({ required: false, content: { ...content, filter: ['equals'] } }),
        destination: group({
          required: false,
          content: { ...content, filter: ['exists'] },
          fields: { city: text({ required: false, content: { ...content, filter: ['equals'] } }), contact: text({ required: false }) },
        }),
      },
    }),
  },
})
const setup = (exercise) =>
  scenario(
    async ({ services: { api, content } }) => {
      const add = (label, priority, items = []) =>
        api.create({ model, data: { label, priority, items } })
      const line = (quantity, confirmed, city) => ({
        quantity,
        confirmed,
        destination: { city, contact: 'private' },
      })
      const a = await add('alpha%', 2, [line(12, false, 'Paris'), line(2, true, 'Lima')])
      const b = await add('beta%', 2, [line(16, true, 'Lima')])
      const c = await add('gamma', -1)
      const d = await add('delta', null, [line(1, false, 'Paris')])
      const e = await add('empty', null)
      const query = (options) =>
        content.query({ operation: 'find', model, select: { id: true }, ...options })
      await exercise({
        a: a.id,
        b: b.id,
        c: c.id,
        d: d.id,
        e: e.id,
        query,
        remove: id => api.delete({ model, id, expectedVersion: 1 }),
        count: (where) => content.query({ operation: 'count', model, where }),
      })
    },
    [],
    undefined,
    undefined,
    undefined,
    { models: [shipments], contentAPI: { cursorSecret: crypto.randomUUID() } },
  )

test(
  'public cursors cross tied and null keys in both directions and reject changed query bindings',
  () =>
    setup(async ({ a, b, c, d, e, query }) => {
      for (const [sort, expected] of [
        ['priority', [c, ...[a, b].sort(), ...[d, e].sort()]],
        ['-priority', [...[a, b].sort(), c, ...[d, e].sort()]],
      ]) {
        let after
        for (const [index, id] of expected.entries()) {
          const pagination = { mode: 'cursor', limit: 1, ...(after ? { after } : {}) }
          const result = await query({ sort, pagination })
          expect(result.results).toEqual([{ id }])
          expect(result.pagination.nav.has.next).toBe(index < 4)
          after = result.pagination.nav.cursors.next
          if (index === 0) {
            const next = { mode: 'cursor', after, limit: 2 }
            for (const invalid of [
              { sort: 'label', pagination: next },
              { sort, where: { priority: { exists: true } }, pagination: next },
              { sort, pagination: { ...next, after: after + 'x' } },
            ])
              await expect(query(invalid)).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
          }
        }
        expect(after).toBeFalsy()
      }
    }),
  60000,
)

test(
  'public count and result sets agree on quantifiers, identity, nulls and literal wildcard text',
  () =>
    setup(async ({ a, b, c, d, e, query, count }) => {
      const high = { quantity: { gt: 10 } }
      const confirmed = { confirmed: { equals: true } }
      for (const [where, ids] of [
        [{ items: { some: { and: [high, confirmed] } } }, [b]],
        [{ and: [{ items: { some: high } }, { items: { some: confirmed } }] }, [a, b]],
        [{ items: { every: confirmed } }, [b, c, e]],
        [{ items: { none: { destination: { city: { equals: 'Paris' } } } } }, [b, c, e]],
        [{ not: { items: { some: high } } }, [c, d, e]],
        [{ or: [{ id: { equals: c } }, { id: { in: [e, b] } }] }, [b, c, e]],
        [{ priority: { in: [2, null] } }, [a, b, d, e]],
        [{ priority: { notEquals: null } }, [a, b, c]],
        [{ priority: { equals: null } }, [d, e]],
        [{ priority: { gte: -1, lt: 2 } }, [c]],
        [{ label: { contains: '%' } }, [a, b]],
        [{ label: { startsWith: 'a', endsWith: '%' } }, [a]],
      ]) {
        const result = await query({ where })
        expect(result.results.map((item) => item.id).sort(), JSON.stringify(where)).toEqual(
          ids.sort(),
        )
        expect(await count(where)).toBe(ids.length)
      }
      const select = { items: { $limit: 1, quantity: true, destination: { city: true } } }
      expect((await query({ where: { id: { equals: a } }, select })).results).toEqual([
        { items: [{ quantity: 12, destination: { city: 'Paris' } }] },
      ])
      await expect(
        query({ select: { items: { destination: { contact: true } } } }),
      ).rejects.toThrow()
      await expect(
        count({ items: { some: { destination: { contact: { equals: 'private' } } } } }),
      ).rejects.toThrow()
    }),
  60000,
)

test('public cursors navigate backward to the nearest preceding page', () =>
  setup(async ({ a, b, c, d, e, query, remove }) => {
    const first = await query({ sort: 'label', pagination: { mode: 'cursor', limit: 2 } })
    const second = await query({ sort: 'label', pagination: { mode: 'cursor', limit: 2, after: first.pagination.nav.cursors.next } })
    expect(second.results.map((item) => item.id)).toEqual([d, e])
    expect(second.pagination.nav.has.prev).toBe(true)
    const previous = await query({ sort: 'label', pagination: { mode: 'cursor', limit: 2, before: second.pagination.nav.cursors.prev } })
    expect(previous.results.map((item) => item.id)).toEqual([a, b])
    expect(previous.pagination.nav.has.next).toBe(true)
    await remove(c)
    const empty = await query({ sort: 'label', pagination: { mode: 'cursor', after: second.pagination.nav.cursors.next } })
    expect(empty.results).toEqual([])
    expect(empty.pagination.nav.has).toEqual({ prev: true, next: false })
    const back = await query({ sort: 'label', pagination: { mode: 'cursor', before: empty.pagination.nav.cursors.prev, limit: 3 } })
    expect(back.results.map(row => row.id)).toEqual([b, d, e])
  }),
  60000,
)

test('exact numeric cursors neither repeat nor skip adjacent values beyond double precision', () => {
  const model = 'readings'
  const sortable = { content: { public: true, sort: true } }
  const readings = Model({
    name: model,
    localization: 'none',
    content,
    schema: {
      serial: bigInteger(sortable),
      value: decimal({ required: false, ...sortable, precision: 28, scale: 18 }),
    },
  })
  return scenario(
    async ({ services: { api, content } }) => {
      const expected = []
      for (const [serial, value] of [
        ['9007199254740993', '1.000000000000000001'],
        ['9007199254740994', '1.000000000000000002'],
        ['9007199254740995', '1.000000000000000003'],
      ]) {
        const row = await api.create({ model, data: { serial, value } })
        expected.push({ id: row.id, serial, value })
      }
      for (const sort of ['serial', 'value', '-serial', '-value']) {
        const base = {
          operation: 'find',
          model,
          sort,
          select: { id: true, serial: true, value: true },
        }
        const order = sort.startsWith('-') ? [...expected].reverse() : expected
        expect((await content.query(base)).results).toEqual(order)
        let after
        for (const [index, row] of order.entries()) {
          const page = await content.query({
            ...base,
            pagination: { mode: 'cursor', limit: 1, ...(after ? { after } : {}) },
          })
          expect(page.results, sort + ' page ' + (index + 1)).toEqual([row])
          expect(page.pagination.nav.has.next).toBe(index < 2)
          after = page.pagination.nav.cursors.next
        }
      }
    },
    [],
    undefined,
    undefined,
    undefined,
    { models: [readings], contentAPI: { cursorSecret: crypto.randomUUID() } },
  )
}, 60000)
