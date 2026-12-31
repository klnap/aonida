import { authDiagnostics } from './diagnostics.js'
import type { Paginated, PaginationInput } from '@aonida/sdk/contracts'
import type { DatabaseAdapter } from "aonida/database"
import type { AccessControlDatabaseOperations, AccessInvitationRecord, AccessInvitationStatus, AccessRoleRecord, AccessRoleTeamListQuery, AccessTeamListQuery, AccessTeamMemberListQuery, AccessTeamRecord, AccessTeamMembershipResult, AccessTeamMember, AccessTeamRoleChangeResult, AccessUserTeamAssignment, AccessUserTeamListQuery, AccessUserListQuery, AccessUserRecord, AccessUserState, ActiveAccessUser } from './persistence.js'
import type { JsonValue } from 'aonida/models'
import { OperationError } from "aonida/errors"
import type { PermissionRegistry } from './permissions.js'
import { splitAndValidateDocument } from '../content/validation.js'
import type { CompiledField } from "aonida/models/schema"
import type { FieldRegistry } from 'aonida/models/registry'
import type { RichTextFeatureRegistry } from '../content/rich-text/features.js'
import type { OperationContext } from '../content/types.js'

export interface AccessManagementOptions {
  readonly logger?: import('aonida/logging').Logger
  readonly userFields?: readonly CompiledField[]
  readonly fieldTypes?: FieldRegistry
  readonly richText?: RichTextFeatureRegistry
}

export interface EffectiveUserAccess extends Omit<AccessUserState, 'roles'> {
  /** Unique roles consumed by operation and record authorization. */
  readonly roles: readonly AccessRoleRecord[]
  /** Direct assignments are kept separate for administrative editing. */
  readonly directRoles: readonly AccessRoleRecord[]
  readonly permissions: readonly string[]
}

export type EffectiveAccessUserRecord = AccessUserRecord & { readonly permissions: readonly string[] }

/** Rebuild a trusted operation context from the current native identity, including inherited team grants. */
export async function activeUserOperationContext(access: Pick<AccessManagementAPI, 'resolveUser'>, userId: string, correlationId: string): Promise<OperationContext & Required<Pick<OperationContext, 'authorization'>>> {
  const user = await access.resolveUser(userId)
  if (user?.status !== 'active') throw new OperationError('RECORD_ACCESS_DENIED', 'The initiating user is no longer active.')
  return {
    source: 'system', actor: { type: 'user', id: `user:${user.userId}` }, correlationId,
    authorization: { superAdmin: user.superAdmin, permissions: user.permissions, roles: user.roles.map(role => role.id) },
  }
}

