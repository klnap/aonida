import type { AccessManagementAPI } from '../services/authorization/access-management.js'

export type InvitationInput = Omit<Parameters<AccessManagementAPI['createInvitation']>[0], 'actorId'>

export interface Credentials {
  readonly email: string
  readonly password: string
  readonly code?: string
}
