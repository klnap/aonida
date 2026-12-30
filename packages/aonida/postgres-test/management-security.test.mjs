import { expect, test } from 'vite-plus/test'
import { scenario, customScenario, indexSearch } from './testing/management.mjs'
import { Model, text, group, slug } from '../src/models/declarations.js'
import { fieldPermissionId } from '../../modules/auth/permissions.js'

const model = 'bulletins'
const bulletins = Model({
  name: model,
  localization: 'none',
  schema: {
    details: group({ required: false, fields: { title: text({ required: false }), notes: text({ required: false }) } }),
    code: text({ required: false }),
    permalink: slug({ source: 'code', required: false }),
  },
})
test(
  'an active editor sees only granted group children, with current write metadata',
  () =>
    customScenario(
      [bulletins],
      async ({ request, deliveries, anonymous, password, login, services, sql, url }) => {
        await indexSearch({ sql, url }, [bulletins])
        const permissions = [
          'schema:read',
          'documents:read',
          'model.bulletins:read',
          fieldPermissionId(model, 'details', 'read'),
          fieldPermissionId(model, 'details.title', 'read'),
        ]
        const { role } = await request('access/roles', 'POST', { name: 'Writer', permissions }, 201)
        const email = 'editor@example.test'
        await request(
          'access/invitations',
          'POST',
          { email, roleIds: [role.id], expiresInDays: 1 },
          201,
        )
        await anonymous(
          '/api/invitations/accept',
          'POST',
          { token: deliveries[0].token, password, firstName: 'Desk', lastName: 'Staff' },
          201,
        )
        const editor = await login(email)
        const bootstrap = () => editor('/api/admin/bootstrap')
        const shell = await bootstrap()
        expect(shell).toMatchObject({
          administrator: false,
          authentication: { status: 'authenticated' },
        })
        expect(shell).not.toHaveProperty('jobs')
        expect(shell).not.toHaveProperty('jobStorage')
        expect(shell.models).toHaveLength(1)
        const [visible] = shell.models
        expect(visible.access).toMatchObject({
          read: true,
          update: false,
          create: false,
          trash: false,
          publication: false,
        })
        expect(visible.fields.map((field) => field.name)).toEqual(['details'])
        expect(visible.fields[0].fields.map((field) => field.name)).toEqual(['title'])
        const document = await services.api.create({
          model,
          data: { details: { title: 'Title', notes: 'Hidden notes' }, code: 'Private code' },
        })
        const collection = '/api/admin/models/bulletins/documents'
        const list = await editor(collection)
        expect(list.results).toMatchObject([{ id: document.id, details: { title: 'Title' } }])
        expect(list.results[0]).not.toHaveProperty('code')
        expect(list.results[0].details).not.toHaveProperty('notes')
        const expression =
          'filterExpression=' +
          encodeURIComponent(
            JSON.stringify([{ field: 'code', operator: 'eq', value: 'Private code' }]),
          )
        // An unqualified query now covers every granted path, even when the title is hidden.
        for (const term of ['Private', 'Hidden']) {
          expect(await editor(collection + '?pagination={"total":true}&q=' + term)).toMatchObject({ results: [], pagination: { total: { items: 0 } } })
        }
        expect(await editor(collection + '?pagination={"total":true}&q=Title')).toMatchObject({
          results: [{ id: document.id }],
          pagination: { total: { items: 1 } },
        })
        for (const query of ['sort=code', 'filter.code=Private', expression]) {
          await editor(collection + '?' + query, 'GET', undefined, 403)
        }
        const path = 'models/bulletins'
        expect((await editor('models')).models.map((m) => m.id)).toEqual([model])
        const { model: first } = await editor(path)
        expect(first.fields.map((f) => f.name)).toEqual(['details'])
        expect(first.fields[0]).toMatchObject({
          readOnly: true,
          fields: [{ name: 'title', readOnly: true }],
        })
        const administrator = await request('/api/admin/bootstrap')
        expect(administrator.jobStorage).toBe(true)
        expect(administrator.models[0].fields.find(field => field.name === 'permalink')).toMatchObject({ source: 'code' })
        const { role: second } = await request('access/roles/' + role.id, 'PUT', {
          name: role.name,
          expectedVersion: role.version,
          permissions: [
            ...permissions,
            fieldPermissionId(model, 'permalink', 'read'),
            fieldPermissionId(model, 'code', 'read'),
            'documents:write',
            'model.bulletins:update',
            fieldPermissionId(model, 'details', 'write'),
            fieldPermissionId(model, 'details.title', 'write'),
          ],
        })
        const other = await services.api.create({
          model,
          data: { details: { title: 'Second', notes: 'Hidden notes' }, code: 'Alternate' },
        })
        for (const [query, ids] of [
          ['sort=code&limit=1', [other.id]],
          ['sort=-code&limit=1', [document.id]],
          ['sort=code&limit=1&page=2', [document.id]],
          ['filter.code=Altern', [other.id]],
          ['q=private', [document.id]],
          [expression, [document.id]],
          ['filter.code=Altern&' + expression, []],
        ]) {
          const params = new URLSearchParams(query)
          params.set('pagination', JSON.stringify({ page: Number(params.get('page') ?? 1), limit: Number(params.get('limit') ?? 20), total: true }))
          params.delete('page')
          params.delete('limit')
          const result = await editor(collection + '?' + params)
          expect(
            result.results.map((item) => item.id),
            query,
          ).toEqual(ids)
          expect(result.pagination.total.items).toBe(query.startsWith('sort') ? 2 : ids.length)
          expect(JSON.stringify(result)).not.toContain('Hidden notes')
          expect(result.translations).toEqual({})
        }
        for (const view of ['selection', 'relationship']) {
          const projected = await editor(collection + '?view=' + view + '&sort=code')
          expect(projected.results.map((row) => Object.keys(row).sort())).toEqual([
            ['createdAt', 'id', 'updatedAt'],
            ['createdAt', 'id', 'updatedAt'],
          ])
        }
        const [writable] = (await bootstrap()).models
        // A field grant alone does not make an unsupported role field visible.
        expect(writable.fields.some(field => field.name === 'permalink')).toBe(false)
        expect(writable.access).toMatchObject({ update: true, create: false })
        expect(writable.fields[0].readOnly).not.toBe(true)
        const editable = (await editor(path)).model.fields[0]
        expect(editable.fields.map((f) => f.name)).toEqual(['title'])
        expect(editable.fields[0].readOnly).not.toBe(true)
        await request('access/roles/' + role.id, 'PUT', {
          name: role.name,
          expectedVersion: second.version,
          permissions: ['schema:read'],
        })
        expect((await editor('models')).total).toBe(0)
        await editor(path, 'GET', undefined, 404)
        expect(await bootstrap()).toMatchObject({
          models: [],
          authentication: { status: 'authenticated' },
          workspaceIdentity: shell.workspaceIdentity,
        })
        await editor(collection, 'GET', undefined, 403)
      },
    ),
  60000,
)

