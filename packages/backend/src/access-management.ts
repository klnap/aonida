import type { AccessRoleRecord, AccessUserState, DatabaseAdapter } from './database/types.js'
import { OperationError } from './errors.js'
import type { PermissionRegistry } from './permissions.js'

export interface EffectiveUserAccess extends AccessUserState {
  readonly permissions: readonly string[]
}

export interface AccessManagementAPI {
  readonly permissions: PermissionRegistry
  resolveUser(userId: string): Promise<EffectiveUserAccess | null>
  canUser(userId: string, permission: string): Promise<boolean>
  listRoles(): Promise<readonly AccessRoleRecord[]>
  createRole(input: { readonly name: string; readonly description?: string; readonly permissions: readonly string[]; readonly actorId: string }): Promise<AccessRoleRecord>
  updateRole(input: { readonly id: string; readonly expectedVersion: number; readonly name: string; readonly description?: string; readonly permissions: readonly string[]; readonly actorId: string }): Promise<AccessRoleRecord>
  deleteRole(input: { readonly id: string; readonly actorId: string }): Promise<void>
  roleMembers(id: string): Promise<readonly { readonly id: string; readonly name: string; readonly email: string }[]>
  assignRoles(input: { readonly userId: string; readonly roleIds: readonly string[]; readonly actorId: string }): Promise<void>
}

/**
 * Creates the native RBAC operations over the active database adapter. Role grants compose by union, unknown
 * permissions are ignored when resolving users, and the protected first administrator is the Owner with all currently
 * registered permissions. Administrative writes require the caller to resolve as that Owner on every call.
 */
export function createAccessManagementAPI(database: DatabaseAdapter | undefined, permissions: PermissionRegistry): AccessManagementAPI {
  const store = database?.accessControl
  const requireStore = () => {
    if (!store) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This database adapter does not support native access management.')
    return store
  }
  const requireOwner = async (actorId: string): Promise<void> => {
    const actor = await requireStore().getUserAuthorization(actorId)
    if (!actor || actor.status !== 'active' || !actor.owner) throw new OperationError('INVALID_OPERATION', 'Only the protected Owner can manage access roles.')
  }
  const validateRole = (input: { readonly name: string; readonly description?: string; readonly permissions: readonly string[] }) => {
    const name = input.name.trim()
    const description = input.description?.trim() ?? ''
    if (!name || name.length > 120 || description.length > 1000) throw new OperationError('INVALID_OPERATION', 'Role names must contain 1 to 120 characters and descriptions at most 1000 characters.')
    if (!Array.isArray(input.permissions) || input.permissions.length > 2000 || new Set(input.permissions).size !== input.permissions.length ||
      input.permissions.some(id => typeof id !== 'string' || !permissions.has(id))) {
      throw new OperationError('INVALID_OPERATION', 'A role contains an unknown or duplicate permission.')
    }
    if (input.permissions.some(id => permissions.get(id)?.protected)) throw new OperationError('INVALID_OPERATION', 'Protected permissions cannot be assigned to an ordinary role.')
    return { name, description, permissions: [...input.permissions].sort() }
  }
  const validRole = (role: AccessRoleRecord): AccessRoleRecord => ({
    ...role,
    permissions: role.permissions.filter(id => permissions.has(id) && !permissions.get(id)?.protected),
  })
  const resolveUser = async (userId: string): Promise<EffectiveUserAccess | null> => {
    const state = await requireStore().getUserAuthorization(userId)
    if (!state) return null
    if (state.status !== 'active') return { ...state, permissions: [] }
    if (state.owner) return { ...state, permissions: permissions.all().map(entry => entry.id) }
    const grants = new Set<string>()
    for (const role of state.roles) for (const id of role.permissions) {
      if (permissions.has(id) && !permissions.get(id)?.protected) grants.add(id)
    }
    return { ...state, roles: state.roles.map(validRole), permissions: [...grants].sort() }
  }

  return {
    permissions,
    resolveUser,
    async canUser(userId, permission) {
      if (!permissions.has(permission)) return false
      const access = await resolveUser(userId)
      return access?.status === 'active' && access.permissions.includes(permission)
    },
    async listRoles() {
      return (await requireStore().listRoles()).map(validRole)
    },
    async createRole(input) {
      await requireOwner(input.actorId)
      const value = validateRole(input)
      return requireStore().createRole({ id: crypto.randomUUID(), ...value, actorId: input.actorId })
    },
    async updateRole(input) {
      await requireOwner(input.actorId)
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new OperationError('INVALID_OPERATION', 'expectedVersion must be a positive integer.')
      const value = validateRole(input)
      const result = await requireStore().updateRole({ ...input, ...value })
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such role.')
      if (result === 'conflict') throw new OperationError('CONCURRENCY_CONFLICT', 'This role changed. Reload it and apply your changes again.')
      return validRole(result)
    },
    async deleteRole(input) {
      await requireOwner(input.actorId)
      const result = await requireStore().deleteRole(input.id)
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such role.')
      if (result === 'assigned') throw new OperationError('INVALID_OPERATION', 'A role with assigned users cannot be deleted.')
    },
    async roleMembers(id) {
      const role = await requireStore().getRole(id)
      if (!role) throw new OperationError('OPERATION_NOT_FOUND', 'No such role.')
      return requireStore().listRoleMembers(id)
    },
    async assignRoles(input) {
      await requireOwner(input.actorId)
      if (!Array.isArray(input.roleIds) || input.roleIds.length > 64 || new Set(input.roleIds).size !== input.roleIds.length || input.roleIds.some(id => typeof id !== 'string' || id.length > 128)) {
        throw new OperationError('INVALID_OPERATION', 'Choose up to 64 unique roles.')
      }
      const result = await requireStore().replaceUserRoles(input)
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such user.')
      if (result === 'role-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'One or more selected roles no longer exist.')
    },
  }
}
