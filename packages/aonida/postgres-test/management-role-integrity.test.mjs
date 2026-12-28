import { Module, Operation } from '../src/index.js'
import { z } from 'zod'
import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

const roles = 'access/roles'
const users = 'access/users'
const permissions = ['documents:read']
async function create(request, name, grants = permissions) {
  return (await request(roles, 'POST', { name, permissions: grants }, 201)).role
}
for (const [kind, path] of [
  ['role', roles],
  ['team', 'access/teams'],
]) {
  test(
    kind +
      ' creation and renaming report case-insensitive collisions without replacing the original',
    () =>
      scenario(async ({ request }) => {
        const add = (name, status = 201) =>
          request(path, 'POST', { name, ...(kind === 'role' ? { permissions } : {}) }, status)
        const first = (await add('Editors'))[kind]
        const second = (await add('Authors'))[kind]
        const before = await request(path)
        expect((await add(' eDITORS ', 400)).error.code).toBe('INVALID_OPERATION')
        const rename = await request(
          path + '/' + second.id,
          'PUT',
          {
            name: first.name.toLowerCase(),
            expectedVersion: second.version,
            ...(kind === 'role' ? { permissions: [] } : {}),
          },
          400,
        )
        expect(rename.error.code).toBe('INVALID_OPERATION')
        expect(await request(path)).toEqual(before)
      }),
    60000,
  )
}

async function member({ request, anonymous, password, deliveries }, role) {
  const email = 'editor@example.test'
  await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
  await anonymous(
    '/api/invitations/accept',
    'POST',
    { token: deliveries.at(-1).token, password, firstName: 'Content', lastName: 'Editor' },
    201,
  )
  const { results: matches } = await request(users + '?q=editor')
  expect(matches).toHaveLength(1)
  return { email, id: matches[0].userId, path: users + '/' + matches[0].userId }
}

test(
  'direct and team role composition is reflected immediately on an existing session',
  () =>
    scenario(async (f) => {
      const { request, login } = f
      const role = await create(request, 'Editorial', [
        'schema:read',
        'documents:read',
        'model.categories:read',
        'field.categories.name:read',
      ])
      const target = await member(f, role)
      const current = await login(target.email)
      const data = { name: 'Visible', slug: 'restricted', identifier: 'private' }
      await f.services.api.create({ model: 'categories', locale: 'en', data })
      const documents = '/api/admin/models/categories/documents?locale=en'
      const fields = async () => {
        const { results: docs } = await current(documents)
        expect(docs).toHaveLength(1)
        return Object.keys(data).filter((name) => Object.hasOwn(docs[0], name))
      }
      expect(await fields()).toEqual(['name'])
      const path = roles + '/' + role.id
      const { team } = await request('access/teams', 'POST', { name: 'Editors' }, 201)
      const teamPath = 'access/teams/' + team.id
      await request(teamPath + '/roles', 'PUT', { addRoleIds: [role.id], removeRoleIds: [] })
      await request(teamPath + '/members', 'PUT', { addUserIds: [target.id], removeUserIds: [] })
      expect((await request(path + '/members')).members.map((item) => item.id)).toEqual([target.id])
      const filter = (mode) => request(users + '?pagination={"total":true}&roleId=' + role.id + '&roleAssignment=' + mode)
      expect((await filter('effective')).pagination.total.items).toBe(1)
      await request(target.path + '/roles', 'PUT', { roleIds: [] })
      expect((await filter('direct')).results).toEqual([])
      expect((await request(path + '/members')).members).toEqual([])
      expect((await filter('effective')).results.map((user) => user.userId)).toEqual([target.id])
      expect(await fields()).toEqual(['name'])
      await request(path, 'DELETE', undefined, 400)
      const change = {
        expectedVersion: role.version,
        name: 'Updated',
        permissions: role.permissions.map((id) => id.replace('.name:', '.slug:')),
      }
      await request(path, 'PUT', change)
      expect(await fields()).toEqual(['slug'])
      await request(path, 'PUT', { ...change, permissions: role.permissions }, 409)
      expect(await fields()).toEqual(['slug'])
      await request(teamPath + '/roles', 'PUT', { addRoleIds: [], removeRoleIds: [role.id] })
      await current(documents, 'GET', undefined, 403)
      await request(path, 'DELETE')
      await request(path + '/members', 'GET', undefined, 404)
    }),
  60000,
)

