import { createHash } from 'node:crypto'
import { expect, test, vi } from 'vite-plus/test'
import { createAccessManagementAPI } from '../services/authorization/access-management.js'
import { PermissionRegistry } from '../services/authorization/permissions.js'

const api = (store) =>
  createAccessManagementAPI(
    {
      accessControl: {
        getUserAuthorization: async (id) =>
          id === 'missing'
            ? null
            : {
                status: id === 'inactive' ? 'inactive' : 'active',
                superAdmin: id !== 'editor',
              },
        ...store,
      },
    },
    new PermissionRegistry(),
  )
const invitation = {
  actorId: 'owner',
  email: ' New@Example.test ',
  expiresInDays: 2,
  roleIds: ['editor'],
  teamIds: ['team'],
}
const invalid = { code: 'INVALID_OPERATION' }
const conflict = { code: 'CONCURRENCY_CONFLICT' }
const missing = { code: 'OPERATION_NOT_FOUND' }

test('invitation issuance, inspection and acceptance use the same digest and keep the raw token out of storage', async () => {
  const createInvitation = vi.fn(async ({ id, email, expiresAt }) => ({
    id,
    email,
    expiresAt,
    status: 'pending',
  }))
  const inspectInvitation = vi.fn()
  const acceptInvitation = vi.fn()
  const access = api({ createInvitation, inspectInvitation, acceptInvitation })
  const before = Date.now()
  const issued = await access.createInvitation(invitation)
  const stored = createInvitation.mock.calls[0][0]
  expect(stored).toMatchObject({
    actorId: 'owner',
    roleIds: ['editor'],
    teamIds: ['team'],
    email: 'new@example.test',
  })
  expect(JSON.stringify(stored).includes(issued.token)).toBe(false)
  const expires = Date.parse(stored.expiresAt)
  expect(expires).toBeGreaterThanOrEqual(before + 172800000)
  expect(expires).toBeLessThanOrEqual(Date.now() + 172800000)
  const digest = new Uint8Array(
    createHash('sha256').update(Buffer.from(issued.token, 'hex')).digest(),
  )
  expect(stored.tokenDigest).toEqual(digest)
  expect(await access.inspectInvitation('invalid')).toBeNull()
  expect(inspectInvitation).not.toHaveBeenCalled()
  inspectInvitation.mockResolvedValueOnce(issued.invitation)
  expect(await access.inspectInvitation(issued.token)).toEqual(issued.invitation)
  expect(inspectInvitation).toHaveBeenCalledWith(digest)
  for (const change of [
    { status: 'revoked' },
    { status: 'accepted' },
    { expiresAt: new Date(0).toISOString() },
  ]) {
    inspectInvitation.mockResolvedValueOnce({ ...issued.invitation, ...change })
    expect(await access.inspectInvitation(issued.token)).toBeNull()
  }
  const input = { token: issued.token, userId: 'new', firstName: ' Ada ', lastName: ' Example ' }
  const accepted = { ...issued.invitation, status: 'accepted' }
  acceptInvitation.mockResolvedValueOnce(accepted)
  expect(await access.acceptInvitation(input)).toEqual(accepted)
  expect(acceptInvitation).toHaveBeenCalledWith({
    tokenDigest: digest,
    userId: 'new',
    firstName: 'Ada',
    lastName: 'Example',
  })
  for (const [result, error] of [
    ['already-accepted', invalid],
    ['invalid', invalid],
    ['team-not-found', conflict],
    ['role-not-found', conflict],
  ]) {
    acceptInvitation.mockResolvedValueOnce(result)
    await expect(access.acceptInvitation(input)).rejects.toMatchObject(error)
  }
})

test('only an active owner may issue, revoke, change roles or deactivate users', async () => {
  const write = vi.fn()
  const access = api({
    createInvitation: write,
    revokeInvitation: write,
    updateRole: write,
    setUserStatus: write,
  })
  for (const actorId of ['missing', 'inactive', 'editor']) {
    await expect(access.createInvitation({ ...invitation, actorId })).rejects.toMatchObject(invalid)
    await expect(access.revokeInvitation({ actorId, id: 'invite' })).rejects.toMatchObject(invalid)
    await expect(
      access.updateRole({
        actorId,
        id: 'editor',
        expectedVersion: 1,
        name: 'Editor',
        permissions: [],
      }),
    ).rejects.toMatchObject(invalid)
    await expect(
      access.setUserStatus({ actorId, userId: 'second', expectedVersion: 1, status: 'inactive' }),
    ).rejects.toMatchObject(invalid)
  }
  for (const change of [
    { email: 'invalid' },
    { roleIds: ['x', 'x'] },
    { teamIds: ['x', 'x'] },
    { expiresInDays: 0 },
    { expiresInDays: 31 },
  ])
    await expect(access.createInvitation({ ...invitation, ...change })).rejects.toMatchObject(
      invalid,
    )
  expect(write).not.toHaveBeenCalled()
})

test('access changes report deleted identities, lockout and stale versions without retry', async () => {
  const store = { getRole: async (id) => ({ id, permissions: ['documents:read'] }) }
  for (const [method, input, results] of [
    [
      'setUserStatus',
      { userId: 'user', status: 'inactive' },
      [
        ['lockout', invalid],
        ['protected-super-admin', invalid],
        ['not-found', missing],
        ['conflict', conflict],
      ],
    ],
    [
      'assignRoles',
      { userId: 'user', roleIds: ['editor'] },
      [
        ['not-found', missing],
        ['role-not-found', missing],
        ['protected-super-admin', invalid],
      ],
    ],
    [
      'revokeInvitation',
      { id: 'invite' },
      [
        ['not-found', missing],
        ['not-pending', invalid],
      ],
    ],
    [
      'updateRole',
      { id: 'role', name: 'Editor', permissions: ['documents:read'] },
      [
        ['conflict', conflict],
        ['not-found', missing],
      ],
    ],
    [
      'deleteRole',
      { id: 'role' },
      [
        ['assigned', invalid],
        ['not-found', missing],
      ],
    ],
    [
      'createInvitation',
      invitation,
      [
        ['user-exists', invalid],
        ['role-not-found', missing],
        ['team-not-found', missing],
      ],
    ],
  ]) {
    const write = vi.fn()
    store[method === 'assignRoles' ? 'replaceUserRoles' : method] = write
    const access = api(store)
    for (const [result, error] of results) {
      write.mockResolvedValueOnce(result)
      await expect(
        access[method]({ actorId: 'owner', expectedVersion: 1, ...input }),
      ).rejects.toMatchObject(error)
    }
    expect(write).toHaveBeenCalledTimes(results.length)
  }
})
