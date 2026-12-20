import { test, expect } from 'vite-plus/test'
import { writeFile } from 'node:fs/promises'
import { withDatabase } from '../../../tooling/testing/postgres/support.js'
import { createOrm, databaseOf, sql } from '../src/database/postgres/orm/index.js'
import { databaseWindow } from '../src/database/postgres/pagination.js'
import { normalizePagination } from '../../modules/content/pagination.js'

test.skipIf(!process.env.AONIDA_PAGINATION_PROFILE)('measure pagination statements and plans', async () => {
  await withDatabase(async url => {
    const orm = await createOrm({ url })
    const db = databaseOf(orm.em.fork())
    try {
      await db.execute(sql`CREATE TABLE catalog (id bigint PRIMARY KEY, priority integer, title text)`)
      await db.execute(sql`INSERT INTO catalog SELECT n, CASE WHEN n%7 <> 0 THEN n%5 END, 'Product ' || n FROM generate_series(1,100000) n`)
      await db.execute(sql`ANALYZE catalog`)
      const secret = crypto.randomUUID()
      const statements = []
      const executor = { execute(query) { statements.push(query); return db.execute(query) } }
      const id = { expression: sql`id`, direction: 'asc', nullable: false }
      const measure = async (label, run) => {
        let page
        const elapsed = []
        for (let i=0; i<10; i++) {
          statements.length = 0
          const start = performance.now()
          page = await run()
          elapsed.push(performance.now()-start)
        }
        const plans = []
        for (const statement of statements) plans.push(await db.execute(sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`))
        const median = elapsed.slice(1).sort((a,b) => a-b)[4]
        console.info('pagination-profile', label, statements.length, median.toFixed(3))
        await writeFile(process.env.AONIDA_PAGINATION_PROFILE + '/' + label + '.json',JSON.stringify({ elapsed, median, plans }, null, 2))
        return page
      }
      const read = (pagination, order = [id]) => databaseWindow(executor, {
        secret, binding: { operation: 'profile' }, plan: normalizePagination(pagination),
        select: sql`id, title`, from: sql`FROM catalog WHERE true`, order,
      })
      const cursor = { mode: 'cursor', limit: 20 }
      await measure('legacy', async () => {
        await executor.execute(sql`SELECT count(*) FROM catalog`)
        return executor.execute(sql`SELECT id, title FROM catalog ORDER BY id LIMIT 20 OFFSET 0`)
      })
      await measure('page', () => read(true))
      await measure('total', () => read({ total: true }))
      const first = await measure('first', () => read(cursor))
      await measure('second', () => read({ ...cursor, after: first.pagination.nav.cursors.next }))
      await measure('offset', () => read({ page: 4501 }))
      const anchor = await databaseWindow(executor, {
        secret, binding: { operation: 'profile' }, plan: normalizePagination(cursor), select: sql`id`,
        from: sql`FROM catalog WHERE id > 89980`, order: [id],
      })
      const deep = await measure('deep', () => read({ ...cursor, after: anchor.pagination.nav.cursors.next }))
      expect(Number(deep.rows[0].id)).toBe(90001)
      const prev = await measure('backward', () => read({ ...cursor, before: deep.pagination.nav.cursors.prev }))
      expect(Number(prev.rows[0].id)).toBe(89981)
      await measure('nullable', () => read(cursor, [{ expression: sql`priority`, direction: 'desc', nulls: 'last' }, id]))
    } finally { await orm.close() }
  })
}, 60000)
