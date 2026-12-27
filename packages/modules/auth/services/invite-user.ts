import { OperationError } from 'aonida/errors'
import type { AccessManagementAPI } from './authorization/access-management.js'
import type { AdminAuthentication } from './authentication/index.js'

import type { InvitationInput } from '../contracts/session.js'

// Shared by the admitted Management route and the server-side service.
// The issuer always comes from verified execution state.
export async function deliverInvitation(
  access: Pick<AccessManagementAPI, 'createInvitation' | 'revokeInvitation'>,
  auth: Pick<AdminAuthentication, 'emailDeliveryAvailable' | 'sendInvitationEmail'>,
  actorId: string, input: InvitationInput,
) {
  if (!auth.emailDeliveryAvailable || !auth.sendInvitationEmail)
    throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Configure a delivering Email adapter before sending invitations.')
  const { invitation, token } = await access.createInvitation({ ...input, actorId })
  try {
    await auth.sendInvitationEmail({ to: invitation.email, token, expiresAt: invitation.expiresAt })
    return invitation
  } catch (error) {
    try { await access.revokeInvitation({ id: invitation.id, actorId }) }
    catch { /* Preserve the original delivery failure. */ }
    throw error
  }
}
