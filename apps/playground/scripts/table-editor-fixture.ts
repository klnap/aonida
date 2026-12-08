import { join } from 'node:path'
import { serveStatic } from '@hono/bun'
import { createCMS, localStorage } from '@aonida/cms'
import type { LayoutPreference } from '@aonida/cms/dashboard-contract'
import { postgres } from '@aonida/database-postgres'
import { createAdminAPI } from '@aonida/http'
import { config } from '../aonida.config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

await withIsolatedFixture(async ({ url, storageDirectory }) => {
  const cms = await createCMS({ ...config, database: postgres({ url }), storage: [localStorage({ directory: storageDirectory })] })
  const id = (await cms.api.create({ model: 'products', locale: 'pl', data: {
    title: 'Structured table browser fixture', slug: `structured-table-${Date.now().toString(36)}`, price: 18,
    sizeChart: { rows: [{ cells: { size: 'M', width: 42, length: 60 } }] },
    specifications: {
      columns: [
        { label: 'Material', type: 'text' },
        { label: 'Percentage', type: 'number', min: 0, max: 100 },
        { label: 'Origin', type: 'select', options: [{ value: 'pl', label: 'Poland' }, { value: 'it', label: 'Italy' }] },
      ],
      rows: [{ cells: {} }, { cells: {} }],
    },
  } })).id
  const fixtureAuthentication = {
    recoveryEnabled: false, minPasswordLength: 15,
    principal: async () => ({ status: 'ok' as const, setCookies: [], principal: { type: 'user' as const, id: 'user:table-fixture', name: 'Table fixture', email: 'table@example.test', administrator: true as const } }),
    humanPrincipal: async () => ({ status: 'ok' as const, setCookies: [], principal: { type: 'user' as const, id: 'user:table-fixture', name: 'Table fixture', email: 'table@example.test', administrator: true as const } }),
    listCredentials: async () => [], createCredential: async () => { throw new Error('Not available in the fixture.') }, revokeCredential: async () => false,
    remote: undefined, handle: async () => new Response(null, { status: 404 }),
    status: async () => ({ schema: 'available' as const, administrator: 'provisioned' as const }),
    provisionFirstAdministrator: async () => { throw new Error('Not available in the fixture.') },
    layouts: {
      get: async () => ({}),
      savePersonal: async (_scope: string, _user: string, preference: LayoutPreference) => ({ preference, revision: 1 }),
      deletePersonal: async () => undefined,
      saveProject: async (_scope: string, _user: string, preference: LayoutPreference) => ({ preference, revision: 1 }),
      deleteProject: async () => 'ok' as const,
    },
  }
  const app = createAdminAPI(cms, { allowLocalMutations: true, authentication: fixtureAuthentication })
  const assets = join(import.meta.dir, '../.aonida/build/dashboard/')
  app.get('/dashboard/_assets/*', serveStatic({ root: assets, rewriteRequestPath: path => path.slice('/dashboard/'.length) }), context => context.notFound())
  app.get('/dashboard/*', async context => context.html(await Bun.file(join(assets, 'index.html')).text()))
  const server = Bun.serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  console.log(`Structured Table fixture: ${server.url.origin}/dashboard/products/${id}?locale=pl&stage=draft`)
  try { await new Promise<void>(resolve => process.once('SIGINT', resolve)) }
  finally { server.stop(true); await cms.close() }
})
