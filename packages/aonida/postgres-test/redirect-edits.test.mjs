import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
import { redirectsModule } from '../../modules/redirects/module.js'

test(
  'redirect scope ownership survives competing edits and scoped filters never leak into the default site',
  () =>
    scenario(
      async ({ dashboard, services, sql }) => {
        const client = await dashboard()
        const { scope } = await client.createRedirectScope({ key: 'docs', name: 'Documentation' })
        // Existing rows retain PostgreSQL microseconds. A future clock also forces monotonic version advancement.
        await sql`UPDATE public.cms_redirect_scope SET updated_at='2099-01-01T00:00:00.123456Z' WHERE key='docs'`
        const stored = (await client.listRedirectScopes()).scopes.find(
          (item) => item.id === scope.id,
        )
        expect(stored.updatedAt).toBe('2099-01-01T00:00:00.123Z')
        const update = { expectedUpdatedAt: stored.updatedAt, name: 'Guides' }
        const changed = await client.updateRedirectScope(scope.id, update)
        expect(changed.scope.updatedAt > stored.updatedAt).toBe(true)
        await expect(
          client.updateRedirectScope(scope.id, { ...update, name: 'Stale' }),
        ).rejects.toMatchObject({ status: 409 })
        expect((await client.listRedirectScopes()).scopes).toContainEqual(
          expect.objectContaining({ key: 'docs', name: 'Guides' }),
        )
        const competing = await Promise.allSettled(
          ['Site A', 'Site B'].map((name) =>
            client.updateRedirectScope(scope.id, {
              name,
              expectedUpdatedAt: changed.scope.updatedAt,
            }),
          ),
        )
        expect(competing.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
        expect(competing.filter((result) => result.status === 'rejected')).toMatchObject([
          { reason: { status: 409 } },
        ])
        const input = {
          sourcePath: '/old',
          destinationPath: '/guide',
          statusCode: 301,
          enabled: true,
        }
        const { redirect } = await client.createRedirect({ ...input, scopeKey: 'docs' })
        await client.createRedirect({ ...input, scopeKey: 'default', destinationPath: '/default' })
        await expect(client.deleteRedirectScope(scope.id)).rejects.toMatchObject({ status: 400 })
        await sql`UPDATE public.cms_redirect_rule SET updated_at='2099-01-01T00:00:00.456789Z' WHERE scope_id=${scope.id}`
        const [current] = (await client.listRedirects({ scopeKey: 'docs', page: 1, limit: 10 }))
          .results
        const edit = {
          ...input,
          enabled: false,
          statusCode: 302,
          expectedUpdatedAt: current.updatedAt,
        }
        await client.updateRedirect(redirect.id, edit)
        await expect(
          client.updateRedirect(redirect.id, { ...edit, enabled: true }),
        ).rejects.toMatchObject({ status: 409 })
        const list = (query) =>
          client.listRedirects({ page: 1, limit: 10, scopeKey: 'docs', ...query })
        expect(
          await list({
            query: 'old',
            statusCode: 302,
            enabled: false,
            sort: 'source-desc',
            origin: 'manual',
          }),
        ).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ id: redirect.id, enabled: false }] })
        expect((await list({ enabled: true })).pagination.total.items).toBe(0)
        expect(await services.redirects.resolve({ scope: 'default', path: '/old' })).toMatchObject({
          destinationPath: '/default',
        })
        for (const patch of [
          { statusCode: 307 },
          { scopeKey: 'bad key' },
          { origin: 'unknown' },
          { sort: 'other' },
        ])
          await expect(list(patch)).rejects.toMatchObject({ status: 400 })
        await client.deleteRedirect(redirect.id)
        await client.deleteRedirectScope(scope.id)
        await expect(list({})).rejects.toMatchObject({ status: 404 })
      },
      [redirectsModule()],
    ),
  60000,
)
