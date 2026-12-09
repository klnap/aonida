import { describe, expect, test } from 'bun:test'
import { createRedirectAPI } from '../../backend/src/redirects.js'
import { createOrm, databaseOf } from '../src/orm/index.js'
import { postgresRedirects } from '../src/redirects.js'
import { redirectsSchemaStatements } from '../src/redirects-schema.js'
import { withDatabase } from './support.js'

describe('PostgreSQL Redirects persistence', () => {
  test('enforces source uniqueness and serializes opposing graph writes in real transactions', async () => {
    await withDatabase(async (url, raw) => {
      for (const statement of redirectsSchemaStatements) await raw.unsafe(statement)
      const orm = await createOrm({ url, maxConnections: 4 })
      try {
        const root = databaseOf(orm.em.fork())
        const api = createRedirectAPI({
          redirects: postgresRedirects(root),
          transaction: callback => root.transaction(tx => callback({ redirects: postgresRedirects(tx) })),
        }, true)!
        const outcomes = await Promise.allSettled([
          api.create({ sourcePath: '/race-a', destinationPath: '/race-b', statusCode: 301, enabled: true }),
          api.create({ sourcePath: '/race-b', destinationPath: '/race-a', statusCode: 301, enabled: true }),
        ])
        expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
        expect(outcomes.filter(item => item.status === 'rejected')).toHaveLength(1)
        const rows = await api.list({ page: 1, limit: 10 })
        expect(rows.total).toBe(1)
        const duplicate = rows.items[0]!
        await raw.unsafe('UPDATE public.cms_redirect_rule SET enabled = false WHERE id = $1', [duplicate.id])
        await expect(api.create({ sourcePath: duplicate.sourcePath, destinationPath: '/other', statusCode: 302, enabled: true })).rejects.toThrow()
        expect(await api.resolve(duplicate.sourcePath)).toBeNull()
        await raw.unsafe('SET enable_seqscan = off')
        const plan = await raw.unsafe('EXPLAIN (FORMAT JSON) SELECT destination_path, status_code FROM public.cms_redirect_rule WHERE source_path = $1 AND enabled = true', [duplicate.sourcePath])
        expect(JSON.stringify(plan)).toContain('cms_redirect_source_unique')
      } finally { await orm.close() }
    })
  })

  test('a failed transaction rolls back its redirect write', async () => {
    await withDatabase(async (url, raw) => {
      for (const statement of redirectsSchemaStatements) await raw.unsafe(statement)
      const orm = await createOrm({ url })
      try {
        const db = databaseOf(orm.em.fork())
        await expect(db.transaction(async tx => {
          await postgresRedirects(tx).create({ sourcePath: '/temporary', destinationPath: '/target', statusCode: 301, enabled: true, origin: 'manual' })
          throw new Error('force rollback')
        })).rejects.toThrow('force rollback')
        expect((await raw.unsafe('SELECT count(*)::int AS n FROM public.cms_redirect_rule'))[0]!.n).toBe(0)
      } finally { await orm.close() }
    })
  })
})
