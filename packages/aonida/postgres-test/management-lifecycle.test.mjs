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
      async function login(address) {
        const response = await authentication.handle(
          new Request(origin + '/api/auth/sign-in/email', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({ email: address, password }),
          }),
          '127.0.0.1',
        )
        expect(response.status).toBe(200)
        return client(
          response.headers
            .getSetCookie()
            .map((value) => value.split(';', 1)[0])
            .join('; '),
        )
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