test(
  'invitation guards reject invalid origins, oversized requests and replay without consuming a valid invitation',
  () =>
    scenario(async (f) => {
      const { request, anonymous, password, deliveries, sql } = f
      const email = 'invitee@example.test'
      const { role } = await request(
        'access/roles',
        'POST',
        { name: 'Reader', permissions: ['schema:read'] },
        201,
      )
      await request(
        'access/invitations',
        'POST',
        { email, roleIds: [role.id], expiresInDays: 1 },
        201,
      )
      const accept = (status, headers) =>
        anonymous(
          '/api/invitations/accept',
          'POST',
          { token: deliveries[0].token, password, firstName: 'Editorial', lastName: 'Staff' },
          status,
          headers,
        )
      for (const headers of [
        { origin: 'https://example.test' },
        { 'sec-fetch-site': 'cross-site' },
        { origin: '' },
      ]) {
        await accept(403, headers)
      }
      await accept(413, { 'content-length': '16385' })
      expect(await sql`SELECT id FROM public."user" WHERE email=${email}`).toEqual([])
      expect((await request('access/invitations?status=pending&pagination={"total":true}')).pagination.total.items).toBe(1)
      expect(await accept(201, { 'sec-fetch-site': 'same-origin' })).toEqual({ accepted: true })
      await accept(400)
      expect((await request('access/invitations?status=accepted&pagination={"total":true}')).pagination.total.items).toBe(1)
      expect(await sql`SELECT id FROM public."user" WHERE email=${email}`).toHaveLength(1)
    }),
  60000,
)