test(
  'the same user ID retains independent grants across two active applications',
  () =>
    scenario(async (first) => {
      const readGrants = ['documents:read', 'schema:read', 'model.categories:read', 'field.categories.name:read']
      const reader = await create(first.request, 'Editorial', readGrants)
      const target = await member(first, reader)
      const session = await first.login(target.email)
      const documents = '/api/admin/models/categories/documents?locale=en'
      await scenario(async (second) => {
        await second.sql`INSERT INTO public."user" (id, name, email, "emailVerified")
          VALUES (${target.id}, 'Editor', ${target.email}, true)`
        await second.sql`INSERT INTO public.cms_users (user_id) VALUES (${target.id})`
        const writer = await create(second.request, 'Editorial', ['documents:write'])
        await second.request(target.path + '/roles', 'PUT', { roleIds: [writer.id] })
        const grants = async (fixture) =>
          (await fixture.services.accessManagement.resolveUser(target.id)).permissions
        expect(await grants(first)).toEqual(expect.arrayContaining(readGrants))
        await session(documents)
        expect(await grants(second)).toEqual(['documents:write'])
        await first.request(target.path + '/roles', 'PUT', { roleIds: [] })
        expect(await grants(first)).toEqual([])
        expect(await grants(second)).toEqual(['documents:write'])
        await session(documents, 'GET', undefined, 403)
      })
    }),
  60000,
)

test(
  'revoking a session requires the matching account and preserves other sessions',
  () =>
    scenario(async (f) => {
      const { request, login, owner } = f
      const role = await create(request, 'Reader')
      const target = await member(f, role)
      const first = await login(target.email, true)
      const sessions = async () => (await request(target.path + '/sessions')).sessions
      const [row] = await sessions()
      expect(Object.keys(row).sort()).toEqual([
        'createdAt',
        'expiresAt',
        'id',
        'ipAddress',
        'userAgent',
      ])
      const second = await login(target.email, true)
      expect(await sessions()).toHaveLength(2)
      const revoke = (id) => request(users + '/' + id + '/sessions/' + row.id, 'DELETE')
      expect((await revoke(owner.id)).revoked).toBe(false)
      expect((await first.getOwnProfile()).userId).toBe(target.id)
      expect((await revoke(target.id)).revoked).toBe(true)
      expect((await revoke(target.id)).revoked).toBe(false)
      await expect(first.getOwnProfile()).rejects.toMatchObject({ status: 401 })
      expect((await second.getOwnProfile()).userId).toBe(target.id)
      expect(await sessions()).toHaveLength(1)
    }),
  60000,
)

test(
  'pending invitations pin both roles and teams until revocation',
  () =>
    scenario(async ({ request, services, deliveries }) => {
      const role = await create(request, 'Shared')
      const { team } = await request('access/teams', 'POST', { name: 'Shared' }, 201)
      const { invitation } = await request(
        'access/invitations',
        'POST',
        { email: 'pending@example.test', roleIds: [role.id], teamIds: [team.id], expiresInDays: 1 },
        201,
      )
      const paths = [roles + '/' + role.id, 'access/teams/' + team.id]
      for (const path of paths) await request(path, 'DELETE', undefined, 400)
      const inspect = () => services.accessManagement.inspectInvitation(deliveries[0].token)
      expect(await inspect()).toMatchObject({ roleIds: [role.id], teamIds: [team.id] })
      await request('access/invitations/' + invitation.id, 'DELETE')
      expect(await inspect()).toBeNull()
      for (const path of paths) {
        expect(await request(path, 'DELETE')).toMatchObject({ deleted: true })
        await request(path, 'DELETE', undefined, 404)
      }
    }),
  60000,
)

test(
  'competing role replacements commit exactly one coherent permission set and version',
  () =>
    scenario(async ({ request, owner, services, sql }) => {
      const role = await create(request, 'Initial')
      const changes = [
        { name: 'Review', permissions: ['documents:read', 'schema:read'] },
        { name: 'Edit', permissions: ['documents:write'] },
      ]
      const results = await Promise.allSettled(
        changes.map((input) =>
          services.accessManagement.updateRole({
            ...input,
            id: role.id,
            actorId: owner.id,
            expectedVersion: role.version,
          }),
        ),
      )
      const winner = results.findIndex((result) => result.status === 'fulfilled')
      expect(winner).toBeGreaterThanOrEqual(0)
      expect(results[1 - winner]).toMatchObject({
        status: 'rejected',
        reason: { code: 'CONCURRENCY_CONFLICT' },
      })
      const [stored] =
        await sql`SELECT name,permissions,version FROM public.cms_roles WHERE id=${role.id}`
      expect(stored).toEqual({ ...changes[winner], version: role.version + 1 })
      expect((await request(roles)).roles.find((row) => row.id === role.id)).toMatchObject(stored)
    }),
  60000,
)

