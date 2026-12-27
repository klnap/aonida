import { expect, test, vi } from 'vite-plus/test'
import { accountActions } from './account-actions.js'

test('invitation delivery compensates with the same issuer and preserves delivery failure', async () => {
  const failure = new Error('delivery unavailable')
  const revokeInvitation = vi.fn().mockRejectedValue(new Error('revoke failed'))
  const invitation = { id: 'one', email: 'recipient@example.test', expiresAt: 'tomorrow' }
  const access = { createInvitation: async () => ({ invitation, token: 'fixture' }), revokeInvitation }
  const actions = accountActions(access, {
    emailDeliveryAvailable: true,
    sendInvitationEmail: vi.fn().mockRejectedValue(failure),
  })
  await expect(actions.invite(async () => ({ actorId: 'issuer' }))).rejects.toBe(failure)
  expect(revokeInvitation).toHaveBeenCalledExactlyOnceWith({ id: 'one', actorId: 'issuer' })
})

test('missing delivery or expired invitation cannot create an account', async () => {
  const read = vi.fn()
  const establishInvitedAccount = vi.fn()
  const actions = accountActions({ inspectInvitation: async () => null }, { establishInvitedAccount })
  await expect(actions.invite(read)).rejects.toMatchObject({ code: 'UNSUPPORTED_DATABASE_CAPABILITY' })
  expect(read).not.toHaveBeenCalled()
  await expect(actions.acceptInvitation({ token: 'expired' })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
  expect(establishInvitedAccount).not.toHaveBeenCalled()
})

test('deactivation waits for session revocation and propagates a failed revoke', async () => {
  const resolveUser = vi.fn()
  const revokeUserSessions = vi.fn().mockRejectedValue(new Error('offline'))
  const actions = accountActions({ setUserStatus: async input => input, resolveUser }, { revokeUserSessions })
  await expect(actions.changeStatus({ userId: 'target', status: 'inactive' })).rejects.toThrow('offline')
  expect(revokeUserSessions).toHaveBeenCalledExactlyOnceWith('target')
  expect(resolveUser).not.toHaveBeenCalled()
})