export interface AccessManagementAPI {
  readonly permissions: PermissionRegistry
  readonly userFields: readonly CompiledField[]
  resolveUser(userId: string, reader?: Pick<AccessControlDatabaseOperations, 'getUserAuthorization'>): Promise<EffectiveUserAccess | null>
  /** Resolve a historical human actor by its stable `user:<id>` reference, without profile-based matching. */
  resolveHistoricalActor(requesterId: string, actorId: string): Promise<{ readonly id: string; readonly name: string } | null>
  operationContext(userId: string, correlationId: string): ReturnType<typeof activeUserOperationContext>
  canUser(userId: string, permission: string): Promise<boolean>
  listRoles(): Promise<readonly AccessRoleRecord[]>
  createRole(input: { readonly name: string; readonly description?: string; readonly permissions: readonly string[]; readonly actorId: string }): Promise<AccessRoleRecord>
  updateRole(input: { readonly id: string; readonly expectedVersion: number; readonly name: string; readonly description?: string; readonly permissions: readonly string[]; readonly actorId: string }): Promise<AccessRoleRecord>
  deleteRole(input: { readonly id: string; readonly actorId: string }): Promise<void>
  roleMembers(id: string): Promise<readonly { readonly id: string; readonly name: string; readonly email: string }[]>
  listUsers(query: AccessUserListQuery): Promise<Paginated<EffectiveAccessUserRecord, PaginationInput>>
  getOwnProfile(userId: string): Promise<AccessUserRecord | null>
  updateOwnProfile(input: { readonly userId: string; readonly expectedVersion: number; readonly firstName: string; readonly lastName: string; readonly profile: Readonly<Record<string, JsonValue>>; readonly actorId: string }): Promise<AccessUserRecord>
  /** Bounded active-recipient directory. Exposes only identity fields and rechecks status on every call. */
  lookupActiveUsers(input?: { readonly query?: string; readonly limit?: number }): Promise<readonly ActiveAccessUser[]>
  isEligibleRecipient(userId: string): Promise<boolean>
  listInvitations(query: { readonly window: import('aonida/database/postgres/pagination').WindowRequest; readonly status?: AccessInvitationStatus }): Promise<Paginated<AccessInvitationRecord, PaginationInput>>
  createInvitation(input: { readonly email: string; readonly roleIds?: readonly string[]; readonly teamIds?: readonly string[]; readonly expiresInDays: number; readonly actorId: string }): Promise<{ readonly invitation: AccessInvitationRecord; readonly token: string }>
  inspectInvitation(token: string): Promise<AccessInvitationRecord | null>
  revokeInvitation(input: { readonly id: string; readonly actorId: string }): Promise<void>
  acceptInvitation(input: { readonly token: string; readonly userId: string; readonly firstName: string; readonly lastName: string }): Promise<AccessInvitationRecord>
  updateUser(input: { readonly userId: string; readonly expectedVersion: number; readonly firstName: string; readonly lastName: string; readonly profile: Readonly<Record<string, JsonValue>>; readonly actorId: string }): Promise<AccessUserRecord>
  setUserStatus(input: { readonly userId: string; readonly expectedVersion: number; readonly status: 'active' | 'inactive'; readonly actorId: string }): Promise<AccessUserRecord>
  assignRoles(input: { readonly userId: string; readonly roleIds: readonly string[]; readonly actorId: string }): Promise<void>
  changeUserRoleAssignments(input: { readonly userIds: readonly string[]; readonly addRoleIds: readonly string[]; readonly removeRoleIds: readonly string[]; readonly actorId: string }): Promise<void>
  listTeams(query: AccessTeamListQuery): Promise<Paginated<AccessTeamRecord, PaginationInput>>
  createTeam(input: { readonly name: string; readonly description?: string }): Promise<AccessTeamRecord>
  updateTeam(input: { readonly id: string; readonly expectedVersion: number; readonly name: string; readonly description?: string }): Promise<AccessTeamRecord>
  deleteTeam(id: string): Promise<void>
  listTeamMembers(query: AccessTeamMemberListQuery): Promise<Paginated<AccessTeamMember, PaginationInput>>
  listTeamCandidates(input?: { readonly query?: string; readonly limit?: number }): Promise<readonly AccessTeamMember[]>
  listTeamRoles(teamId: string): Promise<readonly AccessRoleRecord[]>
  listAssignableTeamRoles(actorId: string): Promise<readonly AccessRoleRecord[]>
  listRoleTeams(query: AccessRoleTeamListQuery): Promise<Paginated<AccessTeamRecord, PaginationInput>>
  changeTeamRoles(input: { readonly teamId: string; readonly addRoleIds: readonly string[]; readonly removeRoleIds: readonly string[]; readonly actorId: string }): Promise<void>
  changeTeamMembers(input: { readonly teamId: string; readonly addUserIds: readonly string[]; readonly removeUserIds: readonly string[]; readonly actorId: string }): Promise<void>
  listUserTeams(query: AccessUserTeamListQuery): Promise<Paginated<AccessTeamRecord, PaginationInput>>
  changeUserTeams(input: { readonly userId: string; readonly addTeamIds: readonly string[]; readonly removeTeamIds: readonly string[]; readonly actorId: string }): Promise<void>
  changeUserMemberships(input: { readonly add: readonly AccessUserTeamAssignment[]; readonly remove: readonly AccessUserTeamAssignment[]; readonly actorId: string }): Promise<void>
}

/**
 * Creates the native RBAC operations over the active database adapter. Role grants compose by union, unknown
 * permissions are ignored when resolving users, and the protected first administrator is the Super Admin with all currently
 * registered permissions. Administrative writes require the caller to resolve as that Super Admin on every call.
 */
