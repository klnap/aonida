import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

const bulkRoles = 'access/users/roles/bulk'
const memberships = 'access/memberships/bulk'

async function setup({ request, authentication, deliveries, services, password }) {
  const role = async (name, permissions) =>
    (await request('access/roles', 'POST', { name, permissions }, 201)).role.id
  const reader = await role('Reader', ['documents:read'])
  const writer = await role('Writer', ['documents:write'])
  async function invite(firstName) {
    const email = firstName.toLowerCase() + '@example.test'
    const identity = { firstName, lastName: 'Member' }
    await request('access/invitations', 'POST', { email, roleIds: [reader], expiresInDays: 1 }, 201)
    const userId = await authentication.establishInvitedAccount({ ...identity, email, password })
    await services.accessManagement.acceptInvitation({
      ...identity,
      userId,
      token: deliveries.at(-1).token,
    })
    return userId
  }
  const alice = await invite('Alice')
  const bob = await invite('Bob')
  const access = (userId) => services.accessManagement.resolveUser(userId)
  return { reader, writer, alice, bob, access }
}

test(
  'direct role replacement is atomic for missing identities and preserves inherited roles',
  () =>
    scenario(async (fixture) => {
      const { request } = fixture
      const { reader, writer, alice, bob, access } = await setup(fixture)
      const { team } = await request('access/teams', 'POST', { name: 'Archive' }, 201)
      const path = 'access/teams/' + team.id
      await request(path + '/roles', 'PUT', { addRoleIds: [reader], removeRoleIds: [] })
      await request(path + '/members', 'PUT', { addUserIds: [alice], removeUserIds: [] })
      const replace = { userIds: [alice, bob], addRoleIds: [writer], removeRoleIds: [reader] }
      for (const invalid of [
        { userIds: [alice, crypto.randomUUID()] },
        { addRoleIds: [writer, crypto.randomUUID()] },
      ]) {
        await request(bulkRoles, 'PUT', { ...replace, ...invalid }, 404)
        for (const id of [alice, bob])
          expect((await access(id)).directRoles.map((r) => r.id)).toEqual([reader])
      }
      await request(bulkRoles, 'PUT', replace)
      const first = await access(alice)
      expect(first.directRoles.map((r) => r.id)).toEqual([writer])
      expect(first.effectiveRoleAssignments).toContainEqual(
        expect.objectContaining({
          role: expect.objectContaining({ id: reader }),
          direct: false,
          teams: [{ id: team.id, name: team.name }],
        }),
      )
      expect((await access(bob)).permissions).toEqual(['documents:write'])
    }),
  120000,
)

test(
  'bulk team moves reject mixed missing and conflicting pairs without partial grants or removals',
  () =>
    scenario(async (fixture) => {
      const { request } = fixture
      const { alice, bob, writer, access } = await setup(fixture)
      const team = async (name) => (await request('access/teams', 'POST', { name }, 201)).team.id
      const old = await team('Archive')
      const next = await team('Editorial')
      await request('access/teams/' + next + '/roles', 'PUT', {
        addRoleIds: [writer],
        removeRoleIds: [],
      })
      const original = { userId: alice, teamId: old }
      await request(memberships, 'PUT', { add: [original], remove: [] })
      const move = {
        add: [alice, bob].map((userId) => ({ userId, teamId: next })),
        remove: [original],
      }
      const teams = async (id) =>
        (await request('access/users/' + id + '/teams')).results.map((t) => t.id)
      for (const [invalid, status] of [
        [{ userId: alice, teamId: crypto.randomUUID() }, 404],
        [{ userId: crypto.randomUUID(), teamId: old }, 404],
        [original, 400],
      ]) {
        await request(memberships, 'PUT', { ...move, add: [...move.add, invalid] }, status)
        expect(await teams(alice)).toEqual([old])
        expect(await teams(bob)).toEqual([])
        expect((await access(alice)).permissions).not.toContain('documents:write')
      }
      await request(memberships, 'PUT', move)
      for (const id of [alice, bob]) {
        expect(await teams(id)).toEqual([next])
        expect((await access(id)).permissions).toContain('documents:write')
      }
      expect((await request('access/teams/' + old + '/members?pagination={"total":true}')).pagination.total.items).toBe(0)
    }),
  120000,
)

