// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { DashboardClientContext, bootstrapKey } from 'aonida/dashboard/api/dashboard-queries.js'
import { DashboardPrompts } from 'aonida/dashboard/components/dashboard-prompt.js'
import { AccessManagement } from './access-management.js'
import { AccountSettings } from '../account/account-settings.js'

vi.mock('react-i18next', () => {
  const t = (key) => key
  return { useTranslation: () => ({ t, i18n: { language: 'en', dir: () => 'ltr' } }) }
})
const role = {
  id: 'editor',
  name: 'Editor',
  description: '',
  permissions: ['content:read'],
  version: 3,
}
const user = {
  userId: 'one',
  email: 'member@example.test',
  firstName: 'First',
  lastName: 'Member',
  version: 4,
  profile: {},
  status: 'active',
  roles: [],
  effectiveRoleAssignments: [],
  teamMemberships: [],
  permissions: [],
}
const usersKey = ['dashboard', 'access', 'users', '', 'all', '', 'effective', 'all', 1]
const profileKey = ['dashboard', 'account', 'profile']
const rolesKey = ['dashboard', 'access', 'roles']
let root, query
afterEach(async () => {
  await act(async () => root?.unmount())
  query?.clear()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
async function mount(Component, methods) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const client = {
    listAccessUsers: async () => ({ results: [user], pagination: { total: { items: 1 }, nav: { has: { next: false } } } }),
    listAccessTeams: async () => ({ results: [], pagination: { total: { items: 0 }, nav: { has: { next: false } } } }),
    listAccessRoles: async () => [role],
    listAccessPermissions: async () => [],
    getOwnProfile: async () => user,
    listSessions: async () => [],
    ...methods,
  }
  query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  query.setQueryData(bootstrapKey, { administrator: false, models: [], permissions: [] })
  query.setQueryData(['dashboard', 'access', 'permissions'], await client.listAccessPermissions())
  query.setQueryData(rolesKey, [role])
  query.setQueryData(usersKey, await client.listAccessUsers())
  query.setQueryData(profileKey, user)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () =>
    root.render(
      h(
        QueryClientProvider,
        { client: query },
        h(
          DashboardClientContext.Provider,
          { value: client },
          h(DashboardPrompts, null, h(Component)),
        ),
      ),
    ),
  )
}
const button = (key) =>
  [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === key)
const click = (key) => act(async () => button(key).click())
const edit = async (field, value) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
const refresh = (key, value) =>
  act(async () => {
    query.setQueryData(key, value)
    await new Promise((resolve) => notifyManager.schedule(resolve))
  })
test('a background role refresh cannot authorize saving old permissions against a newer version', async () => {
  const updateAccessRole = vi.fn().mockRejectedValue(new Error('conflict'))
  await mount(AccessManagement, { updateAccessRole })
  await click('access.roles')
  await click('access.editRole')
  await edit(document.querySelector('input'), 'Copy editor')
  await refresh(rolesKey, [{ ...role, version: 4, permissions: [] }])
  await click('common.actions.save')
  expect(updateAccessRole).toHaveBeenCalledWith(
    role.id,
    expect.objectContaining({
      name: 'Copy editor',
      expectedVersion: 3,
      permissions: role.permissions,
    }),
  )
})
test('a profile refresh cannot silently rebase a pending name change', async () => {
  const updateOwnProfile = vi.fn().mockRejectedValue(new Error('conflict'))
  await mount(AccountSettings, { updateOwnProfile })
  await edit(document.querySelector('[autocomplete=given-name]'), 'Edited')
  await refresh(profileKey, { ...user, version: 5, lastName: 'New' })
  await click('account.saveProfile')
  expect(updateOwnProfile).toHaveBeenCalledWith(
    expect.objectContaining({ firstName: 'Edited', lastName: 'Member', expectedVersion: 4 }),
  )
})
test('an administrator submits the version shown when editing a member profile', async () => {
  const updateAccessUser = vi.fn().mockRejectedValue(new Error('conflict'))
  await mount(AccessManagement, { updateAccessUser })
  const field = document.querySelector('details form input')
  await edit(field, 'Edited')
  await refresh(usersKey, { results: [{ ...user, version: 5, lastName: 'New' }], pagination: { total: { items: 1 }, nav: { has: { next: false } } } })
  await click('common.actions.save')
  expect(updateAccessUser).toHaveBeenCalledWith(
    user.userId,
    expect.objectContaining({ firstName: 'Edited', lastName: 'Member', expectedVersion: 4 }),
  )
})

test('late permission metadata does not discard a member edit', async () => {
  await mount(AccessManagement, {})
  const field = () => document.querySelector('details form input')
  await edit(field(), 'Unsaved')
  await refresh(
    ['dashboard', 'access', 'permissions'],
    [{ id: 'content:read', group: 'Content', label: 'Read' }],
  )
  expect(field().value).toBe('Unsaved')
  await click('common.actions.cancel')
  expect(field().value).toBe('First')
})

