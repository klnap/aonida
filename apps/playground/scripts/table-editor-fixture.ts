import { createAppServices, actorOperationContext } from 'aonida/internal'
import { join } from 'node:path'
import { serveStatic } from '@hono/bun'
import { createTableColumnId, localStorage } from 'aonida'
import type { LayoutPreference } from 'aonida/dashboard-contract'
import { postgres } from 'aonida/database/postgres'
import { createAdminAPI } from 'aonida'
import { config } from '../app.config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

await withIsolatedFixture(async ({ url, storageDirectory }) => {
  const cms = await createAppServices({ ...config, database: postgres({ url }), providers: { ...config.providers, storage: { ...config.providers?.storage, media: localStorage({ directory: storageDirectory }) } } })
  const [material, notes, percentage, certified, origin, verified, changed, source, ...additional] = Array.from({ length: 12 }, () => createTableColumnId())
  const id = (await cms.api.create({ model: 'products', locale: 'pl', data: {
    title: 'Structured table browser fixture', slug: `structured-table-${Date.now().toString(36)}`, price: 18,
    sizeChart: { rows: [{ cells: { size: 'M', width: 42, length: 60 } }] },
    materialComposition: { rows: [{ cells: { material: 'Cotton', percentage: 80 } }] },
    specifications: {
      columns: [
        { id: material!, label: 'Material', type: 'text' },
        { id: notes!, label: 'Notes', type: 'textarea' },
        { id: percentage!, label: 'Percentage', type: 'number', min: 0, max: 100 },
        { id: certified!, label: 'Certified', type: 'checkbox' },
        { id: origin!, label: 'Origin', type: 'select', options: [{ value: 'pl', label: 'Poland' }, { value: 'it', label: 'Italy' }] },
        { id: verified!, label: 'Verified', type: 'date' },
        { id: changed!, label: 'Last checked', type: 'datetime' },
        { id: source!, label: 'Source', type: 'link' },
        ...additional.map((id, index) => ({ id, label: `Property ${index + 1}`, type: 'text' })),
      ],
      rows: Array.from({ length: 100 }, (_, index) => ({ cells: {
        [material!]: `Cotton ${index + 1}`, [notes!]: 'Natural fiber', [percentage!]: 80, [certified!]: index % 2 === 0,
        [origin!]: index % 2 === 0 ? 'pl' : 'it', [verified!]: '2026-12-01', [changed!]: '2026-12-01T10:30:00.000Z',
        [source!]: 'https://example.test/materials/cotton', ...Object.fromEntries(additional.map((id, extraIndex) => [id, `Value ${index + 1}-${extraIndex + 1}`])),
      } })),
    },
  } })).id
  const fixtureActor = Object.freeze({ type: 'user' as const, id: 'user:table-fixture', name: 'Table fixture', email: 'table@example.test', superAdmin: true as const, permissions: Object.freeze([]) })
  const fixtureAuthentication = {
    recoveryEnabled: false, otpEnabled: false, minPasswordLength: 15,
    actor: async () => ({ status: 'ok' as const, setCookies: [], actor: fixtureActor }),
    humanActor: async () => ({ status: 'ok' as const, setCookies: [], actor: fixtureActor }),
    isTrustedActor: (value: unknown): value is typeof fixtureActor => value === fixtureActor,
    currentActor: async (value: unknown) => value === fixtureActor ? fixtureActor : undefined,
    sessionId: () => undefined,
    listCredentials: async () => [], createCredential: async () => { throw new Error('Not available in the fixture.') }, updateCredential: async () => false, rotateCredential: async () => undefined, revokeCredential: async () => false,
    remote: undefined, handle: async () => new Response(null, { status: 404 }),
    status: async () => ({ schema: 'available' as const, superAdmin: 'provisioned' as const }),
    provisionSuperAdmin: async () => { throw new Error('Not available in the fixture.') },
    establishInvitedAccount: async () => { throw new Error('Not available in the fixture.') },
    revokeUserSessions: async () => undefined, listUserSessions: async () => [], revokeUserSession: async () => false,
    resolveClientAddress: (_request: Request, socketAddress: string | undefined) => socketAddress,
    layouts: {
      getTable: async () => ({ preference: { version: 1 as const, items: [] }, revision: null }),
      saveTable: async (_scope: string, _user: string, preference: import('aonida/dashboard-contract').TablePerspectives) => ({ preference, revision: 1 }),
      get: async () => ({}),
      savePersonal: async (_scope: string, _user: string, preference: LayoutPreference) => ({ preference, revision: 1 }),
      deletePersonal: async () => undefined,
      saveProject: async (_scope: string, _user: string, preference: LayoutPreference) => ({ preference, revision: 1 }),
      deleteProject: async () => 'ok' as const,
    },
  }
  const app = createAdminAPI(cms, { allowLocalMutations: true, authentication: fixtureAuthentication,
    runRequest: (actor, source, work) => {
      if (!actor) return Promise.reject(new Error('The Dashboard fixture requires an authenticated actor.'))
      return cms.execution.run({ actor, context: actorOperationContext(actor, source) }, () => work(actor))
    } })
  const assets = join(import.meta.dir, '../.aonida/build/dashboard/')
  app.get('/dashboard/_assets/*', serveStatic({ root: assets, rewriteRequestPath: path => path.slice('/dashboard/'.length) }), context => context.notFound())
  app.get('/dashboard/*', async context => context.html(await Bun.file(join(assets, 'index.html')).text()))
  const server = Bun.serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  console.log(`Structured Table fixture: ${server.url.origin}/dashboard/products/${id}?locale=pl&stage=draft`)
  try { await new Promise<void>(resolve => process.once('SIGINT', resolve)) }
  finally { server.stop(true); await cms.close() }
})