test(
  'delegated managers see only grantable roles and lose delegation on their current session',
  () =>
    scenario(async (fixture) => {
      const { request, login } = fixture
      const { reader, writer, alice, bob, access } = await setup(fixture)
      const { role } = await request(
        'access/roles',
        'POST',
        {
          name: 'Team manager',
          permissions: ['teams:read', 'teams:write'],
        },
        201,
      )
      const change = { userIds: [alice], addRoleIds: [role.id], removeRoleIds: [] }
      await request(bulkRoles, 'PUT', change)
      const manager = await login('alice@example.test')
      const options = (await manager('access/team-role-options')).roles.map((r) => r.id)
      expect(options).toContain(reader)
      expect(options).not.toContain(writer)
      const { team } = await request('access/teams', 'POST', { name: 'Editing' }, 201)
      const path = 'access/teams/' + team.id
      const roles = { addRoleIds: [writer], removeRoleIds: [] }
      await manager(path + '/roles', 'PUT', roles, 400)
      expect((await request(path + '/roles')).roles).toEqual([])
      await request(path + '/roles', 'PUT', roles)
      const grant = { add: [{ userId: bob, teamId: team.id }], remove: [] }
      await manager(memberships, 'PUT', grant, 400)
      expect((await access(bob)).permissions).toEqual(['documents:read'])
      await request(bulkRoles, 'PUT', { ...change, addRoleIds: [writer] })
      await manager(memberships, 'PUT', grant)
      expect((await access(bob)).permissions).toContain('documents:write')
      await request(bulkRoles, 'PUT', { ...change, addRoleIds: [], removeRoleIds: [role.id] })
      await manager(memberships, 'PUT', { add: [], remove: grant.add }, 403)
      expect((await access(bob)).permissions).toContain('documents:write')
    }),
  120000,
)

test(
  'team candidate search respects current grants, bounds and the member projection',
  () =>
    scenario(async (fixture) => {
      const { request, login } = fixture
      const { alice, bob } = await setup(fixture)
      const client = await login('alice@example.test', true)
      const candidates = (input) => client.listAccessTeamCandidates(input)
      await expect(candidates({ query: 'bob' })).rejects.toMatchObject({ status: 403 })
      const { role } = await request(
        'access/roles',
        'POST',
        { name: 'Membership editor', permissions: ['teams:read', 'teams:write'] },
        201,
      )
      const assign = (addRoleIds, removeRoleIds) =>
        request(bulkRoles, 'PUT', { userIds: [alice], addRoleIds, removeRoleIds })
      await assign([role.id], [])
      expect(await candidates({ query: '  BOB@Example.test ' })).toEqual([
        { userId: bob, name: 'Bob Member', email: 'bob@example.test', status: 'active' },
      ])
      expect((await candidates({ query: 'Member', limit: 1 })).map((user) => user.userId)).toEqual([
        alice,
      ])
      expect(await candidates({ query: 'unmatched' })).toEqual([])
      for (const input of [{ limit: 0 }, { limit: 101 }, { query: 'x'.repeat(121) }]) {
        await expect(candidates(input)).rejects.toMatchObject({ status: 400 })
      }
      await assign([], [role.id])
      await expect(candidates({ query: 'bob' })).rejects.toMatchObject({ status: 403 })
    }),
  30000,
)

