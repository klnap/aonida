import { localStorage } from '../../packages/providers/storage/local/src/index.js'
import { expect, test, vi } from 'vite-plus/test'
import { createAppServicesFromConfig } from '../../packages/aonida/src/application/composition.js'
import { createAdminAPI } from '../../packages/aonida/src/api/admin-api.js'
import { actorOperationContext } from 'aonida/internal'
import { migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

test('only supervised development exposes declared storage and authentication sources without probing', async () => {
  const secret = 'diagnostics-secret-sentinel-' + 'x'.repeat(32)
  const probe = vi.fn()
  vi.stubEnv('AONIDA_DEV_SUPERVISOR', '1')
  vi.stubEnv('NODE_ENV', 'development')
  try {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const services = await createAppServicesFromConfig({
        models: [], modules: [{ name: 'catalog', modules: { optional: ['reviews'] } }],
        database: { url, migrations: playgroundMigrations },
        authentication: { secret },
        providers: { storage: { default: { ...localStorage({ id: 'assets' }), probe } } },
      }, { root: import.meta.dirname })
      try {
        const report = await services.diagnostics()
        const expected = [
          expect.objectContaining({ capability: 'authentication.secret', code: 'AUTH_SECRET_EXPLICIT' }),
          expect.objectContaining({ capability: 'storage.media', evidence: 'not-probed', message: expect.stringContaining('assets (inferred)') }),
          expect.objectContaining({ code: 'OPTIONAL_DEPENDENCY_ABSENT', owner: 'catalog',
            declarationPath: 'modules.optional', dependencyChain: ['catalog', 'reviews'], evidence: 'declared' }),
        ]
        expect(report.checks).toEqual(expect.arrayContaining(expected))
        expect(JSON.stringify(report)).not.toContain(secret)

        const actor = { type: 'user', id: 'user:diagnostic-owner', name: 'Owner', email: 'owner@example.test',
          superAdmin: true, permissions: [] }
        const management = createAdminAPI(services, {
          authentication: {
            actor: async () => ({ status: 'ok', actor, setCookies: [] }),
            status: async () => ({ schema: 'available', superAdmin: 'provisioned' }),
          },
          runRequest: (requestActor, source, work) => services.execution.run({
            actor: requestActor, context: actorOperationContext(requestActor, source),
          }, () => work(requestActor)),
        })
        const response = await management.request('http://localhost/api/admin/management/v1/diagnostics', { headers: { host: 'localhost' } })
        expect(response.status).toBe(200)
        const payload = await response.text()
        expect(payload).not.toContain(secret)
        expect(JSON.parse(payload).components.checks).toEqual(expect.arrayContaining(expected))
        vi.stubEnv('NODE_ENV', 'production')
        const ordinary = await services.diagnostics()
        expect(ordinary.checks.some(check => ['authentication.secret', 'storage.media'].includes(check.capability))).toBe(false)
        expect(probe).not.toHaveBeenCalled()
      } finally { await services.close() }
    })
  } finally { vi.unstubAllEnvs() }
}, 30000)
