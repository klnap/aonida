import type { JsonValue } from 'aonida/models'

export interface AccessRoleRecord {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly permissions: readonly string[]
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface AccessRoleMember {
  readonly id: string
  readonly name: string
  readonly email: string
}

export interface AccessTeamRecord {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly memberCount: number
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface AccessTeamMember {
  readonly userId: string
  readonly name: string
  readonly email: string
  readonly status: 'active' | 'inactive'
}

export interface AccessTeamReference { readonly id: string; readonly name: string }
export interface AccessUserTeamAssignment { readonly userId: string; readonly teamId: string }
export interface AccessUserRoleAssignment {
  readonly role: AccessRoleRecord
  readonly direct: boolean
  readonly teams: readonly AccessTeamReference[]
}

export interface AccessTeamListQuery {
  readonly query?: string
  readonly page: number
  readonly limit: number
}

export interface AccessTeamMemberListQuery extends AccessTeamListQuery { readonly teamId: string }
export interface AccessUserTeamListQuery extends AccessTeamListQuery { readonly userId: string }
export interface AccessRoleTeamListQuery extends AccessTeamListQuery { readonly roleId: string }

export interface AccessTeamListResult { readonly teams: readonly AccessTeamRecord[]; readonly total: number }
export interface AccessTeamMemberListResult { readonly members: readonly AccessTeamMember[]; readonly total: number }
export interface AccessTeamRoleChangeInput {
  readonly teamId: string
  readonly addRoleIds: readonly string[]
  readonly removeRoleIds: readonly string[]
  readonly actorId: string
  readonly registeredPermissionIds: readonly string[]
  readonly protectedPermissionIds: readonly string[]
}
export type AccessTeamRoleChangeResult = 'updated' | 'team-not-found' | 'role-not-found' | 'forbidden'

export type AccessTeamMembershipResult = 'updated' | 'team-not-found' | 'user-not-found'

export interface AccessUserState {
  readonly userId: string
  readonly status: 'active' | 'inactive'
  readonly superAdmin: boolean
  readonly roles: readonly AccessRoleRecord[]
  /** All team memberships, including teams that do not provide roles. */
  readonly teamMemberships: readonly AccessTeamReference[]
  /** Unique effective role identities with their direct and team assignment sources. */
  readonly effectiveRoleAssignments: readonly AccessUserRoleAssignment[]
}

export interface AccessUserRecord extends AccessUserState {
  readonly email: string
  readonly name: string
  readonly firstName: string
  readonly lastName: string
  readonly profile: Readonly<Record<string, JsonValue>>
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface AccessUserListQuery {
  readonly query?: string
  readonly status?: 'active' | 'inactive'
  readonly roleId?: string
  readonly roleAssignment?: 'direct' | 'effective'
  readonly teamId?: string
  readonly withoutTeams?: boolean
  readonly page: number
  readonly limit: number
}

export interface AccessUserListResult {
  readonly users: readonly AccessUserRecord[]
  readonly total: number
}

/** Least-privilege identity data for server-side mentions and notification delivery. */
export interface ActiveAccessUser { readonly id: string; readonly name: string; readonly email: string }

export type AccessInvitationStatus = 'pending' | 'accepted' | 'expired' | 'revoked'
export interface AccessInvitationRecord {
  readonly id: string
  readonly email: string
  readonly status: AccessInvitationStatus
  readonly roleIds: readonly string[]
  readonly teamIds: readonly string[]
  readonly expiresAt: string
  readonly createdAt: string
  readonly createdBy: string | null
  readonly acceptedAt: string | null
}
export interface AccessInvitationList { readonly invitations: readonly AccessInvitationRecord[]; readonly total: number }

/** Database-neutral RBAC storage. These methods never resolve authentication credentials or sessions. */
interface StoredAvatar { id: string; storage: string; key: string; type: string }
export interface AccessControlDatabaseOperations {
  teamActivity?(viewer: string): Promise<readonly { id: string; name: string; avatar?: string; lastActive?: string }[]>
  avatar?(viewer: string, id: string): Promise<StoredAvatar | null>
  replaceAvatar?(userId: string, expected: string | null, avatar: StoredAvatar | null): Promise<{ previous: StoredAvatar | null } | null>
  listRoles(): Promise<readonly AccessRoleRecord[]>
  getRole(id: string): Promise<AccessRoleRecord | null>
  createRole(input: { readonly id: string; readonly name: string; readonly description: string; readonly permissions: readonly string[]; readonly actorId: string }): Promise<AccessRoleRecord>
  updateRole(input: { readonly id: string; readonly expectedVersion: number; readonly name: string; readonly description: string; readonly permissions: readonly string[]; readonly actorId: string }): Promise<AccessRoleRecord | 'conflict' | 'not-found'>
  deleteRole(id: string): Promise<'deleted' | 'assigned' | 'not-found'>
  listRoleMembers(id: string): Promise<readonly AccessRoleMember[]>
  getUserAuthorization(userId: string, lock?: 'share'): Promise<AccessUserState | null>
  /** Checks an active directory identity while holding a row lock until the enclosing transaction ends. */
  isActiveUser(userId: string): Promise<boolean>
  getUserProfile(userId: string): Promise<AccessUserRecord | null>
  listUsers(query: AccessUserListQuery): Promise<AccessUserListResult>
  listEligibleUsers(query: { readonly query?: string; readonly limit: number }): Promise<readonly ActiveAccessUser[]>
  listInvitations(query: { readonly page: number; readonly limit: number; readonly status?: AccessInvitationStatus }): Promise<AccessInvitationList>
  createInvitation(input: { readonly id: string; readonly email: string; readonly roleIds: readonly string[]; readonly teamIds: readonly string[]; readonly tokenDigest: Uint8Array; readonly expiresAt: string; readonly actorId: string }): Promise<AccessInvitationRecord | 'user-exists' | 'role-not-found' | 'team-not-found'>
  inspectInvitation(tokenDigest: Uint8Array): Promise<AccessInvitationRecord | null>
  revokeInvitation(id: string): Promise<'revoked' | 'not-found' | 'not-pending'>
  acceptInvitation(input: { readonly tokenDigest: Uint8Array; readonly userId: string; readonly firstName: string; readonly lastName: string }): Promise<AccessInvitationRecord | 'invalid' | 'role-not-found' | 'team-not-found' | 'already-accepted'>
  updateUser(input: { readonly userId: string; readonly expectedVersion: number; readonly firstName: string; readonly lastName: string; readonly profile: Readonly<Record<string, JsonValue>>; readonly actorId: string }): Promise<AccessUserRecord | 'conflict' | 'not-found' | 'protected-super-admin'>
  updateOwnUserProfile(input: { readonly userId: string; readonly expectedVersion: number; readonly firstName: string; readonly lastName: string; readonly profile: Readonly<Record<string, JsonValue>> }): Promise<AccessUserRecord | 'conflict' | 'not-found'>
  setUserStatus(input: { readonly userId: string; readonly expectedVersion: number; readonly status: 'active' | 'inactive'; readonly actorId: string }): Promise<AccessUserRecord | 'conflict' | 'not-found' | 'protected-super-admin' | 'lockout'>
  replaceUserRoles(input: { readonly userId: string; readonly roleIds: readonly string[]; readonly actorId: string }): Promise<'updated' | 'not-found' | 'role-not-found' | 'protected-super-admin'>
  changeUserRoleAssignments(input: { readonly userIds: readonly string[]; readonly addRoleIds: readonly string[]; readonly removeRoleIds: readonly string[]; readonly actorId: string }): Promise<'updated' | 'user-not-found' | 'role-not-found' | 'protected-super-admin'>
  changeUserMemberships(input: { readonly add: readonly AccessUserTeamAssignment[]; readonly remove: readonly AccessUserTeamAssignment[]; readonly actorId: string; readonly registeredPermissionIds: readonly string[]; readonly protectedPermissionIds: readonly string[] }): Promise<'updated' | 'team-not-found' | 'user-not-found' | 'forbidden'>
  listTeams(query: AccessTeamListQuery): Promise<AccessTeamListResult>
  createTeam(input: { readonly id: string; readonly name: string; readonly description: string }): Promise<AccessTeamRecord>
  updateTeam(input: { readonly id: string; readonly expectedVersion: number; readonly name: string; readonly description: string }): Promise<AccessTeamRecord | 'conflict' | 'not-found'>
  deleteTeam(id: string): Promise<'deleted' | 'not-found' | 'pending-invitation'>
  listTeamMembers(query: AccessTeamMemberListQuery): Promise<AccessTeamMemberListResult>
  listTeamCandidates(input: { readonly query?: string; readonly limit: number }): Promise<readonly AccessTeamMember[]>
  listTeamRoles(teamId: string): Promise<readonly AccessRoleRecord[] | null>
  listRoleTeams(query: AccessRoleTeamListQuery): Promise<AccessTeamListResult | 'role-not-found'>
  changeTeamRoles(input: AccessTeamRoleChangeInput): Promise<AccessTeamRoleChangeResult>
  changeTeamMembers(input: { readonly teamId: string; readonly addUserIds: readonly string[]; readonly removeUserIds: readonly string[]; readonly actorId: string; readonly registeredPermissionIds: readonly string[]; readonly protectedPermissionIds: readonly string[] }): Promise<AccessTeamMembershipResult | 'forbidden'>
  listUserTeams(query: AccessUserTeamListQuery): Promise<AccessTeamListResult | 'user-not-found'>
  changeUserTeams(input: { readonly userId: string; readonly addTeamIds: readonly string[]; readonly removeTeamIds: readonly string[]; readonly actorId: string; readonly registeredPermissionIds: readonly string[]; readonly protectedPermissionIds: readonly string[] }): Promise<AccessTeamMembershipResult | 'forbidden'>
}