test(
  'inherited delegation expires on the same session and rejects a mixed transfer atomically',
  () =>
    scenario(async (fixture) => {
      const { request, login } = fixture
      const { alice, bob, writer, access } = await setup(fixture)
      const { role } = await request(
        'access/roles',
        'POST',
        { name: 'Coordinator', permissions: ['teams:read', 'teams:write'] },
        201,
      )
      await request(bulkRoles, 'PUT', {
        userIds: [alice],
        addRoleIds: [role.id],
        removeRoleIds: [],
      })
      const create = async (name) => (await request('access/teams', 'POST', { name }, 201)).team.id
      const source = await create('Source')
      const destination = await create('Destination')
      const staff = await create('Staff')
      const setWriter = (id, enable) =>
        request('access/teams/' + id + '/roles', 'PUT', {
          addRoleIds: enable ? [writer] : [],
          removeRoleIds: enable ? [] : [writer],
        })
      await setWriter(staff, true)
      await setWriter(destination, true)
      const inherited = { userId: alice, teamId: staff }
      const original = { userId: bob, teamId: source }
      await request(memberships, 'PUT', { add: [inherited, original], remove: [] })
      const manager = await login('alice@example.test')
      const options = async () => (await manager('access/team-role-options')).roles.map((r) => r.id)
      expect(await options()).toContain(writer)
      await setWriter(staff, false)
      expect(await options()).not.toContain(writer)
      const transfer = { add: [{ userId: bob, teamId: destination }], remove: [original] }
      await manager(memberships, 'PUT', transfer, 400)
      expect((await access(bob)).teamMemberships.map((t) => t.id)).toEqual([source])
      await setWriter(staff, true)
      await manager(memberships, 'PUT', transfer)
      expect((await access(bob)).teamMemberships.map((t) => t.id)).toEqual([destination])
      expect((await access(bob)).permissions).toContain('documents:write')
    }),
  60000,
)

test(
  'role directories count each user once across teams and distinguish direct grants',
  () =>
    scenario(async (fixture) => {
      const { request } = fixture
      const { alice, bob, writer } = await setup(fixture)
      const ids = []
      for (const name of ['West', 'East']) {
        const { team } = await request(
          'access/teams',
          'POST',
          { name, description: name + ' region' },
          201,
        )
        ids.push(team.id)
        await request('access/teams/' + team.id + '/roles', 'PUT', {
          addRoleIds: [writer],
          removeRoleIds: [],
        })
      }
      await request(memberships, 'PUT', {
        add: ids.map((teamId) => ({ teamId, userId: alice })),
        remove: [],
      })
      await request(bulkRoles, 'PUT', { userIds: [bob], addRoleIds: [writer], removeRoleIds: [] })
      const teams = 'access/roles/' + writer + '/teams'
      expect(await request(teams + '?q=REGION&pagination={"total":true,"page":2,"limit":1}')).toMatchObject({
        pagination: { total: { items: 2 } },
        results: [{ id: ids[0], memberCount: 1 }],
      })
      expect(await request(teams + '?pagination={"total":true,"page":3,"limit":1}')).toMatchObject({ pagination: { total: { items: 2 } }, results: [] })
      const users = 'access/users?roleId=' + writer
      for (const [filters, expected] of [
        ['&roleAssignment=direct', [bob]],
        ['&roleAssignment=effective', [alice, bob]],
        ['&withoutTeams=true', [bob]],
        ['&teamId=' + ids[1], [alice]],
        ['&roleAssignment=direct&teamId=' + ids[0], []],
      ]) {
        const page = await request(users + filters + '&pagination={"total":true}')
        expect(page.pagination.total.items).toBe(expected.length)
        expect(page.results.map((u) => u.userId)).toEqual(expected)
      }
      await request(users + '&withoutTeams=true&teamId=' + ids[0], 'GET', undefined, 400)
    }),
  60000,
)

