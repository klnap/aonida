import { expect, test } from 'vite-plus/test'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startApp } from '../src/application/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import {
  aonidaRepositoryRoot,
  playgroundMigrations,
  withDatabase,
} from '../../../tooling/testing/postgres/support.js'

test('Dashboard listener isolates document nonces, immutable static assets and missing routes', async () => {
  await withDatabase(async (url) => {
    await migrate({ url, folder: playgroundMigrations })
    const assets = await mkdtemp(join(tmpdir(), 'dashboard-delivery-'))
    try {
      await mkdir(join(assets, '_assets'))
      await writeFile(join(assets, 'index.html'), '<script>window.theme="dark"</script>')
      await writeFile(join(assets, '_assets', 'app-a1b2c3d4.js'), 'export const revision=1')
      const config = {
        models: [],
        database: { url, migrations: playgroundMigrations },
        authentication: { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() },
      }
      const options = {
        root: aonidaRepositoryRoot,
        production: false,
        port: 4178,
        developmentProxy: true,
        assets,
      }
      const app = await startApp(config, options)
      try {
        const get = (path) => fetch(new URL(path, app.url), { redirect: 'manual' })
        const redirect = await get('/dashboard/news/?locale=pl')
        expect(redirect.status).toBe(308)
        expect(redirect.headers.get('location')).toBe('/dashboard/news?locale=pl')
        async function nonce() {
          const page = await get('/dashboard/news')
          expect(page.headers.get('cache-control')).toBe('no-cache')
          const value = page.headers.get('content-security-policy').match(/'nonce-([^']+)'/)[1]
          expect(await page.text()).toContain('<script nonce="' + value + '">')
          return value
        }
        expect(await nonce()).not.toBe(await nonce())
        const bundle = await get('/dashboard/_assets/app-a1b2c3d4.js')
        expect(bundle.headers.get('cache-control')).toContain('immutable')
        expect(await bundle.text()).toBe('export const revision=1')
        const missing = await get('/dashboard/_assets/absent.js')
        expect(missing.status).toBe(404)
        expect(await missing.text()).not.toContain('window.theme')
        await expect(
          startApp(
            {
              ...config,
              authentication: { ...config.authentication, requireEmailCode: true },
              delivery: { localAssetIds: ['local'] },
            },
            { ...options, production: true },
          ),
        ).rejects.toThrow(/only in development/)
      } finally {
        await app.close()
      }
    } finally {
      await rm(assets, { recursive: true, force: true })
    }
  })
}, 60000)
