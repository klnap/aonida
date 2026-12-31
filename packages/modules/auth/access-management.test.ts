import { normalizePagination } from 'aonida/internal'
import { describe, expect, test } from 'vite-plus/test'
import type { AccessControlDatabaseOperations, DatabaseAdapter } from "aonida/database"
import { createAccessManagementAPI } from './access-management.js'
import { matchManagementOperation } from "aonida/contracts/management"
import { validateManagementInput } from "aonida"
import { PermissionRegistry } from './permissions.js'

const roles = [
  { id: 'editor', name: 'Editor', description: '', permissions: ['documents:read', 'documents:write', 'unknown:grant'], version: 1, createdAt: '', updatedAt: '' },
  { id: 'publisher', name: 'Publisher', description: '', permissions: ['documents:read', 'publication:publish'], version: 1, createdAt: '', updatedAt: '' },
]
const directAssignments = roles.map(role => ({ role, direct: true, teams: [] as { id: string; name: string }[] }))
let lastInvitationInput: { roleIds: readonly string[]; teamIds: readonly string[] } | undefined
const store = {
  async listRoles() { return roles },
  async getRole(id: string) { return roles.find(role => role.id === id) ?? null },
  async createRole() { return roles[0]! },
  async updateRole() { return roles[0]! },
  async deleteRole() { return 'deleted' as const },
  async listRoleMembers() { return [] },
  async listUsers() { return { results: [
    { userId: 'editor', email: 'editor@example.test', name: 'Editor', firstName: 'Test', lastName: 'User', profile: {}, status: 'active' as const, superAdmin: false, roles, teamMemberships: [], effectiveRoleAssignments: directAssignments, version: 1, createdAt: '', updatedAt: '' },
    { userId: 'inactive', email: 'inactive@example.test', name: 'Inactive', firstName: 'Test', lastName: 'User', profile: {}, status: 'inactive' as const, superAdmin: false, roles, teamMemberships: [], effectiveRoleAssignments: directAssignments, version: 1, createdAt: '', updatedAt: '' },
    { userId: 'owner', email: 'owner@example.test', name: 'Super Admin', firstName: 'Test', lastName: 'User', profile: {}, status: 'active' as const, superAdmin: true, roles, teamMemberships: [], effectiveRoleAssignments: directAssignments, version: 1, createdAt: '', updatedAt: '' },
    { userId: 'inherited', email: 'inherited@example.test', name: 'Inherited', firstName: 'Test', lastName: 'User', profile: {}, status: 'active' as const, superAdmin: false, roles: [], teamMemberships: [{ id: 'team-marketing', name: 'Marketing' }], effectiveRoleAssignments: [{ role: roles[0]!, direct: false, teams: [{ id: 'team-marketing', name: 'Marketing' }] }], version: 1, createdAt: '', updatedAt: '' },
  ], pagination: false as const } },
  async getUserProfile(id: string) {
    if (id === 'missing' || id === 'former-author') return null
    return { userId: id, email: id === 'replacement-author' ? 'author@example.test' : `${id}@example.test`, name: id === 'replacement-author' ? 'Former Author' : id, firstName: 'Test', lastName: 'User', profile: {}, status: id === 'inactive' ? 'inactive' as const : 'active' as const, superAdmin: id === 'owner', roles: [], teamMemberships: [], effectiveRoleAssignments: [], version: 1, createdAt: '', updatedAt: '' }
  },
  async listEligibleUsers() { return [{ id: 'editor', name: 'Editor', email: 'editor@example.test' }] },
  async listInvitations() { return { results: [], pagination: false as const } },
  async createInvitation(input: { id: string; email: string; roleIds: readonly string[]; teamIds: readonly string[]; tokenDigest: Uint8Array; expiresAt: string; actorId: string }) {
    lastInvitationInput = input
    return { id: input.id, email: input.email, roleIds: input.roleIds, teamIds: input.teamIds, status: 'pending' as const, expiresAt: input.expiresAt, createdAt: '', createdBy: input.actorId, acceptedAt: null }
  },
  async inspectInvitation() { return null },
  async revokeInvitation() { return 'not-found' as const },
  async acceptInvitation() { return 'invalid' as const },
  async updateUser() { throw new Error('not used') },
  async updateOwnUserProfile(input: { userId: string; firstName: string; lastName: string; profile: Readonly<Record<string, import("../../aonida/src/models/types.js").JsonValue>> }) {
    return { userId: input.userId, email: `${input.userId}@example.test`, name: `${input.firstName} ${input.lastName}`.trim(), firstName: input.firstName, lastName: input.lastName, profile: input.profile, status: 'active' as const, superAdmin: input.userId === 'owner', roles: [], teamMemberships: [], effectiveRoleAssignments: [], version: 2, createdAt: '', updatedAt: '' }
  },
  async setUserStatus() { throw new Error('not used') },
  async isActiveUser(id: string) { return (await this.getUserAuthorization(id))?.status === 'active' },
  async getUserAuthorization(id: string) {
    if (id === 'missing') return null
    if (id === 'inherited') return { userId: id, status: 'active' as const, superAdmin: false, roles: [], teamMemberships: [{ id: 'team-marketing', name: 'Marketing' }, { id: 'team-design', name: 'Design' }], effectiveRoleAssignments: [{ role: roles[0]!, direct: false, teams: [{ id: 'team-marketing', name: 'Marketing' }, { id: 'team-design', name: 'Design' }] }] }
    if (id === 'inactive-inherited') return { userId: id, status: 'inactive' as const, superAdmin: false, roles: [], teamMemberships: [{ id: 'team-marketing', name: 'Marketing' }], effectiveRoleAssignments: [{ role: roles[0]!, direct: false, teams: [{ id: 'team-marketing', name: 'Marketing' }] }] }
    return { userId: id, status: id === 'inactive' ? 'inactive' as const : 'active' as const, superAdmin: id === 'owner', roles: id === 'owner' ? [] : roles, teamMemberships: [], effectiveRoleAssignments: id === 'owner' ? [] : directAssignments }
  },
  async replaceUserRoles() { return 'updated' as const },
  async changeUserRoleAssignments() { return 'updated' as const },
  async changeUserMemberships() { return 'updated' as const },
  async listTeams() { return { results: [], pagination: false as const } },
  async createTeam(input: { id: string; name: string; description: string }) { return { ...input, memberCount: 0, version: 1, createdAt: '', updatedAt: '' } },
  async updateTeam() { return 'not-found' as const },
  async deleteTeam() { return 'not-found' as const },
  async listTeamMembers() { return { results: [], pagination: false as const } },
  async listTeamCandidates() { return [] },
  async listTeamRoles() { return [] },
  async listRoleTeams() { return { results: [], pagination: false as const } },
  async changeTeamRoles() { return 'updated' as const },
  async changeTeamMembers() { return 'updated' as const },
  async listUserTeams() { return 'user-not-found' as const },
  async changeUserTeams() { return 'updated' as const },
} satisfies AccessControlDatabaseOperations

