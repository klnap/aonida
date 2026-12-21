import { describe, expect, test } from 'vite-plus/test'
import { createRedirectAPI, persistAutomaticRedirect } from "../../modules/redirects/redirects.js"
import { createOrm, databaseOf } from '../src/database/postgres/orm/index.js'
import { postgresRedirects } from "../../modules/redirects/postgres/redirects.js"
import { DEFAULT_REDIRECT_SCOPE_ID, redirectsSchemaStatements, redirectsScopeUpgradeStatements } from "../../modules/redirects/postgres/redirects-schema.js"
import { withDatabase } from '../../../tooling/testing/postgres/support.js'

describe('PostgreSQL Redirects persistence', () => {
  test('a peer committing after the scope read wins over a stale conditional write', async () => {
    await withDatabase(async (url, raw) => {
      for (const statement of redirectsSchemaStatements) await raw.unsafe(statement)
      const orm = await createOrm({ url, maxConnections: 4 })
      try {
        const root = databaseOf(orm.em.fork())
        const peer = postgresRedirects(databaseOf(orm.em.fork()))
        const original = await peer.createScope({ key: 'library', name: 'Books' })
        const api = createRedirectAPI({
          transaction: callback => root.transaction(tx => {
            const store = postgresRedirects(tx)
            return callback({ redirects: {
              ...store,
              async findScopeById(id) {
                const snapshot = await store.findScopeById(id)
                // Interleave a real second connection between the read and the guarded UPDATE.
                await peer.updateScope(id, { name: 'Peer' }, original.updatedAt)
                return snapshot
              },
            } })
          }),
        }, true)!
        await expect(api.scopes.update(original.id, {
          name: 'Stale', expectedUpdatedAt: original.updatedAt,
        })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
        const saved = await peer.findScopeById(original.id)
        expect(saved?.name).toBe('Peer')
        expect(saved?.updatedAt).not.toBe(original.updatedAt)
      } finally { await orm.close(true) }
    })
  })

  test('enforces source uniqueness and serializes opposing graph writes in real transactions', async () => {
    await withDatabase(async (url, raw) => {
      for (const statement of redirectsSchemaStatements) await raw.unsafe(statement)
      const orm = await createOrm({ url, maxConnections: 4 })
      const peerOrm = await createOrm({ url, maxConnections: 2 })
      try {
        const root = databaseOf(orm.em.fork())
        const api = createRedirectAPI({
          redirects: postgresRedirects(root),
          transaction: callback => root.transaction(tx => callback({ redirects: postgresRedirects(tx) })),
        }, true)!
        const guideScope = await api.scopes.create({ key: 'guide', name: 'Guide' })
        await api.create({ scopeKey: 'guide', sourcePath: '/new', destinationPath: '/old', statusCode: 301, enabled: true })
        const websiteRule = await api.create({ scopeKey: 'default', sourcePath: '/same', destinationPath: '/website', statusCode: 301, enabled: true })
        await api.create({ scopeKey: 'guide', sourcePath: '/same', destinationPath: '/guide', statusCode: 302, enabled: true })
        expect(await api.resolve({ scope: 'default', path: '/same' })).toEqual({ destinationPath: '/website', statusCode: 301 })
        expect(await api.resolve({ scope: 'guide', path: '/same' })).toEqual({ destinationPath: '/guide', statusCode: 302 })
        await raw.unsafe('UPDATE public.cms_redirect_rule SET enabled = false WHERE id = $1::uuid', [websiteRule.id])
        await expect(raw.unsafe(`INSERT INTO public.cms_redirect_rule (id, scope_id, source_path, destination_path, status_code, enabled, origin)
          VALUES ($1::uuid, $2::uuid, $3, '/duplicate', 301, true, 'manual')`, [crypto.randomUUID(), DEFAULT_REDIRECT_SCOPE_ID, '/same'])).rejects.toThrow()
        expect(await api.resolve({ scope: 'default', path: '/same' })).toBeNull()
        expect(await api.resolve({ scope: 'guide', path: '/same' })).toEqual({ destinationPath: '/guide', statusCode: 302 })
        await expect(root.transaction(async tx => {
          const scoped = postgresRedirects(tx)
          await persistAutomaticRedirect(scoped, DEFAULT_REDIRECT_SCOPE_ID, '/old', '/new')
          await persistAutomaticRedirect(scoped, guideScope.id, '/old', '/new')
        })).rejects.toThrow(/cycle/i)
        expect(await api.resolve('/old')).toBeNull()
        const outcomes = await Promise.allSettled([
          api.create({ sourcePath: '/race-a', destinationPath: '/race-b', statusCode: 301, enabled: true }),
          databaseOf(peerOrm.em.fork()).transaction(tx => persistAutomaticRedirect(postgresRedirects(tx), DEFAULT_REDIRECT_SCOPE_ID, '/race-b', '/race-a')),
        ])
        expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
        expect(outcomes.filter(item => item.status === 'rejected')).toHaveLength(1)
        const guide = guideScope
        await api.create({ scopeKey: 'guide', sourcePath: '/race-a', destinationPath: '/guide-start', statusCode: 302, enabled: true })
        expect(await api.resolve({ scope: 'guide', path: '/race-a' })).toEqual({ destinationPath: '/guide-start', statusCode: 302 })
        expect(guide.key).toBe('guide')
        const rows = await api.list({ pagination: { mode: 'page', page: 1, limit: 10, total: true } })
        expect(rows.pagination).toMatchObject({ total: { items: 5 } })
        expect(rows.results).toHaveLength(5)
        const duplicate = rows.results.find(row => row.scopeKey === 'default')!
        await raw.unsafe('UPDATE public.cms_redirect_rule SET enabled = false WHERE id = $1', [duplicate.id])
        await expect(api.create({ sourcePath: duplicate.sourcePath, destinationPath: '/other', statusCode: 302, enabled: true })).rejects.toThrow()
        expect(await api.resolve(duplicate.sourcePath)).toBeNull()
        await raw.unsafe(`INSERT INTO public.cms_redirect_rule (id, scope_id, source_path, destination_path, status_code, enabled, origin)
          SELECT gen_random_uuid(), $1::uuid, '/plan-' || n, '/target', 301, true, 'manual' FROM generate_series(1, 10000) AS n`, [DEFAULT_REDIRECT_SCOPE_ID])
        await raw.unsafe('ANALYZE public.cms_redirect_rule')
        const plan = await raw.unsafe(`EXPLAIN (FORMAT JSON) SELECT r.destination_path, r.status_code FROM public.cms_redirect_scope s
          LEFT JOIN public.cms_redirect_rule r ON r.scope_id = s.id AND r.source_path = $1 AND r.enabled = true
          WHERE s.key = 'default' LIMIT 1`, [duplicate.sourcePath])
        expect(JSON.stringify(plan)).toContain('cms_redirect_scope_source_unique')
        await expect(api.scopes.delete(guideScope.id)).rejects.toThrow(/still contains rules/i)
      } finally { await peerOrm.close(); await orm.close() }
    })
  })

  test('a failed transaction rolls back its redirect write', async () => {
    await withDatabase(async (url, raw) => {
      for (const statement of redirectsSchemaStatements) await raw.unsafe(statement)
      const orm = await createOrm({ url })
      try {
        const db = databaseOf(orm.em.fork())
        await expect(db.transaction(async tx => {
          await postgresRedirects(tx).create({ scopeId: DEFAULT_REDIRECT_SCOPE_ID, sourcePath: '/temporary', destinationPath: '/target', statusCode: 301, enabled: true, origin: 'manual' })
          throw new Error('force rollback')
        })).rejects.toThrow('force rollback')
        expect((await raw.unsafe('SELECT count(*)::int AS n FROM public.cms_redirect_rule'))[0]!.n).toBe(0)
      } finally { await orm.close() }
    })
  })

  test('upgrades every legacy rule into the deterministic default scope without changing its identity or paths', async () => {
    await withDatabase(async (_url, raw) => {
      await raw.unsafe(`CREATE TABLE public.cms_redirect_rule (
        id uuid PRIMARY KEY, source_path text NOT NULL, destination_path text NOT NULL, status_code smallint NOT NULL,
        enabled boolean NOT NULL, origin text NOT NULL, notes text, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
        CONSTRAINT cms_redirect_source_unique UNIQUE (source_path))`)
      const id = crypto.randomUUID()
      await raw.unsafe('INSERT INTO public.cms_redirect_rule VALUES ($1::uuid, $2, $3, 301, true, $4, null, now(), now())', [id, '/old', '/new?b=2&a=1', 'automatic'])
      for (const statement of redirectsScopeUpgradeStatements) await raw.unsafe(statement)
      const [row] = await raw.unsafe('SELECT id::text, scope_id::text, source_path, destination_path FROM public.cms_redirect_rule')
      expect(row).toEqual({ id, scope_id: DEFAULT_REDIRECT_SCOPE_ID, source_path: '/old', destination_path: '/new?b=2&a=1' })
      const [scope] = await raw.unsafe("SELECT key, name FROM public.cms_redirect_scope WHERE id = $1::uuid", [DEFAULT_REDIRECT_SCOPE_ID])
      expect(scope).toEqual({ key: 'default', name: 'Default' })
    })
  })
})
