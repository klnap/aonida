import { describe, expect, test } from 'bun:test'
import type { AccessControlDatabaseOperations, DatabaseAdapter } from './database/types.js'
import { createAccessManagementAPI } from './access-management.js'
import { matchManagementOperation } from './management-operations.js'
import { PermissionRegistry } from './permissions.js'

const roles = [
  { id: 'editor', name: 'Editor', description: '', permissions: ['documents:read', 'documents:write', 'unknown:grant'], version: 1, createdAt: '', updatedAt: '' },
  { id: 'publisher', name: 'Publisher', description: '', permissions: ['documents:read', 'publication:publish'], version: 1, createdAt: '', updatedAt: '' },
]
const store = {
  async listRoles() { return roles },
  async getRole(id: string) { return roles.find(role => role.id === id) ?? null },
  async createRole() { return roles[0]! },
  async updateRole() { return roles[0]! },
  async deleteRole() { return 'deleted' as const },
  async listRoleMembers() { return [] },
  async listUsers() { return { users: [
    { userId: 'editor', email: 'editor@example.test', name: 'Editor', firstName: 'Test', lastName: 'User', profile: {}, status: 'active' as const, owner: false, roles, version: 1, createdAt: '', updatedAt: '' },
    { userId: 'inactive', email: 'inactive@example.test', name: 'Inactive', firstName: 'Test', lastName: 'User', profile: {}, status: 'inactive' as const, owner: false, roles, version: 1, createdAt: '', updatedAt: '' },
    { userId: 'owner', email: 'owner@example.test', name: 'Owner', firstName: 'Test', lastName: 'User', profile: {}, status: 'active' as const, owner: true, roles, version: 1, createdAt: '', updatedAt: '' },
  ], total: 3 } },
  async getUserProfile(id: string) {
    if (id === 'missing') return null
    return { userId: id, email: `${id}@example.test`, name: id, firstName: 'Test', lastName: 'User', profile: {}, status: id === 'inactive' ? 'inactive' as const : 'active' as const, owner: id === 'owner', roles: [], version: 1, createdAt: '', updatedAt: '' }
  },
  async listEligibleUsers() { return [{ id: 'editor', name: 'Editor', email: 'editor@example.test' }] },
  async listInvitations() { return { invitations: [], total: 0 } },
  async createInvitation() { throw new Error('not used') },
  async inspectInvitation() { return null },
  async revokeInvitation() { return 'not-found' as const },
  async acceptInvitation() { return 'invalid' as const },
  async updateUser() { throw new Error('not used') },
  async updateOwnUserProfile(input: { userId: string; firstName: string; lastName: string; profile: Readonly<Record<string, import('./types.js').JsonValue>> }) {
    return { userId: input.userId, email: `${input.userId}@example.test`, name: `${input.firstName} ${input.lastName}`.trim(), firstName: input.firstName, lastName: input.lastName, profile: input.profile, status: 'active' as const, owner: input.userId === 'owner', roles: [], version: 2, createdAt: '', updatedAt: '' }
  },
  async setUserStatus() { throw new Error('not used') },
  async getUserAuthorization(id: string) {
    if (id === 'missing') return null
    return { userId: id, status: id === 'inactive' ? 'inactive' as const : 'active' as const, owner: id === 'owner', roles: id === 'owner' ? [] : roles }
  },
  async replaceUserRoles() { return 'updated' as const },
  async listTeams() { return { teams: [], total: 0 } },
  async createTeam(input: { id: string; name: string; description: string }) { return { ...input, memberCount: 0, version: 1, createdAt: '', updatedAt: '' } },
  async updateTeam() { return 'not-found' as const },
  async deleteTeam() { return 'not-found' as const },
  async listTeamMembers() { return { members: [], total: 0 } },
  async listTeamCandidates() { return [] },
  async changeTeamMembers() { return 'updated' as const },
  async listUserTeams() { return 'user-not-found' as const },
  async changeUserTeams() { return 'updated' as const },
} satisfies AccessControlDatabaseOperations

describe('native access management', () => {
  const api = createAccessManagementAPI({ accessControl: store } as unknown as DatabaseAdapter, new PermissionRegistry())

  test('unions multiple role grants and drops unknown persisted permissions', async () => {
    const user = await api.resolveUser('editor')
    expect(user?.permissions).toContain('documents:write')
    expect(user?.permissions).toContain('publication:publish')
    expect(user?.permissions).not.toContain('unknown:grant')
    expect(await api.canUser('editor', 'documents:write')).toBe(true)
    expect(await api.canUser('editor', 'unknown:grant')).toBe(false)
  })

  test('lists effective grants from the already-loaded user and role snapshot', async () => {
    const result = await api.listUsers({ page: 1, limit: 20 })
    expect(result.users[0]).toMatchObject({ userId: 'editor', email: 'editor@example.test', status: 'active' })
    expect(result.users[0]?.permissions).toContain('documents:write')
    expect(result.users[0]?.permissions).not.toContain('unknown:grant')
    expect(result.users[0]?.roles[0]?.permissions).not.toContain('unknown:grant')
    expect(result.users[1]?.permissions).toEqual([])
    expect(result.users[1]?.roles[0]?.permissions).not.toContain('unknown:grant')
    expect(result.users[2]?.permissions).toEqual(api.permissions.all().map(permission => permission.id))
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

  test('the protected Owner resolves all registered permissions and only Owner can mutate roles', async () => {
    const owner = await api.resolveUser('owner')
    expect(owner?.permissions).toEqual(api.permissions.all().map(permission => permission.id))
    await expect(api.createRole({ name: 'Reviewers', permissions: [], actorId: 'editor' })).rejects.toThrow('protected Owner')
  })

  test('self-service profile updates are identity-bound and allow the protected Owner to edit their own profile', async () => {
    const updated = await api.updateOwnProfile({ userId: 'owner', actorId: 'owner', expectedVersion: 1, firstName: 'Owner', lastName: 'One', profile: {} })
    expect(updated.owner).toBe(true)
    await expect(api.updateOwnProfile({ userId: 'editor', actorId: 'owner', expectedVersion: 1, firstName: 'Other', lastName: 'User', profile: {} })).rejects.toThrow('only update their own profile')
    await expect(api.updateOwnProfile({ userId: 'inactive', actorId: 'inactive', expectedVersion: 1, firstName: 'Inactive', lastName: 'User', profile: {} })).rejects.toThrow('No active account')
  })

  test('teams are registered capabilities and team management validates input without touching roles', async () => {
    expect(api.permissions.get('teams:read')).toMatchObject({ resource: 'teams', action: 'read', group: 'access' })
    expect(api.permissions.get('teams:write')).toMatchObject({ resource: 'teams', action: 'write', group: 'access' })
    expect(await api.listTeams({ page: 1, limit: 10 })).toEqual({ teams: [], total: 0 })
    expect(await api.createTeam({ name: '  Editorial  ' })).toMatchObject({ name: 'Editorial', description: '', memberCount: 0 })
    await expect(api.createTeam({ name: '  ' })).rejects.toThrow('Team names must contain')
    await expect(api.changeTeamMembers({ teamId: 'team-one', addUserIds: ['user-one'], removeUserIds: ['user-one'] })).rejects.toThrow('without duplicates')
    expect((await api.resolveUser('editor'))?.roles.map(role => role.id)).toEqual(['editor', 'publisher'])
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
    ] as const
    for (const [method, path, permission] of routes) {
      expect(matchManagementOperation(method, path)?.operation.access.permission).toBe(permission)
    }
  })
})
