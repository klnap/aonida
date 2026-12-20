import { test, expect } from 'vite-plus/test'
import { withDatabase } from '../../../tooling/testing/postgres/support.js'
import { createOrm, databaseOf, sql } from '../src/database/postgres/orm/index.js'
import { databaseWindow } from '../src/database/postgres/pagination.js'
import { normalizePagination } from '../../modules/content/pagination.js'

test('PostgreSQL uses lossless keysets in both directions and checks current membership', async () => {
  await withDatabase(async url => {
    const orm = await createOrm({ url })
    const db = databaseOf(orm.em.fork())
    try {
      await db.execute(sql`CREATE TABLE sample AS SELECT n AS id,
        CASE WHEN n%3=0 THEN NULL ELSE n%2 END AS priority,
        CASE WHEN n%4=0 THEN NULL ELSE (9007199254740992::bigint+n%5) END AS large,
        1234567890.000000000000000001::numeric + (n%7)*0.000000000000000001 AS price,
        '2025-03-01 02:03:04.123400+02'::timestamptz + n * interval '1 microsecond' AS at,
        true AS visible FROM generate_series(1,37) n`)
      const secret = crypto.randomUUID()
      const queries = []
      const executor = { execute(query) {
        queries.push(query.compile(orm.em.getKysely()).sql)
        return db.execute(query)
      } }
      const read = (pagination, order, scope = 'reader') => databaseWindow(executor, {
        secret, binding: { scope, order: order.map(o => [o.direction, o.nulls]) },
        plan: normalizePagination(pagination, { maxUnpaginatedItems: 37 }),
        select: sql`id`, from: sql`FROM sample WHERE visible`, order,
      })
      const key = (name, direction = 'asc', nulls = 'last') => ({ expression: sql.identifier(name), direction, nulls })
      const id = [key('id')]
      const ids = page => page.rows.map(row => row.id)
      for (const direction of ['asc', 'desc']) for (const nulls of ['first', 'last']) {
        const order = [key('priority', direction, nulls), key('large', 'desc', 'first'), key('price'), key('at', 'desc'), ...id]
        const reference = ids(await read(false, order))
        expect(reference).toHaveLength(37)
        queries.length = 0
        let current = await read({ mode: 'cursor', limit: 4, total: true }, order)
        const forward = [...ids(current)]
        expect(current.pagination.total).toEqual({ items: 37 })
        expect(Object.keys(current.rows[0])).toEqual(['id'])
        while (current.pagination.nav.has.next) {
          current = await read({ mode: 'cursor', after: current.pagination.nav.cursors.next, limit: 4 }, order)
          forward.push(...ids(current))
          expect(forward.length).toBeLessThanOrEqual(37)
        }
        expect(forward).toEqual(reference)
        const backward = [...ids(current)]
        while (current.pagination.nav.has.prev) {
          current = await read({ mode: 'cursor', before: current.pagination.nav.cursors.prev, limit: 4 }, order)
          backward.unshift(...ids(current))
          expect(backward.length).toBeLessThanOrEqual(37)
        }
        expect(backward).toEqual(reference)
        expect(queries.filter(q => /count\(/i.test(q))).toHaveLength(1)
        expect(queries.some(q => /offset/i.test(q))).toBe(false)
      }
      for (const total of [true, false]) {
        for (const page of [5, 6, 90]) {
          const result = await read({ page, limit: 10, total }, id)
          expect(result.pagination.nav.pages).toEqual({ prev: page === 5 ? 4 : null, next: null })
        }
      }
      const after = (await read({ mode: 'cursor', limit: 5 }, id)).pagination.nav.cursors.next
      const request = { mode: 'cursor', limit: 3, after, total: true }
      await expect(read(request, id, 'another')).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
      await expect(read({ ...request, after: after + '0' }, id)).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
      await db.execute(sql`DELETE FROM sample WHERE id <= 5`)
      const following = await read(request, id)
      expect(ids(following)).toEqual([6,7,8])
      expect(following.pagination.nav.has.prev).toBe(false)
      expect(following.pagination.total.items).toBe(32)
      const next = following.pagination.nav.cursors.next
      await db.execute(sql`UPDATE sample SET visible=false WHERE id>8`)
      const empty = await read({ mode: 'cursor', after: next }, id)
      expect(empty.rows).toEqual([])
      expect(empty.pagination.nav.has).toEqual({ prev: true, next: false })
      expect(ids(await read({ mode: 'cursor', before: empty.pagination.nav.cursors.prev }, id))).toEqual([6,7,8])
      await db.execute(sql`INSERT INTO sample (id,visible) SELECT n,true FROM generate_series(38,72) n`)
      await expect(read(false, id)).rejects.toMatchObject({ code: 'UNPAGINATED_RESULT_LIMIT_EXCEEDED' })
      let cursor
      const processed = []
      do {
        const batch = await read({ mode: 'cursor', after: cursor, limit: 7 }, id)
        processed.push(...ids(batch))
        await db.execute(sql`UPDATE sample SET visible=false WHERE id <= ${processed.at(-1)}`)
        cursor = batch.pagination.nav.cursors.next
      } while (cursor)
      expect(new Set(processed).size).toBe(38)
      expect((await read(false, id)).rows).toEqual([])
    } finally { await orm.close() }
  })
}, 30000)
