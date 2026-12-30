import { describe, expect, test } from 'vite-plus/test'
import { createAppHost } from '../src/application/instance.js'
import { createAdminAPI } from '../src/api/admin-api.js'
import { createDocumentId } from '../src/models/identity.js'
import { Model, identifier, text } from '../src/models/declarations.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { aonidaRepositoryRoot, playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const Categories = Model({
  name: 'categories',
  lifecycle: { drafts: true, revisions: true },
  localization: 'field',
  schema: {
    identifier: identifier({ from: 'name' }),
    name: text({ required: false, localized: true }),
    slug: text({ required: false, localized: true }),
  },
})

describe('editor presence Admin API', () => {
  test('uses authenticated session identity and enforces document read and write permissions', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const managed = await createAppHost({
        models: [Categories],
        database: { url, migrations: playgroundMigrations },
        authentication: { baseURL: 'http://127.0.0.1:4178', secret: crypto.randomUUID() },
      }, { root: aonidaRepositoryRoot, production: false })
      try {
        await managed.authentication.provisionSuperAdmin({ name: 'Owner', email: 'owner@example.test', password: 'a-secure-owner-password-2026' })
        const owner = await managed.services.accessManagement.lookupActiveUsers({ query: 'owner@example.test', limit: 1 })
        const role = await managed.services.accessManagement.createRole({ name: 'Note editor', permissions: [
          'documents:read', 'documents:write', 'model.categories:read', 'model.categories:update',
          'field.categories.name:read', 'field.categories.name:write',
        ], actorId: owner[0]!.id })
        const invitation = await managed.services.accessManagement.createInvitation({ email: 'editor@example.test', roleIds: [role.id], expiresInDays: 2, actorId: owner[0]!.id })
        const userId = await managed.authentication.establishInvitedAccount({ email: 'editor@example.test', firstName: 'Note', lastName: 'Editor', password: 'a-secure-editor-password-2026' })
        await managed.services.accessManagement.acceptInvitation({ token: invitation.token, userId, firstName: 'Note', lastName: 'Editor' })
        const signedIn = await managed.authentication.handle(new Request('http://127.0.0.1:4178/api/auth/sign-in/email', {
          method: 'POST', headers: { origin: 'http://127.0.0.1:4178', 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'editor@example.test', password: 'a-secure-editor-password-2026' }),
        }), '127.0.0.1')
        expect(signedIn.status).toBe(200)
        const cookie = signedIn.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
        const document = await managed.services.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Presence', slug: 'presence', identifier: 'presence' } })
        const api = createAdminAPI(managed.services, { authentication: managed.authentication, runRequest: managed.runRequest, production: false, allowLocalMutations: true })
        const url = `http://127.0.0.1:4178/api/admin/models/categories/documents/${document.id}/presence`
        const request = (method: string, body?: unknown, endpoint = url) => new Request(`${endpoint}${method === 'GET' ? '?locale=en' : ''}`, {
          method, headers: { cookie, host: '127.0.0.1:4178', origin: 'http://127.0.0.1:4178', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })

        const created = await api.request(request('POST', { clientId: '11111111-1111-4111-8111-111111111111', locale: 'en' }))
        expect(created.status).toBe(200)
        const read = await api.request(request('GET'))
        expect(read.status).toBe(200)
        expect(await read.json()).toMatchObject({ items: [{ actor: { id: `user:${userId}` }, locale: 'en' }] })
        const left = await api.request(request('DELETE', { clientId: '11111111-1111-4111-8111-111111111111', locale: 'en' }))
        expect(left.status).toBe(200)
        expect(await (await api.request(request('GET'))).json()).toEqual({ items: [] })

        const endpoint = url.replace(/\/presence$/, '')
        const clientId = crypto.randomUUID()
        const coordinate = (action: string, fences = {}) => api.request(request('POST', {
          clientId, locale: 'en', paths: [['name']], action, fences,
        }, endpoint + '/coordination'))
        const grant = await coordinate('acquire')
        expect(grant.status).toBe(200)
        const { leases: [lease] } = await grant.json()
        const fences = { [lease.key]: lease.fence }
        expect((await coordinate('sync', fences)).status).toBe(200)
        const edit = (name: string, expectedVersion: number) => api.request(request('PATCH', {
          locale: 'en', scope: 'localized', expectedVersion,
          data: { name }, edit: { clientId, fences },
        }, endpoint))
        const saved = await edit('Permitted', document.version!)
        expect(saved.status, await saved.clone().text()).toBe(200)
        await managed.services.accessManagement.assignRoles({ userId, roleIds: [], actorId: owner[0]!.id })
        await managed.services.accessManagement.deleteRole({ id: role.id, actorId: owner[0]!.id })
        expect((await coordinate('sync', fences)).status).toBe(403)
        expect((await edit('Revoked', document.version! + 1)).status).toBe(403)
        expect((await managed.services.api.findById({ model: 'categories', id: document.id, locale: 'en' }))?.name).toBe('Permitted')
        const denied = await api.request(request('POST', { clientId: '22222222-2222-4222-8222-222222222222', locale: 'en' }))
        expect(denied.status).toBe(403)
      } finally { await managed.close() }
    })
  }, 120_000)
})
