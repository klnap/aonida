import { OperationError } from 'aonida/errors'
import type { AccessManagementAPI } from './access-management.js'
import type { AdminAuthentication } from './authentication.js'

type Input<Key extends 'createInvitation' | 'setUserStatus' | 'assignRoles'> = Parameters<AccessManagementAPI[Key]>[0]

/** Bound to the current App. Transport code supplies the verified issuer, never a body property. */
export function accountActions(access: Pick<AccessManagementAPI, 'inspectInvitation' | 'acceptInvitation' | 'createInvitation' | 'revokeInvitation' | 'setUserStatus' | 'assignRoles' | 'resolveUser'>, authentication: Pick<AdminAuthentication, 'emailDeliveryAvailable' | 'sendInvitationEmail' | 'establishInvitedAccount' | 'revokeUserSessions'>) {
  return {
    async acceptInvitation(input: { token: string; firstName: string; lastName: string; password: string }) {
      const invitation = await access.inspectInvitation(input.token)
      if (!invitation) throw new OperationError('INVALID_OPERATION', 'This invitation is invalid or has expired.')
      const { token, firstName, lastName, password } = input
      const userId = await authentication.establishInvitedAccount({ email: invitation.email, firstName, lastName, password })
      await access.acceptInvitation({ token, userId, firstName, lastName })
    },
    async invite(read: () => Promise<Input<'createInvitation'>>) {
      if (!authentication.emailDeliveryAvailable || !authentication.sendInvitationEmail)
        throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Configure a delivering Email adapter before sending invitations.')
      const input = await read()
      const { invitation, token } = await access.createInvitation(input)
      try {
        await authentication.sendInvitationEmail({ to: invitation.email, token, expiresAt: invitation.expiresAt })
      } catch (error) {
        try { await access.revokeInvitation({ id: invitation.id, actorId: input.actorId }) }
        catch { /* Preserve the original delivery failure. */ }
        throw error
      }
      return invitation
    },
    async changeStatus(input: Input<'setUserStatus'>) {
      const user = await access.setUserStatus(input)
      if (user.status === 'inactive') await authentication.revokeUserSessions(user.userId)
      return { ...user, permissions: (await access.resolveUser(user.userId))?.permissions ?? [] }
    },
    async assignRoles(input: Input<'assignRoles'>) {
      await access.assignRoles(input)
      const current = await access.resolveUser(input.userId)
      if (!current) throw new OperationError('OPERATION_NOT_FOUND', 'No such user.')
      return { userId: input.userId, roles: current.directRoles, effectiveRoleAssignments: current.effectiveRoleAssignments, permissions: current.permissions }
    },
  }
}
