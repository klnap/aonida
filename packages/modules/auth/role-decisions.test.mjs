import { expect, test, vi } from 'vite-plus/test'
import { createAccessManagementAPI } from './access-management.js'
import { PermissionRegistry } from './permissions.js'

function service(store) {
  return createAccessManagementAPI(
    {
      accessControl: {
        getUserAuthorization: async (id) => ({
          status: id === 'disabled' ? 'inactive' : 'active',
          superAdmin: id !== 'editor',
          roles: [],
          effectiveRoleAssignments: [],
        }),
        ...store,
      },
    },
    new PermissionRegistry(),
  )
}
const change = { actorId: 'owner', userIds: ['u'], addRoleIds: ['a'], removeRoleIds: [] }
const ids = (count, prefix = 'a') => Array.from({ length: count }, (_, i) => prefix + i)
const denied = { code: 'INVALID_OPERATION', message: expect.stringMatching(/[a-z]{3}/) }

test('bulk role edits bound both dimensions and total assignments independently', async () => {
  const changeUserRoleAssignments = vi.fn(async () => 'updated')
  const api = service({ changeUserRoleAssignments })
  for (const patch of [
    { userIds: ids(100), addRoleIds: ids(4), removeRoleIds: ids(6, 'r') },
    { addRoleIds: ids(64), removeRoleIds: ids(64, 'r') },
    { userIds: ['u'.repeat(128)], addRoleIds: [], removeRoleIds: ['r'.repeat(128)] },
  ]) {
    await api.changeUserRoleAssignments({ ...change, ...patch })
    expect(changeUserRoleAssignments).toHaveBeenLastCalledWith({ ...change, ...patch })
  }
  changeUserRoleAssignments.mockClear()
  for (const patch of [
    { userIds: [] },
    { userIds: ids(101) },
    { userIds: ids(100), addRoleIds: ids(10), removeRoleIds: ['r'] },
    { addRoleIds: ids(65) },
    { removeRoleIds: ids(65, 'r') },
    { addRoleIds: [] },
    { removeRoleIds: ['a'] },
    ...['userIds', 'addRoleIds', 'removeRoleIds'].flatMap((key) =>
      [null, ['dup', 'dup'], [''], ['a'.repeat(129)], [1], [['nested']]].map((value) => ({
        [key]: value,
      })),
    ),
    { actorId: 'disabled' },
    { actorId: 'editor' },
  ])
    await expect(api.changeUserRoleAssignments({ ...change, ...patch })).rejects.toMatchObject(
      denied,
    )
  expect(changeUserRoleAssignments).not.toHaveBeenCalled()
})

test('only serialization and deadlock failures invite a concurrency retry', async () => {
  const changeUserRoleAssignments = vi.fn()
  const api = service({ changeUserRoleAssignments })
  for (const code of ['40001', '40P01']) {
    changeUserRoleAssignments.mockRejectedValueOnce({ code })
    await expect(api.changeUserRoleAssignments(change)).rejects.toMatchObject({
      code: 'CONCURRENCY_CONFLICT',
    })
  }
  for (const cause of [new Error('offline'), { code: '23505' }, null, 'broken']) {
    changeUserRoleAssignments.mockRejectedValueOnce(cause)
    await expect(api.changeUserRoleAssignments(change)).rejects.toBe(cause)
  }
})

test('denied role changes keep raw identifiers out of sampled diagnostics', async () => {
  const actorId = 'synthetic-actor-id'
  const userId = 'synthetic-target-id'
  const samples = []
  const changeUserRoleAssignments = vi.fn()
  const api = createAccessManagementAPI({
    accessControl: {
      getUserAuthorization: async () => ({
        status: 'active',
        superAdmin: false,
        roles: [],
        effectiveRoleAssignments: [],
      }),
      changeUserRoleAssignments,
    },
  }, new PermissionRegistry(), { logger: entry => samples.push(entry) })

  await api.resolveUser(actorId)
  await expect(api.changeUserRoleAssignments({
    actorId,
    userIds: [userId],
    addRoleIds: ['role'],
    removeRoleIds: [],
  })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
  expect(changeUserRoleAssignments).not.toHaveBeenCalled()
  expect(samples).toEqual([
    { level: 'debug', component: 'authentication', event: 'grants.compiled', count: 1 },
  ])
  expect(JSON.stringify(samples)).not.toContain(actorId)
  expect(JSON.stringify(samples)).not.toContain(userId)
})

test('name collisions are safe input errors while unexpected database failures retain their identity', async () => {
  const write = vi.fn()
  const api = service({
    getRole: async (id) => ({ id, permissions: ['documents:read'] }),
    createRole: write,
    updateRole: write,
  })
  const input = {
    actorId: 'owner',
    name: 'Editors',
    permissions: ['documents:read'],
    id: 'r',
    expectedVersion: 1,
  }
  for (const method of ['createRole', 'updateRole']) {
    write.mockRejectedValueOnce({ code: '23505', detail: 'internal data' })
    await expect(api[method](input)).rejects.toMatchObject({
      ...denied,
      message: expect.stringMatching(/role with this name already exists/i),
    })
    for (const cause of [new Error('unavailable'), { code: '23503' }, null]) {
      write.mockRejectedValueOnce(cause)
      await expect(api[method](input)).rejects.toBe(cause)
    }
  }
})

test('direct and inherited grants drop obsolete and protected entries before delegation', async () => {
  const reader = { id: 'r', permissions: ['documents:read'] }
  const mixed = { id: 'm', permissions: ['documents:read', 'configuration:write', 'removed:write'] }
  const writer = { id: 'w', permissions: ['documents:write'] }
  const elevated = { id: 'e', permissions: ['documents:read', 'documents:delete'] }
  const state = {
    status: 'active',
    superAdmin: false,
    roles: [mixed],
    effectiveRoleAssignments: [
      { role: mixed, direct: true },
      { role: writer, direct: false },
      { role: reader, direct: false },
    ],
  }
  const api = service({
    getUserAuthorization: async (id) =>
      id === 'inactive' ? { ...state, status: 'inactive' } : state,
    listRoles: async () => [reader, mixed, writer, elevated],
  })
  const user = await api.resolveUser('editor')
  expect(user.permissions).toEqual(['documents:read', 'documents:write'])
  expect(user.directRoles).toEqual([{ id: 'm', permissions: ['documents:read'] }])
  expect(await api.listAssignableTeamRoles('editor')).toEqual([reader, writer])
  expect((await api.resolveUser('inactive')).permissions).toEqual([])
  await expect(api.listAssignableTeamRoles('inactive')).rejects.toMatchObject(denied)
  expect(mixed.permissions).toHaveLength(3)
})

test('editing a role cannot erase grants hidden by an inactive module', async () => {
  const updateRole = vi.fn()
  const api = service({
    getRole: async (id) => ({ id, permissions: ['documents:read', 'archive:write'] }),
    updateRole,
  })
  await expect(
    api.updateRole({
      actorId: 'owner',
      id: 'r',
      expectedVersion: 1,
      name: 'Editors',
      permissions: ['documents:read'],
    }),
  ).rejects.toMatchObject({
    ...denied,
    message: expect.stringMatching(/unavailable role permissions/i),
  })
  expect(updateRole).not.toHaveBeenCalled()
})