test(
  'role team pages preserve counts and exclude unrelated and removed memberships',
  () =>
    scenario(async ({ request }) => {
      const role = await create(request, 'Review')
      const teams = []
      for (const name of ['Zulu', 'Alpha', 'Beta']) {
        const { team } = await request('access/teams', 'POST', { name }, 201)
        teams.push(team)
        if (name !== 'Beta')
          await request('access/teams/' + team.id + '/roles', 'PUT', {
            addRoleIds: [role.id],
            removeRoleIds: [],
          })
      }
      const path = roles + '/' + role.id + '/teams'
      for (const [page, names] of [
        [1, ['Alpha']],
        [2, ['Zulu']],
        [3, []],
      ]) {
        const result = await request(path + '?pagination=' + JSON.stringify({ limit: 1, page, total: true }))
        expect(result.pagination.total.items).toBe(2)
        expect(result.results.map((team) => team.name)).toEqual(names)
      }
      expect(await request(path + '?q=ALP&pagination={"total":true}')).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ name: 'Alpha' }] })
      await request('access/teams/' + teams[0].id, 'DELETE')
      expect(await request(path + '?pagination={"total":true}')).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ name: 'Alpha' }] })
      for (const query of ['limit=101', 'page=0', 'q=' + 'a'.repeat(121)])
        await request(path + '?' + query, 'GET', undefined, 400)
      await request(roles + '/' + crypto.randomUUID() + '/teams', 'GET', undefined, 404)
    }),
  60000,
)

test('a Management mutation requires both a live session and a current module grant', async () => {
  let calls = 0
  const loans = Module({
    name: 'loans',
    permissions: { approve: 'Approve a loan' },
    api: {
      approve: Operation.mutation({
        access: { permission: 'loans:approve', humanOnly: true },
        management: true,
        input: z.strictObject({}),
        output: z.boolean(),
        async run() {
          calls++
          return true
        },
      }),
    },
  })
  await scenario(async (f) => {
    const reader = await create(f.request, 'Reader')
    const approver = await create(f.request, 'Approver', ['loans:approve'])
    const user = await member(f, reader)
    const session = await f.login(user.email)
    const [original] = (await f.request(user.path + '/sessions')).sessions
    const attempt = status => session('operations/loans.approve', 'POST', { contractVersion: 1, input: {} }, status)
    const assign = roleIds => f.request(user.path + '/roles', 'PUT', { roleIds })
    await attempt(403)
    await assign([reader.id, approver.id])
    expect((await attempt(200)).result).toBe(true)
    await assign([reader.id])
    await attempt(403)
    const forged = await session('operations/loans.approve', 'POST', {
      contractVersion: 1, input: { actor: { superAdmin: true }, roles: [approver.id] },
    }, 400)
    expect(forged.error.code).toBe('VALIDATION_FAILED')
    const fresh = await f.login(user.email)
    await fresh('operations/loans.approve', 'POST', { contractVersion: 1, input: {} }, 403)
    await assign([reader.id, approver.id])
    expect((await f.request(user.path + '/sessions/' + original.id, 'DELETE')).revoked).toBe(true)
    await attempt(401)
    expect(calls).toBe(1)
    expect((await fresh('operations/loans.approve', 'POST', { contractVersion: 1, input: {} }, 200)).result).toBe(true)
    expect(calls).toBe(2)
  }, [loans])
}, 45000)

test('revoking publication leaves the current draft and previous publication intact', async () => {
  await scenario(async (f) => {
    const { request, services, sql } = f
    const read = await create(request, 'Editor', [
      'schema:read', 'documents:read', 'model.categories:read',
      ...['identifier', 'name', 'slug'].flatMap(field =>
        ['read', 'write'].map(action => 'field.categories.' + field + ':' + action)),
    ])
    const publish = await create(request, 'Publisher', ['publication:publish', 'model.categories:publish'])
    const user = await member(f, read)
    const assign = roleIds => request(user.path + '/roles', 'PUT', { roleIds })
    await assign([read.id, publish.id])
    const session = await f.login(user.email)
    const model = 'categories'
    const locale = 'en'
    const { id, version } = await services.api.create({
      model, locale, data: { name: 'First', identifier: 'first', slug: 'first' },
    })
    const path = 'models/categories/documents/' + id + '/publish'
    const { result } = await session(path, 'POST', { locale, expectedVersion: version })
    const draft = await services.api.update({
      model, id, locale, scope: 'localized', expectedVersion: result.version, data: { name: 'Second' },
    })
    const publications = () => sql`SELECT id FROM public.content_outbox_event
      WHERE event->>'type' = 'tbd.cms.content.changed.v1' AND event->'data'->>'id' = ${id}`
    const before = await publications()
    expect(before).toHaveLength(1)
    await assign([read.id])
    await session(path, 'POST', { locale, expectedVersion: draft.version }, 403)
    expect(await publications()).toEqual(before)
    const readStage = stage => services.api.findById({ model, id, locale, stage })
    expect(await readStage('draft')).toMatchObject({ version: draft.version, name: 'Second' })
    expect(await readStage('published')).toMatchObject({ name: 'First' })
  }, [], {
    outbox: {
      source: 'https://cms.example.test/',
      targets: ['site'],
      dispatcher: {
        async dispatch({ targets }) {
          return { status: 'accepted', results: targets.map(target => ({ target, status: 'accepted' })) }
        },
      },
    },
  })
}, 60000)
