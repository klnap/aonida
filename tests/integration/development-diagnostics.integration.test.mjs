import { localStorage } from '../../packages/providers/storage/local/src/index.js'
import { expect, test, vi } from 'vite-plus/test'
import { createAppServicesFromConfig } from '../../packages/aonida/src/application/composition.js'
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
        models: [], database: { url, migrations: playgroundMigrations },
        authentication: { secret },
        providers: { storage: { default: { ...localStorage({ id: 'assets' }), probe } } },
      }, { root: import.meta.dirname })
      try {
        const report = await services.diagnostics()
        expect(report.checks).toEqual(expect.arrayContaining([
          expect.objectContaining({ capability: 'authentication.secret', code: 'AUTH_SECRET_EXPLICIT' }),
          expect.objectContaining({ capability: 'storage.media', evidence: 'not-probed', message: expect.stringContaining('assets (inferred)') }),
        ]))
        expect(JSON.stringify(report)).not.toContain(secret)
        vi.stubEnv('NODE_ENV', 'production')
        const ordinary = await services.diagnostics()
        expect(ordinary.checks.some(check => ['authentication.secret', 'storage.media'].includes(check.capability))).toBe(false)
        expect(probe).not.toHaveBeenCalled()
      } finally { await services.close() }
    })
  } finally { vi.unstubAllEnvs() }
}, 30000)