export function createAccessManagementAPI(database: DatabaseAdapter | undefined, permissions: PermissionRegistry, options: AccessManagementOptions = {}): AccessManagementAPI {
  const store = database?.accessControl
  const requireStore = () => {
    if (!store) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This database adapter does not support native access management.')
    return store
  }
  const requireOwner = async (actorId: string): Promise<void> => {
    const actor = await requireStore().getUserAuthorization(actorId)
    if (!actor || actor.status !== 'active' || !actor.superAdmin) throw new OperationError('INVALID_OPERATION', 'Only the protected Super Admin can manage access roles.')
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
  // The registry belongs to this App and is immutable. Cache only the pure grant
  // calculation. Membership, profile, account and grant evidence are always read live.
  const definitions = permissions.all()
  const administratorGrants = Object.freeze(definitions.map(entry => entry.id))
  const assignable = new Set(definitions.filter(entry => !entry.protected).map(entry => entry.id))
  const validRole = (role: AccessRoleRecord): AccessRoleRecord => ({
    ...role,
    permissions: role.permissions.filter(id => assignable.has(id)),
  })
  const record = authDiagnostics(options.logger)
  const snapshots = new Map<string, readonly string[]>()
  function compileGrants(roles: readonly AccessRoleRecord[]) {
    // Exact contents also distinguish restored or recreated roles at a reused version.
    // No identity, team or session data is retained. Oversized projections bypass reuse.
    const key = roles.length <= 64 && roles.every(role => role.permissions.length <= 256)
      ? JSON.stringify(roles.map(role => [role.id, role.version, role.permissions])) : undefined
    const reusable = key !== undefined && key.length <= 8192
    const prior = reusable ? snapshots.get(key) : undefined
    if (prior) {
      record('grants.hit')
      return prior
    }
    record(reusable ? 'grants.compiled' : 'grants.bypassed')
    const grants = Object.freeze([...new Set(roles.flatMap(role => role.permissions))].sort())
    if (reusable) {
      if (snapshots.size >= 128) snapshots.delete(snapshots.keys().next().value!)
      snapshots.set(key, grants)
    }
    return grants
  }
  const effectiveAccess = <T extends AccessUserState>(state: T): Omit<T, 'roles'> & { readonly roles: readonly AccessRoleRecord[]; readonly directRoles: readonly AccessRoleRecord[]; readonly permissions: readonly string[] } => {
    const directRoles = state.roles.map(validRole)
    const effectiveRoleAssignments = state.effectiveRoleAssignments.map(assignment => ({ ...assignment, role: validRole(assignment.role) }))
    const roles = [...new Map(effectiveRoleAssignments.map(assignment => [assignment.role.id, assignment.role])).values()]
    if (state.status !== 'active') return { ...state, roles, directRoles, effectiveRoleAssignments, permissions: [] }
    if (state.superAdmin) return { ...state, roles, directRoles, effectiveRoleAssignments, permissions: administratorGrants }
    return { ...state, roles, directRoles, effectiveRoleAssignments, permissions: compileGrants(effectiveRoleAssignments.map(assignment => assignment.role)) }
  }
  const resolveUser = async (userId: string, reader = requireStore() as Pick<AccessControlDatabaseOperations, 'getUserAuthorization'>): Promise<EffectiveUserAccess | null> => {
    const state = await reader.getUserAuthorization(userId)
    return state ? effectiveAccess(state) : null
  }

  return {
    permissions,
    userFields: options.userFields ?? [],
    resolveUser,
    async resolveHistoricalActor(requesterId, actorId) {
      await requireOwner(requesterId)
      if (typeof actorId !== 'string' || !/^user:[A-Za-z0-9_-]{1,128}$/.test(actorId)) return null
      const userId = actorId.slice('user:'.length)
      const user = await requireStore().getUserProfile(userId)
      if (!user || user.userId !== userId) return null
      return { id: `user:${user.userId}`, name: user.name }
    },
    operationContext: (userId, correlationId) => activeUserOperationContext({ resolveUser }, userId, correlationId),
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
      return requireStore().createRole({ id: crypto.randomUUID(), ...value, actorId: input.actorId }).catch(throwRoleWriteError)
    },
    async updateRole(input) {
      await requireOwner(input.actorId)
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new OperationError('INVALID_OPERATION', 'expectedVersion must be a positive integer.')
      const value = validateRole(input)
      // A filtered role editor cannot safely replace a dormant module's grants.
      const current = await requireStore().getRole(input.id)
      if (current?.permissions.some(id => !permissions.has(id))) {
        throw new OperationError('INVALID_OPERATION', 'Restore the unavailable role permissions before editing this role.')
      }
      const result = await requireStore().updateRole({ ...input, ...value }).catch(throwRoleWriteError)
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such role.')
      if (result === 'conflict') throw new OperationError('CONCURRENCY_CONFLICT', 'This role changed. Reload it and apply your changes again.')
      return validRole(result)
    },
    async deleteRole(input) {
      await requireOwner(input.actorId)
      const result = await requireStore().deleteRole(input.id)
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such role.')
      if (result === 'assigned') throw new OperationError('INVALID_OPERATION', 'A role assigned to users, invitations, or teams cannot be deleted.')
    },
    async roleMembers(id) {
      const role = await requireStore().getRole(id)
      if (!role) throw new OperationError('OPERATION_NOT_FOUND', 'No such role.')
      return requireStore().listRoleMembers(id)
    },
    listUsers(query) {
      const { page, limit } = query.window.plan
      if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new OperationError('INVALID_OPERATION', 'User pagination is invalid.')
      if (query.query !== undefined && (typeof query.query !== 'string' || query.query.length > 120)) throw new OperationError('INVALID_OPERATION', 'User search text may contain at most 120 characters.')
      if (query.status !== undefined && query.status !== 'active' && query.status !== 'inactive') throw new OperationError('INVALID_OPERATION', 'User status filter is invalid.')
      if (query.roleAssignment !== undefined && query.roleAssignment !== 'direct' && query.roleAssignment !== 'effective') throw new OperationError('INVALID_OPERATION', 'Role assignment filter is invalid.')
      if (query.teamId !== undefined) validateIdentity(query.teamId, 'team')
      if (query.withoutTeams !== undefined && typeof query.withoutTeams !== 'boolean' || query.withoutTeams && query.teamId) throw new OperationError('INVALID_OPERATION', 'Choose either a team filter or users without teams.')
      return requireStore().listUsers({ ...query }).then(result => ({
        results: result.results.map(user => {
          const access = effectiveAccess(user)
          return { ...user, roles: access.directRoles, effectiveRoleAssignments: access.effectiveRoleAssignments, permissions: access.permissions }
        }),
        pagination: result.pagination,
      }))
    },
    async getOwnProfile(userId) {
      const current = await resolveUser(userId)
      if (!current || current.status !== 'active') throw new OperationError('OPERATION_NOT_FOUND', 'No active account exists.')
      const profile = await requireStore().getUserProfile(userId)
      if (!profile || profile.status !== 'active') throw new OperationError('OPERATION_NOT_FOUND', 'No active account exists.')
      return profile
    },
    async updateOwnProfile(input) {
      if (input.userId !== input.actorId) throw new OperationError('INVALID_OPERATION', 'Users may only update their own profile.')
      const current = await resolveUser(input.userId)
      if (!current || current.status !== 'active') throw new OperationError('OPERATION_NOT_FOUND', 'No active account exists.')
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new OperationError('INVALID_OPERATION', 'expectedVersion must be a positive integer.')
      if (!validPersonName(input.firstName) || !validPersonName(input.lastName)) throw new OperationError('INVALID_OPERATION', 'First and last names must be at most 120 characters and cannot contain line breaks.')
      const profile = validateUserProfile(input.profile, options)
      const result = await requireStore().updateOwnUserProfile({ ...input, profile })
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No active account exists.')
      if (result === 'conflict') throw new OperationError('CONCURRENCY_CONFLICT', 'Your profile changed. Reload it and apply your changes again.')
      return result
    },
    async lookupActiveUsers(input = {}) {
      const { limit = 50 } = input
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 120)) throw new OperationError('INVALID_OPERATION', 'Active-user lookup accepts at most 100 results and 120 search characters.')
      return requireStore().listEligibleUsers({ ...(input.query === undefined ? {} : { query: input.query }), limit })
    },
    async isEligibleRecipient(userId) {
      if (typeof userId !== 'string' || !userId || userId.length > 128) return false
      const user = await requireStore().getUserAuthorization(userId)
      return user?.status === 'active'
    },
    async listInvitations(query) {
      const { page, limit } = query.window.plan
      if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || query.status !== undefined && !['pending', 'accepted', 'expired', 'revoked'].includes(query.status)) throw new OperationError('INVALID_OPERATION', 'Invitation pagination or status filter is invalid.')
      return requireStore().listInvitations({ window: query.window, ...(query.status === undefined ? {} : { status: query.status }) })
    },
    async createInvitation(input) {
      await requireOwner(input.actorId)
      const email = input.email.trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new OperationError('INVALID_OPERATION', 'Enter a valid invitation email address.')
      if (!Number.isSafeInteger(input.expiresInDays) || input.expiresInDays < 1 || input.expiresInDays > 30) throw new OperationError('INVALID_OPERATION', 'Invitations expire in 1 to 30 days.')
      const roleIds = input.roleIds ?? []
      const teamIds = input.teamIds ?? []
      if (!Array.isArray(roleIds) || roleIds.length > 64 || new Set(roleIds).size !== roleIds.length || roleIds.some(id => typeof id !== 'string' || id.length > 128)) throw new OperationError('INVALID_OPERATION', 'Choose up to 64 unique direct roles.')
      if (!Array.isArray(teamIds) || teamIds.length > 64 || new Set(teamIds).size !== teamIds.length || teamIds.some(id => typeof id !== 'string' || id.length > 128)) throw new OperationError('INVALID_OPERATION', 'Choose up to 64 unique teams.')
      const tokenBytes = crypto.getRandomValues(new Uint8Array(32))
      const token = [...tokenBytes].map(value => value.toString(16).padStart(2, '0')).join('')
      const tokenDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(tokenBytes).buffer as ArrayBuffer))
      const result = await requireStore().createInvitation({
        id: crypto.randomUUID(), email, roleIds, teamIds, tokenDigest,
        expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString(), actorId: input.actorId,
      })
      if (result === 'user-exists') throw new OperationError('INVALID_OPERATION', 'An account already exists for this email. Assign its roles from Users.')
      if (result === 'role-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'One or more selected roles no longer exist.')
      if (result === 'team-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'One or more selected teams no longer exist.')
      return { invitation: result, token }
    },
    async inspectInvitation(token) {
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null
      const tokenDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', invitationTokenBytes(token).buffer as ArrayBuffer))
      const invitation = await requireStore().inspectInvitation(tokenDigest)
      return invitation?.status === 'pending' && new Date(invitation.expiresAt).getTime() > Date.now() ? invitation : null
    },
    async revokeInvitation(input) {
      await requireOwner(input.actorId)
      const result = await requireStore().revokeInvitation(input.id)
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such invitation.')
      if (result === 'not-pending') throw new OperationError('INVALID_OPERATION', 'This invitation is no longer pending.')
    },
    async acceptInvitation(input) {
      if (!/^[a-f0-9]{64}$/.test(input.token) || !validPersonName(input.firstName) || !validPersonName(input.lastName)) throw new OperationError('INVALID_OPERATION', 'The invitation or account name is invalid.')
      const tokenDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', invitationTokenBytes(input.token).buffer as ArrayBuffer))
      const result = await requireStore().acceptInvitation({ tokenDigest, userId: input.userId, firstName: input.firstName.trim(), lastName: input.lastName.trim() })
      if (result === 'invalid') throw new OperationError('INVALID_OPERATION', 'This invitation is invalid or has expired.')
      if (result === 'already-accepted') throw new OperationError('INVALID_OPERATION', 'This invitation has already been accepted.')
      if (result === 'role-not-found') throw new OperationError('CONCURRENCY_CONFLICT', 'One or more invited roles changed. Ask the administrator to send a new invitation.')
      if (result === 'team-not-found') throw new OperationError('CONCURRENCY_CONFLICT', 'One or more invited teams changed. Ask the administrator to send a new invitation.')
      return result
    },
    async updateUser(input) {
      await requireOwner(input.actorId)
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new OperationError('INVALID_OPERATION', 'expectedVersion must be a positive integer.')
      if (!validPersonName(input.firstName) || !validPersonName(input.lastName)) throw new OperationError('INVALID_OPERATION', 'First and last names must be at most 120 characters and cannot contain line breaks.')
      const profile = validateUserProfile(input.profile, options)
      const result = await requireStore().updateUser({ ...input, profile })
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such user.')
      if (result === 'protected-super-admin') throw new OperationError('INVALID_OPERATION', 'The protected Super Admin identity cannot be edited here.')
      if (result === 'conflict') throw new OperationError('CONCURRENCY_CONFLICT', 'This user changed. Reload the user and apply your changes again.')
      return result
    },
    async setUserStatus(input) {
      await requireOwner(input.actorId)
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1 || input.status !== 'active' && input.status !== 'inactive') throw new OperationError('INVALID_OPERATION', 'A positive expectedVersion and valid user status are required.')
      const result = await requireStore().setUserStatus(input)
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such user.')
      if (result === 'protected-super-admin') throw new OperationError('INVALID_OPERATION', 'The protected Super Admin cannot be deactivated or changed through user lifecycle controls.')
      if (result === 'lockout') throw new OperationError('INVALID_OPERATION', 'This status change would remove the last administrator.')
      if (result === 'conflict') throw new OperationError('CONCURRENCY_CONFLICT', 'This user changed. Reload the user and apply the status change again.')
      return result
    },
    async assignRoles(input) {
      await requireOwner(input.actorId)
      if (!Array.isArray(input.roleIds) || input.roleIds.length > 64 || new Set(input.roleIds).size !== input.roleIds.length || input.roleIds.some(id => typeof id !== 'string' || id.length > 128)) {
        throw new OperationError('INVALID_OPERATION', 'Choose up to 64 unique roles.')
      }
      const result = await requireStore().replaceUserRoles(input)
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such user.')
      if (result === 'role-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'One or more selected roles no longer exist.')
      if (result === 'protected-super-admin') throw new OperationError('INVALID_OPERATION', 'The protected Super Admin role assignments cannot be replaced.')
    },
    async changeUserRoleAssignments(input) {
      await requireOwner(input.actorId)
      validateBulkRoleChange(input)
      let result: Awaited<ReturnType<AccessControlDatabaseOperations['changeUserRoleAssignments']>>
      try { result = await requireStore().changeUserRoleAssignments(input) }
      catch (error) { throw normalizeAccessConcurrency(error, 'Role assignments changed concurrently. Reload and retry.') }
      if (result === 'user-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'One or more selected users no longer exist.')
      if (result === 'role-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'One or more selected roles no longer exist.')
      if (result === 'protected-super-admin') throw new OperationError('INVALID_OPERATION', 'The protected Super Admin identity cannot receive direct role assignments.')
    },
    listTeams(query) {
      const { page, limit } = query.window.plan
      validateTeamList(page, limit, query.query)
      return requireStore().listTeams({ ...query })
    },
    async createTeam(input) {
      const value = validateTeam(input)
      try { return await requireStore().createTeam({ id: crypto.randomUUID(), ...value }) }
      catch (error) { if (isUniqueViolation(error)) throw new OperationError('INVALID_OPERATION', 'A team with this name already exists.'); throw error }
    },
    async updateTeam(input) {
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new OperationError('INVALID_OPERATION', 'expectedVersion must be a positive integer.')
      const value = validateTeam(input)
      let result: Awaited<ReturnType<NonNullable<DatabaseAdapter['accessControl']>['updateTeam']>>
      try { result = await requireStore().updateTeam({ ...input, ...value }) }
      catch (error) { if (isUniqueViolation(error)) throw new OperationError('INVALID_OPERATION', 'A team with this name already exists.'); throw error }
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such team.')
      if (result === 'conflict') throw new OperationError('CONCURRENCY_CONFLICT', 'This team changed. Reload it and apply your changes again.')
      return result
    },
    async deleteTeam(id) {
      const result = await requireStore().deleteTeam(validateIdentity(id, 'team'))
      if (result === 'not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such team.')
      if (result === 'pending-invitation') throw new OperationError('INVALID_OPERATION', 'This team is assigned to a pending invitation. Revoke or update the invitation before deleting the team.')
    },
    listTeamMembers(query) {
      const { page, limit } = query.window.plan
      validateTeamList(page, limit, query.query)
      return requireStore().listTeamMembers({ ...query, teamId: validateIdentity(query.teamId, 'team') })
    },
    listTeamCandidates(input = {}) {
      const { limit = 50 } = input
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 120)) {
        throw new OperationError('INVALID_OPERATION', 'Team user search accepts at most 100 results and 120 search characters.')
      }
      return requireStore().listTeamCandidates({ ...(input.query === undefined ? {} : { query: input.query }), limit })
    },
    async listTeamRoles(teamId) {
      const roles = await requireStore().listTeamRoles(validateIdentity(teamId, 'team'))
      if (!roles) throw new OperationError('OPERATION_NOT_FOUND', 'No such team.')
      return roles.map(validRole)
    },
    async listAssignableTeamRoles(actorId) {
      const actor = await resolveUser(validateIdentity(actorId, 'user'))
      if (!actor || actor.status !== 'active') throw new OperationError('INVALID_OPERATION', 'Only an active user can manage team role assignments.')
      const delegable = new Set(actor.permissions)
      const registered = new Set(permissions.all().filter(permission => !permission.protected).map(permission => permission.id))
      return (await requireStore().listRoles()).filter(role => role.permissions.every(permission => registered.has(permission)))
        .map(validRole).filter(role => role.permissions.every(permission => delegable.has(permission)))
    },
    async listRoleTeams(query) {
      const { page, limit } = query.window.plan
      validateTeamList(page, limit, query.query)
      const result = await requireStore().listRoleTeams({ ...query, roleId: validateIdentity(query.roleId, 'role') })
      if (result === 'role-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such role.')
      return result
    },
    async changeTeamRoles(input) {
      validateMembershipChange(input.addRoleIds, input.removeRoleIds, 'role')
      let result: AccessTeamRoleChangeResult
      try {
        result = await requireStore().changeTeamRoles({
          ...input, teamId: validateIdentity(input.teamId, 'team'), actorId: validateIdentity(input.actorId, 'user'),
          registeredPermissionIds: permissions.all().map(permission => permission.id),
          protectedPermissionIds: permissions.all().filter(permission => permission.protected).map(permission => permission.id),
        })
      } catch (error) { throw normalizeAccessConcurrency(error, 'Team access changed concurrently. Reload and retry.') }
      if (result === 'team-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such team.')
      if (result === 'role-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'One or more selected roles no longer exist.')
      if (result === 'forbidden') throw new OperationError('INVALID_OPERATION', 'You cannot delegate permissions you do not currently hold.')
    },
    async changeTeamMembers(input) {
      validateMembershipChange(input.addUserIds, input.removeUserIds, 'user')
      let result: AccessTeamMembershipResult | 'forbidden'
      try {
        result = await requireStore().changeTeamMembers({ ...input, teamId: validateIdentity(input.teamId, 'team'), actorId: validateIdentity(input.actorId, 'user'),
          registeredPermissionIds: permissions.all().map(permission => permission.id), protectedPermissionIds: permissions.all().filter(permission => permission.protected).map(permission => permission.id) })
      } catch (error) { throw normalizeAccessConcurrency(error, 'Team access changed concurrently. Reload and retry.') }
      if (result === 'forbidden') throw new OperationError('INVALID_OPERATION', 'You cannot grant team roles whose permissions you do not currently hold.')
      handleMembershipResult(result)
    },
    async listUserTeams(query) {
      const { page, limit } = query.window.plan
      validateTeamList(page, limit, query.query)
      const result = await requireStore().listUserTeams({ ...query, userId: validateIdentity(query.userId, 'user') })
      if (result === 'user-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'No such user.')
      return result
    },
    async changeUserTeams(input) {
      validateMembershipChange(input.addTeamIds, input.removeTeamIds, 'team')
      let result: AccessTeamMembershipResult | 'forbidden'
      try {
        result = await requireStore().changeUserTeams({ ...input, userId: validateIdentity(input.userId, 'user'), actorId: validateIdentity(input.actorId, 'user'),
          registeredPermissionIds: permissions.all().map(permission => permission.id), protectedPermissionIds: permissions.all().filter(permission => permission.protected).map(permission => permission.id) })
      } catch (error) { throw normalizeAccessConcurrency(error, 'Team access changed concurrently. Reload and retry.') }
      if (result === 'forbidden') throw new OperationError('INVALID_OPERATION', 'You cannot grant team roles whose permissions you do not currently hold.')
      handleMembershipResult(result)
    },
    async changeUserMemberships(input) {
      validateMembershipPairs(input.add, input.remove)
      let result: AccessTeamMembershipResult | 'forbidden'
      try {
        result = await requireStore().changeUserMemberships({ ...input, actorId: validateIdentity(input.actorId, 'user'),
          registeredPermissionIds: permissions.all().map(permission => permission.id), protectedPermissionIds: permissions.all().filter(permission => permission.protected).map(permission => permission.id) })
      } catch (error) { throw normalizeAccessConcurrency(error, 'Team access changed concurrently. Reload and retry.') }
      if (result === 'forbidden') throw new OperationError('INVALID_OPERATION', 'You cannot grant team roles whose permissions you do not currently hold.')
      handleMembershipResult(result)
    },
  }
}

function normalizeAccessConcurrency(error: unknown, message: string): never {
  if (typeof error === 'object' && error !== null && 'code' in error &&
    ((error as { code?: unknown }).code === '40001' || (error as { code?: unknown }).code === '40P01')) {
    throw new OperationError('CONCURRENCY_CONFLICT', message)
  }
  throw error
}

function validateTeamList(page: number, limit: number, query?: string): void {
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
    query !== undefined && (typeof query !== 'string' || query.length > 120)) throw new OperationError('INVALID_OPERATION', 'Team pagination or search is invalid.')
}
function validateTeam(input: { readonly name: string; readonly description?: string }): { name: string; description: string } {
  const name = input.name.trim()
  const description = input.description?.trim() ?? ''
  if (!name || name.length > 120 || description.length > 1000) throw new OperationError('INVALID_OPERATION', 'Team names must contain 1 to 120 characters and descriptions at most 1000 characters.')
  return { name, description }
}
function validateIdentity(value: string, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) throw new OperationError('INVALID_OPERATION', `A valid ${label} id is required.`)
  return value
}
function validateMembershipChange(add: readonly string[], remove: readonly string[], label: string): void {
  const valid = (values: readonly string[]) => Array.isArray(values) && values.length <= 100 && new Set(values).size === values.length && values.every(value => typeof value === 'string' && value.length > 0 && value.length <= 128)
  if (!valid(add) || !valid(remove) || add.some(value => remove.includes(value))) throw new OperationError('INVALID_OPERATION', `Choose up to 100 unique ${label} ids to add or remove, without duplicates.`)
}
function validateBulkRoleChange(input: { readonly userIds: readonly string[]; readonly addRoleIds: readonly string[]; readonly removeRoleIds: readonly string[] }): void {
  const valid = (values: readonly string[], max: number) => Array.isArray(values) && values.length <= max && new Set(values).size === values.length && values.every(value => typeof value === 'string' && value.length > 0 && value.length <= 128)
  if (!valid(input.userIds, 100) || !input.userIds.length || !valid(input.addRoleIds, 64) || !valid(input.removeRoleIds, 64) ||
    input.addRoleIds.some(id => input.removeRoleIds.includes(id)) || !input.addRoleIds.length && !input.removeRoleIds.length ||
    input.userIds.length * (input.addRoleIds.length + input.removeRoleIds.length) > 1000) {
    throw new OperationError('INVALID_OPERATION', 'Choose up to 100 users and bounded, non-overlapping direct role additions or removals.')
  }
}
function validateMembershipPairs(add: readonly AccessUserTeamAssignment[], remove: readonly AccessUserTeamAssignment[]): void {
  const key = (item: AccessUserTeamAssignment) => `${item.userId}\0${item.teamId}`
  const valid = (values: readonly AccessUserTeamAssignment[]) => Array.isArray(values) && values.length <= 100 && values.every(item =>
    item && typeof item.userId === 'string' && item.userId.length > 0 && item.userId.length <= 128 &&
    typeof item.teamId === 'string' && item.teamId.length > 0 && item.teamId.length <= 128)
  const addKeys = valid(add) ? add.map(key) : []
  const removeKeys = valid(remove) ? remove.map(key) : []
  if (!valid(add) || !valid(remove) || !add.length && !remove.length || new Set(addKeys).size !== addKeys.length ||
    new Set(removeKeys).size !== removeKeys.length || addKeys.some(item => removeKeys.includes(item))) {
    throw new OperationError('INVALID_OPERATION', 'Choose up to 100 unique membership additions and removals without overlapping the same user and team.')
  }
}
function handleMembershipResult(result: AccessTeamMembershipResult): void {
  if (result === 'team-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'A selected team no longer exists.')
  if (result === 'user-not-found') throw new OperationError('OPERATION_NOT_FOUND', 'A selected application user no longer exists.')
}
function throwRoleWriteError(error: unknown): never {
  if (isUniqueViolation(error)) throw new OperationError('INVALID_OPERATION', 'A role with this name already exists.')
  throw error
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505'
}

function validPersonName(value: string): boolean { return typeof value === 'string' && value.trim().length <= 120 && !/[\r\n]/.test(value) }
function validateUserProfile(value: Readonly<Record<string, JsonValue>>, options: AccessManagementOptions): Readonly<Record<string, JsonValue>> {
  assertProfileJson(value)
  let serialized: string
  try { serialized = JSON.stringify(value) }
  catch { throw new OperationError('INVALID_OPERATION', 'User profile fields must be serializable JSON.') }
  if (new TextEncoder().encode(serialized).byteLength > 32_768) throw new OperationError('INVALID_OPERATION', 'User profile fields must be a JSON object no larger than 32 KB.')
  return splitAndValidateDocument(options.userFields ?? [], value, {
    complete: false,
    defaults: false,
    scopes: ['document'],
    ...(options.richText ? { richText: options.richText } : {}),
    validateCustomField: (field, item, path) => options.fieldTypes?.validateValue(field.type, item, { field, path }),
  }).document
}
function invitationTokenBytes(token: string): Uint8Array { return Uint8Array.from(token.match(/.{2}/g)!, pair => Number.parseInt(pair, 16)) }
function assertProfileJson(value: unknown): asserts value is Readonly<Record<string, JsonValue>> {
  const active = new Set<object>()
  const visit = (item: unknown, path: string, depth: number): void => {
    if (depth > 32) throw new OperationError('INVALID_OPERATION', 'User profile fields exceed the maximum nesting depth.')
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return
    if (typeof item === 'number' && Number.isFinite(item)) return
    if (typeof item !== 'object') throw new OperationError('INVALID_OPERATION', `User profile value "${path}" is not JSON-compatible.`)
    if (active.has(item)) throw new OperationError('INVALID_OPERATION', `User profile value "${path}" contains a cycle.`)
    if (Object.getOwnPropertySymbols(item).length) throw new OperationError('INVALID_OPERATION', `User profile value "${path}" must not have symbol keys.`)
    active.add(item)
    if (Array.isArray(item)) {
      for (let index = 0; index < item.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, String(index))
        if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) throw new OperationError('INVALID_OPERATION', `User profile value "${path}[${index}]" must be an enumerable JSON value.`)
        visit(descriptor.value, `${path}[${index}]`, depth + 1)
      }
      for (const key of Reflect.ownKeys(item)) if (key !== 'length' && (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length)) {
        throw new OperationError('INVALID_OPERATION', `User profile value "${path}" contains a non-array property.`)
      }
    } else {
      const prototype = Object.getPrototypeOf(item)
      if (prototype !== Object.prototype && prototype !== null) throw new OperationError('INVALID_OPERATION', `User profile value "${path}" must be a plain object.`)
      for (const key of Reflect.ownKeys(item)) {
        if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key)) throw new OperationError('INVALID_OPERATION', `User profile value "${path}" has an invalid key.`)
        const descriptor = Object.getOwnPropertyDescriptor(item, key)
        if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) throw new OperationError('INVALID_OPERATION', `User profile value "${path}.${key}" must be an enumerable JSON value.`)
        visit(descriptor.value, path ? `${path}.${key}` : key, depth + 1)
      }
    }
    active.delete(item)
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new OperationError('INVALID_OPERATION', 'User profile fields must be a plain JSON object.')
  }
  visit(value, '', 0)
}