test('campaign commands require their own version guards and complete checkpoint identities', () => {
  const memberId = 'c3eadeac-efc0-41fb-84c9-8074061e84c2'
  const patch = { action: 'patch', memberId, expectedMemberVersion: 1, patch: { title: 'Winter' } }
  expect(validateManagementInput('contentReleaseCampaign', patch)).toEqual(patch)
  for (const invalid of [
    { action: 'read' },
    { action: 'read', memberId: 'invalid' },
    { action: 'history', memberId, patch: {} },
    { action: 'patch', memberId, patch: {} },
    { action: 'discard', memberId, expectedVersion: 1 },
    { action: 'add', expectedVersion: 1, model: 'pages', scope: 'document', from: { kind: 'checkpoint', memberId } },
    { ...patch, actorId: memberId },
  ]) expect(() => validateManagementInput('contentReleaseCampaign', invalid)).toThrow('Invalid contentReleaseCampaign input')
})

describe('native access management', () => {
  const api = createAccessManagementAPI({ accessControl: store } as unknown as DatabaseAdapter, new PermissionRegistry())
  test('operation context refreshes active grants and rejects unavailable identities', async () => {
    const context = await api.operationContext('inherited', 'job-1')
    expect(context).toMatchObject({
      actor: { type: 'user', id: 'user:inherited' }, correlationId: 'job-1',
      authorization: { roles: ['editor'], superAdmin: false },
    })
    expect(context.authorization.permissions).toContain('documents:read')
    for (const id of ['inactive-inherited', 'missing'])
      await expect(api.operationContext(id, 'job-2')).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  })


  test('unions multiple role grants and drops unknown persisted permissions', async () => {
    const user = await api.resolveUser('editor')
    expect(user?.permissions).toContain('documents:write')
    expect(user?.permissions).toContain('publication:publish')
    expect(user?.permissions).not.toContain('unknown:grant')
    expect(await api.canUser('editor', 'documents:write')).toBe(true)
    expect(await api.canUser('editor', 'unknown:grant')).toBe(false)
  })

  test('lists effective grants from the already-loaded user and role snapshot', async () => {
    const result = await api.listUsers({ window: { plan: normalizePagination({ limit: 20, total: true }), binding: {}, secret: undefined } })
    expect(result.results[0]).toMatchObject({ userId: 'editor', email: 'editor@example.test', status: 'active' })
    expect(result.results[0]?.permissions).toContain('documents:write')
    expect(result.results[0]?.permissions).not.toContain('unknown:grant')
    expect(result.results[0]?.roles[0]?.permissions).not.toContain('unknown:grant')
    expect(result.results[1]?.permissions).toEqual([])
    expect(result.results[1]?.roles[0]?.permissions).not.toContain('unknown:grant')
    expect(result.results[2]?.permissions).toEqual(api.permissions.all().map(permission => permission.id))
    expect(result.results[3]).toMatchObject({ roles: [], effectiveRoleAssignments: [{ role: { id: 'editor' }, direct: false, teams: [{ id: 'team-marketing', name: 'Marketing' }] }], permissions: ['documents:read', 'documents:write'] })
  })

  test('inactive and missing identities receive no authority', async () => {
    expect((await api.resolveUser('inactive'))?.permissions).toEqual([])
    expect(await api.resolveUser('missing')).toBeNull()
    expect(await api.canUser('inactive', 'documents:read')).toBe(false)
    expect(await api.isEligibleRecipient('inactive')).toBe(false)
    expect(await api.isEligibleRecipient('missing')).toBe(false)
    expect(await api.isEligibleRecipient('editor')).toBe(true)
    expect(await api.lookupActiveUsers()).toEqual([{ id: 'editor', name: 'Editor', email: 'editor@example.test' }])
    await expect(api.lookupActiveUsers({ limit: 101 })).rejects.toThrow('at most 100 results')
  })

  test('resolves historical actors by stable user id, not a recycled name or email', async () => {
    await expect(api.resolveHistoricalActor('editor', 'user:inactive')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(await api.resolveHistoricalActor('owner', 'user:inactive')).toEqual({ id: 'user:inactive', name: 'inactive' })
    expect(await api.resolveHistoricalActor('owner', 'user:replacement-author')).toEqual({
      id: 'user:replacement-author',
      name: 'Former Author',
    })
    expect(await api.resolveHistoricalActor('owner', 'user:former-author')).toBeNull()
    for (const reference of ['Former Author', 'author@example.test', 'user:author@example.test', 'key:replacement-author'])
      expect(await api.resolveHistoricalActor('owner', reference)).toBeNull()
  })

  test('team-derived roles are effective once and retain their assignment provenance', async () => {
    const user = await api.resolveUser('inherited')
    expect(user?.directRoles).toEqual([])
    expect(user?.roles.map(role => role.id)).toEqual(['editor'])
    expect(user?.effectiveRoleAssignments).toMatchObject([{ role: { id: 'editor' }, direct: false, teams: [{ id: 'team-marketing' }, { id: 'team-design' }] }])
    expect(user?.permissions).toContain('documents:write')
    expect((await api.resolveUser('inactive-inherited'))?.permissions).toEqual([])
  })

  test('the protected Super Admin resolves all registered permissions and only Super Admin can mutate roles', async () => {
    const owner = await api.resolveUser('owner')
    expect(owner?.permissions).toEqual(api.permissions.all().map(permission => permission.id))
    await expect(api.createRole({ name: 'Reviewers', permissions: [], actorId: 'editor' })).rejects.toThrow('protected Super Admin')
  })

  test('self-service profile updates are identity-bound and allow the protected Super Admin to edit their own profile', async () => {
    const updated = await api.updateOwnProfile({ userId: 'owner', actorId: 'owner', expectedVersion: 1, firstName: 'Super Admin', lastName: 'One', profile: {} })
    expect(updated.superAdmin).toBe(true)
    await expect(api.updateOwnProfile({ userId: 'editor', actorId: 'owner', expectedVersion: 1, firstName: 'Other', lastName: 'User', profile: {} })).rejects.toThrow('only update their own profile')
    await expect(api.updateOwnProfile({ userId: 'inactive', actorId: 'inactive', expectedVersion: 1, firstName: 'Inactive', lastName: 'User', profile: {} })).rejects.toThrow('No active account')
  })

  test('teams are registered capabilities and team management validates assignments', async () => {
    expect(api.permissions.get('teams:read')).toMatchObject({ resource: 'teams', action: 'read', group: 'access' })
    expect(api.permissions.get('teams:write')).toMatchObject({ resource: 'teams', action: 'write', group: 'access' })
    expect(await api.listTeams({ window: { plan: normalizePagination({ limit: 10, total: true }), binding: {}, secret: undefined } })).toEqual({ results: [], pagination: false as const })
    expect(await api.createTeam({ name: '  Editorial  ' })).toMatchObject({ name: 'Editorial', description: '', memberCount: 0 })
    await expect(api.createTeam({ name: '  ' })).rejects.toThrow('Team names must contain')
    await expect(api.changeTeamMembers({ teamId: 'team-one', addUserIds: ['user-one'], removeUserIds: ['user-one'], actorId: 'editor' })).rejects.toThrow('without duplicates')
    expect((await api.resolveUser('editor'))?.roles.map(role => role.id)).toEqual(['editor', 'publisher'])
  })

  test('invitations support users without direct roles or teams', async () => {
    expect(validateManagementInput('invitationCreate', { email: 'new@example.test', expiresInDays: 7 })).toEqual({ email: 'new@example.test', expiresInDays: 7 })
    expect(validateManagementInput('invitationCreate', { email: 'new@example.test', roleIds: [], teamIds: ['marketing'], expiresInDays: 7 })).toEqual({ email: 'new@example.test', roleIds: [], teamIds: ['marketing'], expiresInDays: 7 })
    lastInvitationInput = undefined
    const result = await api.createInvitation({ email: 'new@example.test', expiresInDays: 7, actorId: 'owner' })
    expect(result.invitation).toMatchObject({ roleIds: [], teamIds: [] })
    expect(lastInvitationInput).toMatchObject({ roleIds: [], teamIds: [] })
  })

  test('bulk membership changes are exact and do not accept overlapping add/remove pairs', async () => {
    await expect(api.changeUserMemberships({ add: [{ userId: 'editor', teamId: 'marketing' }], remove: [{ userId: 'editor', teamId: 'marketing' }], actorId: 'owner' })).rejects.toThrow('without overlapping')
    await expect(api.changeUserMemberships({ add: [{ userId: 'editor', teamId: 'marketing' }], remove: [{ userId: 'editor', teamId: 'design' }], actorId: 'owner' })).resolves.toBeUndefined()
  })

  test('every team Management route has the intended server-side permission classification', () => {
    const routes = [
      ['GET', '/api/admin/management/v1/access/teams', 'teams:read'],
      ['POST', '/api/admin/management/v1/access/teams', 'teams:write'],
      ['PUT', '/api/admin/management/v1/access/teams/team-id', 'teams:write'],
      ['DELETE', '/api/admin/management/v1/access/teams/team-id', 'teams:write'],
      ['GET', '/api/admin/management/v1/access/teams/team-id/members', 'teams:read'],
      ['PUT', '/api/admin/management/v1/access/teams/team-id/members', 'teams:write'],
      ['GET', '/api/admin/management/v1/access/team-users', 'teams:write'],
      ['GET', '/api/admin/management/v1/access/users/user-id/teams', 'teams:read'],
      ['PUT', '/api/admin/management/v1/access/users/user-id/teams', 'teams:write'],
      ['PUT', '/api/admin/management/v1/access/memberships/bulk', 'teams:write'],
      ['PUT', '/api/admin/management/v1/access/users/roles/bulk', 'human'],
      ['GET', '/api/admin/management/v1/access/teams/team-id/roles', 'teams:read'],
      ['GET', '/api/admin/management/v1/access/team-role-options', 'teams:write'],
      ['PUT', '/api/admin/management/v1/access/teams/team-id/roles', 'teams:write'],
      ['GET', '/api/admin/management/v1/access/roles/role-id/teams', 'teams:read'],
    ] as const
    for (const [method, path, permission] of routes) {
      expect(matchManagementOperation(method, path)?.operation.access.permission).toBe(permission)
    }
    for (const path of ['/access/teams/team-id/roles', '/access/team-role-options', '/access/teams/team-id/members', '/access/users/user-id/teams', '/access/memberships/bulk']) {
      const method = path.includes('team-role-options') ? 'GET' : 'PUT'
      expect(matchManagementOperation(method, `/api/admin/management/v1${path}`)?.operation.access.humanOnly).toBe(true)
    }
  })
})

describe('membership command boundaries', () => {
  const actorId = 'owner'
  const pair = { userId: 'u', teamId: 't' }
  const add = Array.from({ length: 100 }, (_, i) => ({ userId: String(i), teamId: 't'.repeat(128) }))
  const remove = Array.from({ length: 100 }, (_, i) => ({ userId: 'u'.repeat(128), teamId: String(i) }))
  const service = (changeUserMemberships: AccessControlDatabaseOperations['changeUserMemberships']) =>
    createAccessManagementAPI({ accessControl: { ...store, changeUserMemberships } } as unknown as DatabaseAdapter, new PermissionRegistry())

  test('both directions accept their independent maxima without crossing or deduplicating assignments', async () => {
    const received: unknown[] = []
    const api = service(async input => { received.push(input); return 'updated' })
    await api.changeUserMemberships({ actorId, add, remove })
    await api.changeUserMemberships({ actorId, add: [], remove: [pair] })
    await api.changeUserMemberships({ actorId, add: [pair], remove: [] })
    expect(received).toMatchObject([{ actorId, add, remove }, { add: [], remove: [pair] }, { add: [pair], remove: [] }])
  })

  test('invalid assignments never reach persistence even when combined with valid changes', async () => {
    let calls = 0
    const api = service(async () => { calls++; return 'updated' })
    const reject = async (add: unknown, remove: unknown) => {
      await expect(api.changeUserMemberships({ actorId, add, remove } as Parameters<typeof api.changeUserMemberships>[0]))
        .rejects.toMatchObject({ code: 'INVALID_OPERATION', message: expect.stringContaining('unique membership') })
    }
    await reject([], [])
    await reject([pair], [pair])
    for (const invalid of [null, {}, [null], [pair, pair], [...add, pair],
      ...['userId', 'teamId'].flatMap(key => ['', 'x'.repeat(129), ['x']].map(value => [{ ...pair, [key]: value }]))]) {
      await reject(invalid, remove)
      await reject(add, invalid)
    }
    expect(calls).toBe(0)
  })

  test('only serialization failures and deadlocks become retryable membership conflicts', async () => {
    for (const code of ['40001', '40P01', '23503', undefined]) {
      const error = Object.assign(new Error('store unavailable'), { code })
      const api = service(async () => { throw error })
      const change = api.changeUserMemberships({ actorId, add: [pair], remove: [] })
      if (code === '23503' || !code) await expect(change).rejects.toBe(error)
      else await expect(change).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    }
  })
})

describe('bulk direct role assignment', () => {
  const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => prefix + i)
  const input = { actorId: 'owner', userIds: ids('u', 100), addRoleIds: ids('a', 6), removeRoleIds: ids('r', 4) }
  const service = (changeUserRoleAssignments: AccessControlDatabaseOperations['changeUserRoleAssignments']) =>
    createAccessManagementAPI({ accessControl: { ...store, changeUserRoleAssignments } } as unknown as DatabaseAdapter, new PermissionRegistry())

  test('the 1000 assignment budget includes removals and permits both directions at their limits', async () => {
    const received: unknown[] = []
    const api = service(async command => { received.push(command); return 'updated' })
    const large = { ...input, userIds: ['u'.repeat(128)], addRoleIds: ids('a', 64), removeRoleIds: ids('r', 64) }
    for (const command of [input, large, { ...large, addRoleIds: [] }, { ...large, removeRoleIds: [] }]) {
      await api.changeUserRoleAssignments(command)
    }
    expect(received).toEqual([input, large, { ...large, addRoleIds: [] }, { ...large, removeRoleIds: [] }])
  })

  test('invalid or unauthorized commands never reach the assignment transaction', async () => {
    let calls = 0
    const api = service(async () => { calls++; return 'updated' })
    const small = { ...input, userIds: ['u'], addRoleIds: ['a'], removeRoleIds: ['r'] }
    for (const patch of [
      { userIds: [] }, { userIds: ids('u', 101) }, { addRoleIds: [], removeRoleIds: [] },
      { addRoleIds: ids('a', 65) }, { removeRoleIds: ids('r', 65) }, { removeRoleIds: ['a'] },
      { ...input, removeRoleIds: ids('r', 5) },
      ...['userIds', 'addRoleIds', 'removeRoleIds'].flatMap(key =>
        [null, {}, [''], ['x'.repeat(129)], [12], [['x']], ['x', 'x']].map(value => ({ [key]: value }))),
    ]) {
      await expect(api.changeUserRoleAssignments({ ...small, ...patch })).rejects.toMatchObject({
        code: 'INVALID_OPERATION', message: expect.stringContaining('non-overlapping direct role'),
      })
    }
    for (const actorId of ['editor', 'inactive', 'missing']) {
      await expect(api.changeUserRoleAssignments({ ...small, actorId })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    }
    expect(calls).toBe(0)
  })

  test('missing identities, protected accounts and transaction conflicts remain distinguishable', async () => {
    for (const result of ['user-not-found', 'role-not-found', 'protected-super-admin'] as const) {
      const api = service(async () => result)
      await expect(api.changeUserRoleAssignments(input)).rejects.toMatchObject({
        code: result === 'protected-super-admin' ? 'INVALID_OPERATION' : 'OPERATION_NOT_FOUND',
        message: expect.stringContaining(result === 'user-not-found' ? 'users' : result === 'role-not-found' ? 'roles' : 'Super Admin'),
      })
    }
    for (const code of ['40001', '40P01', '23505']) {
      const error = Object.assign(new Error('transaction failed'), { code })
      const api = service(async () => { throw error })
      const change = api.changeUserRoleAssignments(input)
      if (code === '23505') await expect(change).rejects.toBe(error)
      else await expect(change).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    }
  })
})

test('static grants reuse exact evidence without retaining assignment or account state', async () => {
  const samples: unknown[] = []
  const api = createAccessManagementAPI({ accessControl: store } as unknown as DatabaseAdapter, new PermissionRegistry(), {
    logger(entry) { samples.push(entry); throw Error('unavailable logger') },
  })
  const initial = await api.resolveUser('inherited')
  const repeated = await api.resolveUser('inherited')
  expect(initial?.permissions).toEqual(['documents:read', 'documents:write'])
  expect(repeated?.permissions).toBe(initial?.permissions)
  expect(samples).toEqual(['grants.compiled', 'grants.hit'].map(event => ({
    event, component: 'authentication', level: 'debug', count: 1,
  })))
  expect(Object.isFrozen(initial?.permissions)).toBe(true)
  expect((await api.resolveUser('inactive-inherited'))?.permissions).toEqual([])
  const state = await store.getUserAuthorization('inherited')
  if (!state) throw Error('Expected inherited access')
  const restored = { ...roles[0]!, permissions: ['documents:read', 'configuration:write'] }
  const reader = { getUserAuthorization: async () => ({ ...state, effectiveRoleAssignments: [{ role: restored, direct: false, teams: [] }] }) }
  const changed = await api.resolveUser('inherited', reader)
  expect(changed?.permissions).toEqual(['documents:read'])
  expect(changed?.effectiveRoleAssignments[0]?.teams).toEqual([])
  expect((await api.resolveUser('inherited', { getUserAuthorization: async () => null }))).toBeNull()
})
