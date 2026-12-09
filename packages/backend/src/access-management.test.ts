import { describe, expect, test } from 'bun:test'
import type { AccessControlDatabaseOperations, DatabaseAdapter } from './database/types.js'
import { createAccessManagementAPI } from './access-management.js'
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
  async listUsers() { return { users: [], total: 0 } },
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
})