test(
  'Dashboard team edits reject stale versions and refresh both sides of the directory',
  () =>
    scenario(async (fixture) => {
      const { alice, writer } = await setup(fixture)
      const client = await fixture.dashboard()
      const original = await client.createAccessTeam({ name: 'Review', description: 'Original' })
      const changes = {
        name: 'Research & Editing',
        description: 'Current',
        expectedVersion: original.version,
      }
      const current = await client.updateAccessTeam(original.id, changes)
      await expect(
        client.updateAccessTeam(original.id, { ...changes, name: 'Stale' }),
      ).rejects.toMatchObject({ status: 409 })
      const page = { page: 1, limit: 10 }
      const filter = { ...page, query: '& Edit' }
      expect(await client.listAccessTeams(filter)).toMatchObject({ pagination: { total: { items: 1 } }, results: [current] })
      await client.changeAccessTeamRoles(current.id, { addRoleIds: [writer], removeRoleIds: [] })
      await client.changeAccessUserTeams(alice, { addTeamIds: [current.id], removeTeamIds: [] })
      expect(
        await client.listAccessTeamMembers(current.id, { ...page, query: 'ALICE' }),
      ).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ userId: alice }] })
      for (const result of [
        await client.listAccessUserTeams(alice, filter),
        await client.listAccessRoleTeams(writer, filter),
      ]) {
        expect(result).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ id: current.id, memberCount: 1 }] })
      }
      const users = {
        ...page,
        query: 'Alice',
        roleId: writer,
        roleAssignment: 'effective',
        status: 'active',
      }
      expect(await client.listAccessUsers({ ...users, teamId: current.id })).toMatchObject({
        pagination: { total: { items: 1 } },
        results: [{ userId: alice }],
      })
      await client.changeAccessTeamMembers(current.id, { addUserIds: [], removeUserIds: [alice] })
      expect(await client.listAccessUsers(users)).toMatchObject({ pagination: { total: { items: 0 } }, results: [] })
      expect(
        await client.listAccessUsers({ ...page, query: 'Alice', withoutTeams: true }),
      ).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ userId: alice }] })
      await client.changeAccessTeamRoles(current.id, { addRoleIds: [], removeRoleIds: [writer] })
      await client.deleteAccessTeam(current.id)
      expect(await client.listAccessTeams(filter)).toMatchObject({ pagination: { total: { items: 0 } }, results: [] })
    }),
  60000,
)

test(
  'Dashboard invitation revocation invalidates the delivered link without revoking a replacement',
  () =>
    scenario(async ({ dashboard, deliveries, services }) => {
      const client = await dashboard()
      const permission = (await client.listAccessPermissions()).find(
        (item) => item.id === 'documents:read',
      )
      expect(permission).toBeDefined()
      const role = await client.createAccessRole({
        name: 'Reviewer',
        description: '',
        permissions: [permission.id],
      })
      const roles = await client.listAccessRoles()
      expect(roles).toContainEqual(role)
      const input = { email: 'reviewer@example.test', roleIds: [role.id], expiresInDays: 1 }
      const first = await client.createAccessInvitation(input)
      const token = deliveries.at(-1).token
      const inspect = (value) => services.accessManagement.inspectInvitation(value)
      expect(await inspect(token)).toMatchObject({ id: first.id })
      expect(await client.listAccessInvitations()).toMatchObject({ pagination: { total: { items: 1 } }, results: [first] })
      await client.revokeAccessInvitation(first.id)
      expect(await inspect(token)).toBeNull()
      expect(await client.listAccessInvitations()).toMatchObject({ pagination: { total: { items: 0 } }, results: [] })
      const second = await client.createAccessInvitation(input)
      await expect(client.revokeAccessInvitation(first.id)).rejects.toMatchObject({ status: 400 })
      expect(await inspect(token)).toBeNull()
      expect(await inspect(deliveries.at(-1).token)).toMatchObject({ id: second.id })
      expect(await client.listAccessInvitations('revoked')).toMatchObject({
        pagination: { total: { items: 1 } },
        results: [{ id: first.id, status: 'revoked' }],
      })
      expect(await client.listAccessInvitations()).toMatchObject({
        pagination: { total: { items: 1 } },
        results: [second],
      })
    }),
  60000,
)