test('invitation retry preserves explicit grants until acknowledged', async () => {
  const createAccessInvitation = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({})
  const listAccessInvitations = vi.fn().mockResolvedValue({ results: [], pagination: { nav: { has: { next: false } } } })
  await mount(AccessManagement, { createAccessInvitation, listAccessInvitations })
  await click('access.invitations')
  const address = document.querySelector('input[type=email]')
  await edit(address, 'new@example.test')
  await act(async () => document.querySelector('fieldset input[type=checkbox]').click())
  await click('access.sendInvitation')
  expect(address.value).toBe('new@example.test')
  await click('access.sendInvitation')
  expect(createAccessInvitation.mock.calls).toEqual(
    Array(2).fill([
      { email: 'new@example.test', roleIds: [role.id], teamIds: [], expiresInDays: 7 },
    ]),
  )
  expect(address.value).toBe('')
  expect(listAccessInvitations).toHaveBeenCalledTimes(2)
})

test('password change requires confirmation and clears all inputs after success', async () => {
  const changePassword = vi.fn()
  await mount(AccountSettings, { changePassword })
  const [current, next, confirm] = document.querySelectorAll('input[type=password]')
  await edit(current, 'Current test phrase')
  await edit(next, 'New test passphrase')
  await edit(confirm, 'Mismatch test phrase')
  await click('account.changePassword')
  expect(changePassword).not.toHaveBeenCalled()
  await edit(confirm, 'New test passphrase')
  await click('account.changePassword')
  expect(changePassword).toHaveBeenCalledWith('Current test phrase', 'New test passphrase')
  expect([current, next, confirm].map((field) => field.value)).toEqual(['', '', ''])
})

test('revoking other sessions consumes confirmation even when the network fails', async () => {
  const revokeOtherSessions = vi.fn().mockRejectedValueOnce(new Error('offline'))
  await mount(AccountSettings, { revokeOtherSessions })
  const password = [...document.querySelectorAll('input[type=password]')].at(-1)
  await edit(password, 'Confirmation')
  await click('account.revokeOthers')
  expect(revokeOtherSessions).toHaveBeenCalledWith('Confirmation')
  expect(password.value).toBe('')
  expect(button('account.revokeOthers').disabled).toBe(true)
})

test('invalid structured edits cannot save the previous value, and cancellation restores the stored profile', async () => {
  const updateAccessUser = vi.fn()
  const member = { ...user, profile: { settings: { limit: 1 } } }
  const profileFields = [{ name: 'settings', path: 'settings', type: 'json' }]
  await mount(AccessManagement, {
    updateAccessUser,
    listAccessUsers: async () => ({ results: [member], pagination: { total: { items: 1 }, nav: { has: { next: false } } }, profileFields }),
  })
  const field = () => document.querySelector('details form textarea')
  await edit(field(), '{"limit":2}')
  await edit(field(), '{"limit":')
  await click('common.actions.save')
  expect(updateAccessUser).not.toHaveBeenCalled()
  await click('common.actions.cancel')
  expect(JSON.parse(field().value)).toEqual({ limit: 1 })
  await edit(field(), '{"limit":3}')
  await click('common.actions.save')
  expect(updateAccessUser).toHaveBeenCalledWith(
    user.userId,
    expect.objectContaining({ profile: { settings: { limit: 3 } }, expectedVersion: 4 }),
  )
})

test('discarding a stale profile draft uses the refreshed version for the next save', async () => {
  const latest = { ...user, version: 5, firstName: 'Updated' }
  const saved = { ...latest, version: 6, lastName: 'Normalized' }
  const updateOwnProfile = vi.fn().mockResolvedValue(saved)
  await mount(AccountSettings, { updateOwnProfile })
  const family = () => document.querySelector('[autocomplete=family-name]')
  await edit(family(), 'Discard')
  await refresh(profileKey, latest)
  await click('common.actions.cancel')
  expect(family().value).toBe('Member')
  expect(updateOwnProfile).not.toHaveBeenCalled()
  await edit(family(), 'New name')
  await click('account.saveProfile')
  expect(updateOwnProfile).toHaveBeenCalledWith(
    expect.objectContaining({ expectedVersion: 5, firstName: 'Updated', lastName: 'New name' }),
  )
  expect(query.getQueryData(profileKey)).toEqual(saved)
  expect(family().value).toBe('Normalized')
  expect(button('common.actions.cancel')).toBeUndefined()
})

test('member status changes use the current row version without submitting pending profile edits', async () => {
  const setUserStatus = vi.fn().mockRejectedValue(new Error('conflict'))
  const updateAccessUser = vi.fn()
  await mount(AccessManagement, { setUserStatus, updateAccessUser })
  const family = () => document.querySelectorAll('details form input')[1]
  await edit(family(), 'Pending')
  await refresh(usersKey, { results: [{ ...user, version: 5 }], pagination: { total: { items: 1 }, nav: { has: { next: false } } } })
  await click('access.deactivate')
  expect(setUserStatus).toHaveBeenCalledWith(user.userId, 5, 'inactive')
  expect(updateAccessUser).not.toHaveBeenCalled()
  expect(family().value).toBe('Pending')
})
