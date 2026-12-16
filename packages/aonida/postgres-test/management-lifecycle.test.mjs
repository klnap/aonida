import { DashboardClient } from '../src/dashboard/api/client.js'
import { expect, test } from 'vite-plus/test'
import { createAppHost } from '../src/application/instance.js'
import { createAdminAPI } from '../src/api/admin-api.js'
import { Categories } from '../../../apps/playground/models/categories.js'
import { migrate } from '../src/database/postgres/migrations.js'
import {
  aonidaRepositoryRoot,
  playgroundMigrations,
  withDatabase,
} from '../../../tooling/testing/postgres/support.js'
const origin = 'http://127.0.0.1:4178'
const base = '/api/admin/management/v1/'
async function scenario(exercise) {
  await withDatabase(async (url) => {
    await migrate({ url, folder: playgroundMigrations })
    const host = await createAppHost(
      {
        models: [Categories],
        database: { url, migrations: playgroundMigrations },
        authentication: { baseURL: origin, secret: crypto.randomUUID() },
      },
      { root: aonidaRepositoryRoot, production: false },
    )
    try {
      const { authentication, services } = host
      const password = crypto.randomUUID() + 'A9!'
      const email = 'owner@example.test'
      await authentication.provisionSuperAdmin({ name: 'Owner', email, password })
      const [owner] = await services.accessManagement.lookupActiveUsers({ query: email, limit: 1 })
      const deliveries = []
      const auth = Object.create(authentication, {
        emailDeliveryAvailable: { value: true },
        sendInvitationEmail: {
          value: async (mail) => {
            deliveries.push(mail)
            if (mail.to === 'failure@example.test') throw new Error('private mail provider failure')
          },
        },
      })
      const api = createAdminAPI(services, {
        authentication: auth,
        runRequest: host.runRequest,
        production: false,
        allowLocalMutations: true,
      })
      async function login(address, dashboard = false) {
        const response = await authentication.handle(
          new Request(origin + '/api/auth/sign-in/email', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({ email: address, password }),
          }),
          '127.0.0.1',
        )
        expect(response.status).toBe(200)
        return (dashboard ? dashboardClient : client)(
          response.headers
            .getSetCookie()
            .map((value) => value.split(';', 1)[0])
            .join('; '),
        )
      }
      function dashboardClient(cookie) {
        return new DashboardClient(origin + '/api/admin', (url, init) => {
          const headers = new Headers(init.headers)
          headers.set('cookie', cookie)
          headers.set('origin', origin)
          headers.set('host', new URL(origin).host)
          return api.request(new Request(url, { ...init, headers }))
        })
      }
      function client(cookie) {
        return async (path, method = 'GET', body, status = 200, headers = {}) => {
          const response = await api.request(
            new Request(origin + (path.startsWith('/') ? path : base + path), {
              method,
              headers: {
                cookie,
                host: new URL(origin).host,
                origin,
                ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
                ...headers,
              },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
          )
          const data = await response.json()
          expect(response.status, path + ' ' + JSON.stringify(data.error ?? {})).toBe(status)
          if (status >= 400) expect(data.error.code).toBeTruthy()
          else if (!path.startsWith('/')) expect(data.contractVersion).toBe(1)
          return data
        }
      }
      await exercise({
        request: await login(email),
        dashboard: () => login(email, true),
        anonymous: client(''),
        login,
        services,
        authentication,
        deliveries,
        owner,
        password,
      })
    } finally {
      await host.close()
    }
  })
}

test(
  'management validates writes, protects versions and revokes team-derived access on a live session',
  () =>
    scenario(
      async ({ request, anonymous, login, services, authentication, deliveries, password }) => {
        const roles = 'access/roles',
          teams = 'access/teams',
          users = 'access/users'
        const permissions = ['documents:read', 'model.categories:read']
        await anonymous(roles, 'GET', undefined, 401)
        const invalid = await request(teams, 'POST', { name: 'Untrusted' }, 403, {
          origin: 'https://other.example',
        })
        expect(invalid.error.code).toBe('ORIGIN_REJECTED')
        await request(teams, 'POST', { name: 'Injected', actorId: 'other' }, 400)
        expect((await request(teams)).total).toBe(0)
        const { role } = await request(roles, 'POST', { name: 'Reader', permissions }, 201)
        const { team } = await request(teams, 'POST', { name: 'Desk' }, 201)
        const t = teams + '/' + team.id,
          r = roles + '/' + role.id
        const change = {
          name: 'News Desk',
          description: 'Editorial',
          expectedVersion: team.version,
        }
        expect((await request(t, 'PUT', change)).team.version).toBe(team.version + 1)
        await request(t, 'PUT', { ...change, name: 'Stale' }, 409)
        expect(await request(teams + '?q=News&limit=1')).toMatchObject({
          total: 1,
          teams: [{ id: team.id, name: 'News Desk' }],
        })
        await request(t + '/roles', 'PUT', { addRoleIds: [role.id], removeRoleIds: [] })
        expect((await request(t + '/roles')).roles).toMatchObject([{ id: role.id }])
        expect((await request(r + '/teams')).teams).toMatchObject([{ id: team.id }])
        const email = 'member@example.test'
        const { invitation } = await request(
          'access/invitations',
          'POST',
          { email, teamIds: [team.id], expiresInDays: 2 },
          201,
        )
        expect(invitation).not.toHaveProperty('token')
        const identity = { firstName: 'Editorial', lastName: 'Member' }
        const userId = await authentication.establishInvitedAccount({
          email,
          ...identity,
          password,
        })
        await services.accessManagement.acceptInvitation({
          token: deliveries[0].token,
          userId,
          ...identity,
        })
        const member = await login(email)
        await member(roles, 'GET', undefined, 403)
        expect(await request(t + '/members?q=member')).toMatchObject({
          total: 1,
          members: [{ userId, email }],
        })
        const matching = (assignment) =>
          request(users + '?roleId=' + role.id + '&roleAssignment=' + assignment)
        expect((await matching('direct')).total).toBe(0)
        expect((await matching('effective')).users).toMatchObject([
          { userId, permissions: expect.arrayContaining(permissions) },
        ])
        const doc = await services.api.create({
          model: 'categories',
          locale: 'en',
          data: { name: 'Markets', slug: 'markets', identifier: 'markets' },
        })
        const path = '/api/admin/models/categories/documents/' + doc.id + '?locale=en'
        await member(path, 'GET', undefined, 403)
        const upgrade = {
          name: role.name,
          expectedVersion: role.version,
          permissions: [
            ...permissions,
            ...['name', 'slug', 'identifier'].map((name) => 'field.categories.' + name + ':read'),
          ],
        }
        await request(r, 'PUT', upgrade)
        await request(r, 'PUT', upgrade, 409)
        expect((await member(path)).document).toMatchObject({ name: 'Markets', id: doc.id })
        await request(t + '/members', 'PUT', { addUserIds: [], removeUserIds: [userId] })
        expect((await matching('effective')).total).toBe(0)
        await member(path, 'GET', undefined, 403)
        await request(users + '/' + userId + '/teams', 'PUT', {
          addTeamIds: [team.id],
          removeTeamIds: [],
        })
        expect((await member(path)).document).toMatchObject({ name: 'Markets', id: doc.id })
        await request(t + '/roles', 'PUT', { addRoleIds: [], removeRoleIds: [role.id] })
        await member(path, 'GET', undefined, 403)
        await request(t + '/members', 'PUT', { addUserIds: [], removeUserIds: [userId] })
        expect((await request(t, 'DELETE')).deleted).toBe(true)
        expect((await request(r, 'DELETE')).deleted).toBe(true)
        expect((await request(teams)).total).toBe(0)
        expect((await request(roles)).roles.map((item) => item.id)).not.toContain(role.id)
      },
    ),
  120000,
)

test(
  'failed invitation delivery revokes the persisted invitation and keeps tokens out of responses',
  () =>
    scenario(async ({ request, deliveries }) => {
      const path = 'access/invitations'
      const { role } = await request(
        'access/roles',
        'POST',
        { name: 'Reader', permissions: ['documents:read'] },
        201,
      )
      const input = { roleIds: [role.id], expiresInDays: 1, email: 'failure@example.test' }
      const failed = await request(path, 'POST', input, 500)
      expect(deliveries).toHaveLength(1)
      expect(JSON.stringify(failed)).not.toContain('private mail provider')
      expect(JSON.stringify(failed)).not.toContain(deliveries[0].token)
      expect((await request(path + '?status=pending')).total).toBe(0)
      expect(await request(path + '?status=revoked')).toMatchObject({
        total: 1,
        invitations: [{ email: input.email }],
      })
      const { invitation } = await request(
        path,
        'POST',
        { ...input, email: 'next@example.test' },
        201,
      )
      expect((await request(path + '/' + invitation.id, 'DELETE')).revoked).toBe(true)
      const list = await request(path + '?status=revoked&limit=1&page=2')
      expect(list).toMatchObject({ total: 2, page: 2, limit: 1 })
      expect(list.invitations).toHaveLength(1)
      for (const mail of deliveries) expect(JSON.stringify(list)).not.toContain(mail.token)
      for (const bad of [
        'invitations?status=unknown',
        'users?roleAssignment=hidden',
        'users?status=unknown',
        'users?withoutTeams=1',
        'teams?page=x',
      ]) {
        await request('access/' + bad, 'GET', undefined, 400)
      }
    }),
  120000,
)

test(
  'editorial writes preserve the published snapshot across conflicts and draft recovery',
  () =>
    scenario(async ({ request, services }) => {
      const collection = 'models/categories/documents',
        locale = 'en'
      const { result } = await request(
        collection,
        'POST',
        { locale, data: { name: 'Markets', slug: 'markets', identifier: 'markets' } },
        201,
      )
      const path = collection + '/' + result.id
      const read = (stage) =>
        services.api.findById({ model: 'categories', id: result.id, locale, stage })
      expect(await read('published')).toBeNull()
      expect(await read('draft')).toMatchObject({ name: 'Markets', version: result.version })
      const { result: live } = await request(path + '/publish', 'POST', {
        locale,
        expectedVersion: result.version,
      })
      const edit = {
        locale,
        scope: 'localized',
        expectedVersion: live.version,
        data: { name: 'Shares' },
      }
      await request(path, 'PATCH', { ...edit, scope: 'shared' }, 400)
      const { result: draft } = await request(path, 'PATCH', edit)
      await request(path, 'PATCH', { ...edit, data: { name: 'Lost update' } }, 409)
      expect(await read('draft')).toMatchObject({
        name: 'Shares',
        slug: 'markets',
        version: draft.version,
      })
      expect(await read('published')).toMatchObject({ name: 'Markets' })
      const admin = '/api/admin/' + path
      expect((await request(admin + '?locale=en&stage=draft')).document.name).toBe('Shares')
      expect((await request(admin + '?locale=en&stage=published')).document.name).toBe('Markets')
      await request(path + '/revisions?limit=101', 'GET', undefined, 400)
      const history = await request(path + '/revisions?locale=en&limit=1')
      expect(history.result.totalDocs).toBeGreaterThan(1)
      const { result: restored } = await request(path + '/discard-draft', 'POST', {
        locale,
        expectedVersion: draft.version,
      })
      expect(await read('draft')).toMatchObject({ name: 'Markets', version: restored.version })
      await request(path + '/unpublish', 'POST', { locale, expectedVersion: restored.version })
      expect(await read('published')).toBeNull()
      expect((await read('draft')).name).toBe('Markets')
    }),
  120000,
)

test(
  'bulk preview binds literal replacements to selected versions and protects reviewed publication transitions',
  () =>
    scenario(async ({ dashboard, services }) => {
      const client = await dashboard()
      const model = 'categories',
        locale = 'en'
      const create = async (name, slug) =>
        (await client.createDocument(model, { locale, data: { name, slug, identifier: slug } }))
          .document
      const first = await create('Q.1 and q.1', 'first')
      const second = await create('QX1', 'second')
      const ids = [first.id, second.id]
      const read = (id, stage = 'draft') => services.api.findById({ model, id, locale, stage })
      const change = {
        kind: 'replace',
        field: 'name',
        locale,
        find: 'Q.1',
        replacement: 'Q2',
        caseSensitive: false,
      }
      const preview = await client.changeCollection(model, ids, change)
      expect(preview.records).toMatchObject([
        { id: first.id, status: 'ready', after: 'Q2 and Q2', matches: 2 },
        { id: second.id, status: 'unchanged' },
      ])
      expect((await read(first.id)).name).toBe(first.name)
      const reviewed = { token: preview.token, confirmShared: false }
      await expect(
        client.changeCollection(model, ids, { ...change, replacement: 'Other' }, reviewed),
      ).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      await client.updateDocument(model, second.id, {
        locale,
        scope: 'localized',
        expectedVersion: second.version,
        data: { name: 'New q.1' },
        mode: 'autosave',
      })
      await expect(client.changeCollection(model, ids, change, reviewed)).rejects.toMatchObject({
        code: 'CONCURRENCY_CONFLICT',
      })
      expect((await read(first.id)).name).toBe(first.name)
      async function apply(input) {
        const { token } = await client.changeCollection(model, ids, input)
        const execution = await client.changeCollection(model, ids, input, {
          token,
          confirmShared: true,
        })
        expect(execution.records.map((row) => row.status)).toEqual(['completed', 'completed'])
      }
      await apply(change)
      expect((await read(first.id)).name).toBe('Q2 and Q2')
      expect((await read(second.id)).name).toBe('New Q2')
      await apply({ kind: 'publish-all' })
      expect((await read(first.id, 'published')).name).toBe('Q2 and Q2')
      await apply({ kind: 'set', locale, field: 'name', value: 'Revised' })
      expect((await read(second.id, 'published')).name).toBe('New Q2')
      await apply({ kind: 'publish', locale })
      expect((await read(second.id, 'published')).name).toBe('Revised')
      await apply({ kind: 'unpublish', locale })
      expect(await read(first.id, 'published')).toBeNull()
      for (const invalid of [
        { ...change, locale: 'xx' },
        { ...change, field: 'identifier' },
        { ...change, find: '' },
        { kind: 'trash', locale },
        { kind: 'publish' },
        { kind: 'set', field: 'name', locale, value: 12 },
      ]) {
        await expect(client.changeCollection(model, ids, invalid)).rejects.toMatchObject({
          code: 'INVALID_OPERATION',
        })
      }
      await expect(
        client.changeCollection(model, [first.id, first.id], change),
      ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await apply({ kind: 'trash' })
      expect(await read(first.id)).toBeNull()
      expect((await client.listTrash({ model, page: 1 })).total).toBe(2)
    }),
  120000,
)

test(
  'Dashboard history and trash restore the reviewed version without reviving stale edits',
  () =>
    scenario(async ({ dashboard }) => {
      const client = await dashboard()
      const model = 'categories',
        locale = 'en'
      const { document } = await client.createDocument(model, {
        locale,
        data: { name: 'Initial', slug: 'initial', identifier: 'initial' },
      })
      const id = document.id
      const { document: edited } = await client.updateDocument(model, id, {
        locale,
        scope: 'localized',
        data: { name: 'Changed' },
        expectedVersion: document.version,
      })
      const results = await client.listDocuments(model, {
        locale,
        page: 1,
        limit: 10,
        search: 'Changed',
      })
      expect(results.docs).toMatchObject([{ id, name: 'Changed' }])
      const history = await client.getRevisions(model, id, locale)
      const original = history.docs.find(
        (item) => item.locale === locale && item.version === document.version,
      )
      expect(original).toBeDefined()
      const revision = await client.getRevision(model, id, original.id)
      expect(revision.snapshot).toMatchObject({ name: 'Initial' })
      await client.saveRevisionCheckpoint(model, id, original.id, 'First draft')
      expect(JSON.stringify(await client.getRevisionCheckpoint(model, id, original.id))).toContain(
        'First draft',
      )
      const { document: restored } = await client.restoreRevision(model, id, original.id, {
        locale,
        expectedVersion: edited.version,
      })
      expect(restored.name).toBe('Initial')
      const { trashReceipt } = await client.moveToTrash(model, id, restored.version)
      expect((await client.listTrash({ model, page: 1 })).entries).toMatchObject([
        { id, trashedAt: trashReceipt.trashedAt },
      ])
      const receipt = {
        model,
        id,
        trashedAt: trashReceipt.trashedAt,
        expectedVersion: trashReceipt.version,
      }
      await expect(
        client.restoreTrash({ ...receipt, expectedVersion: restored.version }),
      ).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await client.restoreTrash(receipt)).toBe(true)
      expect((await client.listTrash({ model, page: 1 })).total).toBe(0)
      expect((await client.getDocument(model, id, locale)).document.name).toBe('Initial')
    }),
  120000,
)

test(
  'locale policy conflicts and missing translations never overwrite the existing locale',
  () =>
    scenario(async ({ dashboard }) => {
      const client = await dashboard()
      const model = 'categories'
      const code = 'nl'
      await client.registerLocale({ code, label: 'Dutch' })
      expect(await client.updateLocale({ code, label: 'Nederlands' })).toMatchObject({
        code,
        label: 'Nederlands',
      })
      const initial = await client.getModelLocalePolicy(model)
      const selected = { mode: 'selected', locales: ['en', code] }
      await client.setModelLocalePolicy(model, selected, initial.policy)
      await expect(
        client.setModelLocalePolicy(model, { mode: 'selected', locales: ['en'] }, initial.policy),
      ).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect((await client.getModelLocalePolicy(model)).policy).toEqual(selected)
      const { document } = await client.createDocument(model, {
        locale: 'en',
        data: { name: 'Weather', identifier: 'weather', slug: 'weather' },
      })
      const id = document.id
      const change = { kind: 'set', field: 'name', value: 'Overwrite', locale: code }
      expect((await client.changeCollection(model, [id], change)).records).toMatchObject([
        { id, status: 'blocked' },
      ])
      const { document: translation } = await client.createLocale(model, id, {
        locale: code,
        expectedVersion: document.version,
        data: { name: 'Weer', slug: 'weer' },
      })
      expect(translation).toMatchObject({ name: 'Weer', identifier: 'weather' })
      expect((await client.getDocument(model, id, 'en')).document.name).toBe('Weather')
      const publication = await client.publishAll(model, id, translation.version, true)
      expect(publication.publishedLocales.sort()).toEqual(['en', code])
      await expect(client.deleteLocale(model, id, code, publication.version)).rejects.toMatchObject(
        { code: 'RELATIONSHIP_CONFLICT' },
      )
      expect(
        (await client.getDocument(model, id, code, undefined, 'published')).document.name,
      ).toBe('Weer')
      await client.lifecycleAction(model, id, 'unpublish', {
        locale: code,
        expectedVersion: publication.version,
      })
      const current = await client.getDocument(model, id, code)
      expect(await client.deleteLocale(model, id, code, current.document.version)).toBe(true)
      expect(
        (await client.getDocument(model, id, 'en', undefined, 'published')).document.name,
      ).toBe('Weather')
      expect((await client.resetModelLocalePolicy(model, selected)).policy).toEqual({ mode: 'all' })
    }),
  120000,
)
