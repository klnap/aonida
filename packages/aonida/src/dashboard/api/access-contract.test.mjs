import { expect, test } from 'vite-plus/test'
import { DashboardClient } from './client.js'

const common = {
  name: 'Reviewers',
  description: 'Editorial',
  version: 3,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-02',
}
const team = { ...common, id: 'desk', memberCount: 4 }
const role = { ...common, id: 'review', permissions: ['documents:read'] }
const user = {
  userId: 'writer',
  email: 'writer@example.test',
  name: 'Writer',
  firstName: 'Desk',
  lastName: 'Writer',
  status: 'active',
  profile: {},
  superAdmin: false,
  roles: [],
  teamMemberships: [team],
  effectiveRoleAssignments: [{ role, direct: false, teams: [team] }],
  permissions: role.permissions,
  version: 4,
  createdAt: common.createdAt,
  updatedAt: common.updatedAt,
}
const clientFor = (reply) =>
  new DashboardClient('/api/admin', async () => Response.json({ contractVersion: 1, ...reply }))
const unknown = { code: 'INVALID_RESPONSE', outcome: 'unknown' }

test('changes to a team, role or user require acknowledgement of that specific identity', async () => {
  const update = { name: 'New', description: 'Updated', expectedVersion: 2 }
  const profile = { firstName: 'New', lastName: 'Writer', profile: {}, expectedVersion: 3 }
  const client = clientFor({ team, role, user })
  for (const [id, change, result] of [
    [team.id, (id) => client.updateAccessTeam(id, update), team],
    [
      role.id,
      (id) => client.updateAccessRole(id, { ...update, permissions: role.permissions }),
      role,
    ],
    [user.userId, (id) => client.updateAccessUser(id, profile), user],
    [user.userId, (id) => client.setUserStatus(id, 3, 'active'), user],
  ]) {
    expect(await change(id)).toEqual(result)
    await expect(change('another')).rejects.toMatchObject(unknown)
  }
})

test('incomplete or misdirected assignment receipts do not confirm a write', async () => {
  const client = clientFor({
    updated: true,
    teamId: 'another',
    userId: 'another',
    deleted: true,
    id: 'another',
  })
  for (const send of [
    () => client.changeAccessTeamMembers('desk', { addUserIds: ['writer'], removeUserIds: [] }),
    () => client.changeAccessTeamRoles('desk', { addRoleIds: ['review'], removeRoleIds: [] }),
    () => client.changeAccessUserTeams('writer', { addTeamIds: [], removeTeamIds: ['desk'] }),
    () => client.deleteAccessTeam('desk'),
    () => client.deleteAccessRole('review'),
  ])
    await expect(send()).rejects.toMatchObject(unknown)
})

test('team directories preserve search boundaries and reject incomplete role and member projections', async () => {
  const urls = []
  const page = { query: 'Desk & News + PL', limit: 4, page: 2 }
  const client = new DashboardClient('/api/admin', async (url) => {
    urls.push(new URL(url, 'http://localhost'))
    return Response.json({ contractVersion: 1, results: [team], pagination: { mode: 'page', page: 2, limit: 4, range: { from: 5, to: 5 }, total: { items: 5, pages: 2 }, nav: { has: { prev: true, next: false }, pages: { prev: 1, next: null } } } })
  })
  for (const read of [
    () => client.listAccessTeams(page),
    () => client.listAccessUserTeams('writer', page),
    () => client.listAccessRoleTeams('review', page),
  ])
    expect(await read()).toMatchObject({ results: [team], pagination: { total: { items: 5 } } })
  expect(urls.map((url) => url.pathname.split('/access/')[1])).toEqual([
    'teams',
    'users/writer/teams',
    'roles/review/teams',
  ])
  for (const url of urls)
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: page.query, pagination: JSON.stringify({ page: 2, limit: 4, total: true }) })
  const invalid = { code: 'INVALID_RESPONSE' }
  await expect(
    clientFor({ users: [{ ...user, status: 'unknown' }] }).listAccessTeamCandidates(),
  ).rejects.toMatchObject(invalid)
  await expect(
    clientFor({ roles: [role], teamId: 'another' }).listAccessTeamRoles(team.id),
  ).rejects.toMatchObject(invalid)
  await expect(
    clientFor({ roles: [{ ...role, permissions: [false] }] }).listAssignableTeamRoles(),
  ).rejects.toMatchObject(invalid)
})
