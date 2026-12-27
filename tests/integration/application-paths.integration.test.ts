import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { createClient } from '../../packages/sdk/src/index.js'
import { Config } from '../../packages/aonida/src/application/config.js'
import { startApp } from '../../packages/aonida/src/application/index.js'
import { migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { aonidaRepositoryRoot, playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

test('four deployment combinations isolate Dashboard deep links, assets and protected API prefixes', async () => {
  await withDatabase(async url => {
    await migrate({ url, folder: playgroundMigrations })
    const assets = await mkdtemp(join(tmpdir(), 'aonida-mounts-'))
    const servers: Awaited<ReturnType<typeof startApp>>[] = []
    const paths = [['/dashboard', '/api'], ['/studio', '/backend'], ['/studio', '/api'], ['/dashboard', '/backend']] as const
    try {
      await mkdir(join(assets, '_assets'))
      await writeFile(join(assets, 'index.html'), '<html>editor</html>')
      await writeFile(join(assets, '_assets', 'app-12345678.js'), '/* application */')
      for (const [dashboard, api] of paths) {
        const config = Config({
          models: [], database: { url, migrations: playgroundMigrations },
          authentication: { baseURL: 'http://127.0.0.1:4178', secret: randomUUID() },
          ...(dashboard === '/dashboard' ? {} : { dashboard: { path: dashboard } }),
          ...(api === '/api' ? {} : { api: { path: api } }),
        })
        servers.push(await startApp(config, { root: aonidaRepositoryRoot, assets, production: false, port: 0 }))
      }
      for (const [index, [dashboard, api]] of paths.entries()) {
        const send = (path: string, origin?: string) => new Promise<Response>((resolve, reject) => {
          httpRequest(new URL(path, servers[index]!.url), {
            method: origin ? 'POST' : 'GET',
            headers: { host: '127.0.0.1:4178', ...(origin && { origin, 'content-type': 'application/json' }) },
          }, response => {
            const chunks: Buffer[] = []
            response.on('data', chunk => chunks.push(chunk))
            response.on('error', reject)
            response.on('end', () => resolve(new Response(Buffer.concat(chunks), {
              status: response.statusCode!,
              headers: response.headers.location ? { location: response.headers.location } : {},
            })))
          }).on('error', reject).end(origin ? '{}' : undefined)
        })
        expect((await send('/?lang=pl')).headers.get('location')).toBe(dashboard + '?lang=pl')
        expect(await (await send(dashboard + '/article/17')).text()).toContain('editor')
        expect(await (await send(dashboard + '/_assets/app-12345678.js')).text()).toBe('/* application */')
        expect((await send(dashboard + '-old/article/17')).status).toBe(404)
        expect((await send(api + '/auth/get-session')).status).toBe(200)
        expect((await send(api + '/auth/sign-out', 'http://127.0.0.1:4178')).status).toBe(200)
        expect((await send(api + '/auth/sign-out', 'https://other.example')).status).toBe(403)
        expect((await send(api + '/admin/bootstrap')).status).toBe(200)
        expect((await send(api + '/admin/management/v1/models')).status).toBe(401)
        expect((await send(api + '/content/v1/query')).status).toBe(400)
        // The SDK reaches the Content API, which explicitly denies unconfigured public redirects.
        const client = createClient({ url: new URL(api, servers[index]!.url).href })
        await expect(client.resolveRedirect('/missing')).rejects.toMatchObject({ problem: { code: 'NOT_PUBLIC' } })
        expect((await send((api === '/api' ? '/backend' : '/api') + '/admin/bootstrap')).status).toBe(404)
        expect((await send((dashboard === '/dashboard' ? '/studio' : '/dashboard') + '/article/17')).status).toBe(404)
        expect((await send('/health/ready')).status).toBe(200)
        await servers[index]!.close()
      }
    } finally {
      await Promise.all(servers.map(server => server.close()))
      await rm(assets, { recursive: true, force: true })
    }
  })
}, 60_000)