test(
  'a session can only be revoked for its actual owner and a retry leaves other sessions alive',
  () =>
    scenario(async (f) => {
      const { request, anonymous, password, deliveries, login } = f
      const email = 'reader@example.test'
      const { role } = await request(
        'access/roles',
        'POST',
        { name: 'Reader', permissions: ['schema:read'] },
        201,
      )
      await request(
        'access/invitations',
        'POST',
        { email, roleIds: [role.id], expiresInDays: 1 },
        201,
      )
      await anonymous(
        '/api/invitations/accept',
        'POST',
        { token: deliveries[0].token, password, firstName: 'Desk', lastName: 'Staff' },
        201,
      )
      const admin = await f.dashboard()
      const reader = await login(email, true)
      const { userId } = await reader.getOwnProfile()
      const [session] = await admin.listAccessUserSessions(userId)
      expect(session).not.toHaveProperty('token')
      const other = await login(email, true)
      await expect(reader.listAccessUserSessions(userId)).rejects.toMatchObject({ status: 403 })
      await expect(reader.revokeAccessUserSession(userId, session.id)).rejects.toMatchObject({
        status: 403,
      })
      expect(
        await admin.revokeAccessUserSession((await admin.getOwnProfile()).userId, session.id),
      ).toBe(false)
      expect((await reader.getOwnProfile()).userId).toBe(userId)
      expect(await admin.revokeAccessUserSession(userId, session.id)).toBe(true)
      expect(await admin.revokeAccessUserSession(userId, session.id)).toBe(false)
      await expect(reader.getOwnProfile()).rejects.toMatchObject({ status: 401 })
      expect((await other.getOwnProfile()).userId).toBe(userId)
      expect(await admin.listAccessUserSessions(userId)).toHaveLength(1)
    }),
  60000,
)

test(
  'localized partial readers receive only projected rows across stages, locale gaps and picker views',
  () =>
    scenario(async ({ request, deliveries, anonymous, login, password, services: { api } }) => {
      const model = 'categories'
      const { role } = await request(
        'access/roles',
        'POST',
        {
          name: 'Titles',
          permissions: [
            'schema:read',
            'documents:read',
            'model.categories:read',
            fieldPermissionId(model, 'name', 'read'),
          ],
        },
        201,
      )
      const email = 'titles@example.test'
      await request(
        'access/invitations',
        'POST',
        { email, roleIds: [role.id], expiresInDays: 1 },
        201,
      )
      await anonymous(
        '/api/invitations/accept',
        'POST',
        { token: deliveries[0].token, password, firstName: 'Title', lastName: 'Reader' },
        201,
      )
      const editor = await login(email)
      const create = (name, identifier) =>
        api.create({
          model,
          locale: 'en',
          data: { name, identifier, slug: 'hidden-' + identifier },
        })
      const both = await create('First', 'private-first')
      const only = await create('Second', 'private-second')
      const id = both.id
      const saved = await api.createLocale({
        model,
        id,
        locale: 'pl',
        data: { name: 'Pierwszy', slug: 'hidden-pl' },
        expectedVersion: both.version,
      })
      await api.publish({ model, id, locale: 'en', expectedVersion: saved.version })
      const path = '/api/admin/models/categories/documents'
      const list = async (query) => {
        const result = await editor(path + '?' + query)
        expect(result.translations).toEqual({})
        expect(result).not.toHaveProperty('lifecycle')
        expect(JSON.stringify(result)).not.toMatch(/hidden-|private-/)
        return result.results
      }
      await editor(path + '?locale=en&stage=published', 'GET', undefined, 403)
      expect(await list('locale=en&publication=published')).toMatchObject([{ id, name: 'First' }])
      expect(await list('locale=pl&translation=exists')).toMatchObject([{ id, name: 'Pierwszy' }])
      await editor(path + '?locale=pl&workspace=all&translation=missing', 'GET', undefined, 403)
      expect(await list('locale=en&publication=draft')).toMatchObject([
        { id: only.id, name: 'Second' },
      ])
      expect(await list('locale=pl&publication=published')).toEqual([])
      expect(await list('locale=en&view=relationship&filter.name=Sec')).toMatchObject([
        { id: only.id, name: 'Second' },
      ])
      const [selected] = await list('locale=pl&view=selection')
      expect(Object.keys(selected).sort()).toEqual(['createdAt', 'id', 'updatedAt'])
      expect(selected.id).toBe(id)
      await editor(path + '/' + id + '/translations', 'GET', undefined, 403)
      await editor(path + '?locale=pl&filter.slug=hidden', 'GET', undefined, 403)
    }),
  60000,
)
