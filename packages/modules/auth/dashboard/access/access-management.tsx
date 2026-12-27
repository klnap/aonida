import { useAppForm, useField } from 'aonida/dashboard/models/form-hooks.js'
import { DataView } from 'aonida/dashboard/layouts/data-view.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { DashboardField } from 'aonida/contracts/dashboard'
import { Alert, Button, Input, Textarea, Drawer } from 'aonida/ui'
import { createDataTableColumnHelper, DataTable, useDataTable } from 'aonida/dashboard/components/data-table.js'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { Page, Section } from 'aonida/dashboard/layouts/page.js'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'

const pageSize = 20

// Keep the cell component stable when permission metadata or pending actions change.
function UserActions({ row }: { row: { original: { actions: ReactNode } } }) {
  return row.original.actions
}

/** Super Admin-only user and role assignment surface. Server-side Management routes enforce the Super Admin grant. */
export function AccessManagement() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const queryForm = useAppForm({ defaultValues: { query: '' } })
  const queryField = useField({ form: queryForm, name: 'query' })
  const query = queryField.state.value
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<'all' | 'active' | 'inactive'>('all')
  const [roleFilter, setRoleFilter] = useState('')
  const [roleAssignment, setRoleAssignment] = useState<'direct' | 'effective'>('effective')
  const [teamFilter, setTeamFilter] = useState('all')
  const [selectedUsers, setSelectedUsers] = useState<Record<string, boolean>>({})
  const [bulkRoleIds, setBulkRoleIds] = useState<string[]>([])
  const [bulkTeamIds, setBulkTeamIds] = useState<string[]>([])
  const [page, setPage] = useState(1)
  const [selectedRoles, setSelectedRoles] = useState<Record<string, string[]>>({})
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<string>()
  const [view, setView] = useState<'users' | 'roles' | 'invitations'>('users')
  const users = useQuery({
    queryKey: ['dashboard', 'access', 'users', search, status, roleFilter, roleAssignment, teamFilter, page],
    queryFn: ({ signal }) => client.listAccessUsers({ ...(search ? { query: search } : {}), ...(status === 'all' ? {} : { status }), ...(roleFilter ? { roleId: roleFilter, roleAssignment } : {}), ...(teamFilter === 'without' ? { withoutTeams: true } : teamFilter !== 'all' ? { teamId: teamFilter } : {}), page, limit: pageSize }, signal),
    staleTime: 0,
  })
  const roles = useQuery({ queryKey: ['dashboard', 'access', 'roles'], queryFn: () => client.listAccessRoles(), staleTime: 0 })
  const permissionMetadata = useQuery({ queryKey: ['dashboard', 'access', 'permissions'], queryFn: () => client.listAccessPermissions(), staleTime: 60_000 })
  const teams = useQuery({ queryKey: ['dashboard', 'access', 'teams', 'options'], queryFn: ({ signal }) => client.listAccessTeams({ page: 1, limit: 100 }, signal), staleTime: 0 })
  const refresh = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ['dashboard', 'access'] }), queryClient.invalidateQueries({ queryKey: ['dashboard', 'bootstrap'] })]) }
  const run = async (id: string, operation: () => Promise<unknown>) => {
    setPending(id); setError(undefined)
    try { await operation(); await refresh() }
    catch { setError(t('access.saveFailed')) }
    finally { setPending(undefined) }
  }
  const rows = users.data?.results ?? []
  const totalPages = Math.max(1, Math.ceil((users.data?.pagination.total.items ?? 0) / pageSize))
  const userRows = rows.map(user => ({
    ...user,
    actions: <div className="flex flex-wrap items-center justify-end gap-2"><UserDetails user={user} fields={users.data?.profileFields ?? []} /><UserTeams userId={user.userId} /><UserSessions userId={user.userId} />{user.superAdmin ? <span className="text-xs text-ui-fg-subtle">{t('access.superAdminProtected')}</span> : <Button type="button" size="sm" variant={user.status === 'active' ? 'secondary' : "default"} loading={pending === `${user.userId}:status`} disabled={pending !== undefined} onClick={() => void run(`${user.userId}:status`, () => client.setUserStatus(user.userId, user.version, user.status === 'active' ? 'inactive' : 'active'))}>{user.status === 'active' ? t('access.deactivate') : t('access.activate')}</Button>}</div>,
  }))
  type UserRow = typeof userRows[number]
  const userColumn = createDataTableColumnHelper<UserRow>()
  const userColumns = useMemo(() => [
    userColumn.display({ id: 'user', header: t('access.user'), cell: ({ row: { original: user } }) => <div><div className="font-medium text-ui-fg-base">{user.name || user.email}{user.superAdmin && <span className="ms-2 rounded bg-ui-bg-subtle px-1.5 py-0.5 text-[11px]">{t('access.superAdmin')}</span>}</div><div className="text-xs">{user.email}</div></div> }),
    userColumn.select(),
    userColumn.display({ id: 'roles', header: t('access.roles'), cell: ({ row: { original: user } }) => {
      const roleIds = selectedRoles[user.userId] ?? user.roles.map(role => role.id)
      const changed = selectedRoles[user.userId] !== undefined && [...roleIds].sort().join('\\0') !== user.roles.map(role => role.id).sort().join('\\0')
      return <details className="group"><summary className="cursor-pointer text-ui-fg-base focus-visible:outline-2 focus-visible:outline-ui-border-interactive">{t('access.roleCount', { count: user.roles.length })}</summary>
        {user.superAdmin ? <p className="mt-2 text-xs text-ui-fg-subtle">{t('access.superAdminProtected')}</p> : <div className="mt-2 grid gap-2">
          <h3 className="text-xs font-semibold text-ui-fg-base">{t('access.directRoles')}</h3>
          {(roles.data ?? []).map(role => <label key={role.id} className="flex items-center gap-2 text-xs text-ui-fg-base"><input type="checkbox" checked={roleIds.includes(role.id)} disabled={pending !== undefined} onChange={event => setSelectedRoles(current => ({ ...current, [user.userId]: event.target.checked ? [...roleIds, role.id] : roleIds.filter(id => id !== role.id) }))} />{role.name}</label>)}
          {changed && <Button type="button" size="sm" variant="secondary" loading={pending === `${user.userId}:roles`} disabled={pending !== undefined} onClick={() => void run(`${user.userId}:roles`, async () => { await client.replaceUserRoles(user.userId, roleIds); setSelectedRoles(current => { const next = { ...current }; delete next[user.userId]; return next }) })}>{t('access.saveRoles')}</Button>}
          <div className="grid gap-1 border-t border-ui-border-base pt-2"><h3 className="text-xs font-semibold text-ui-fg-base">{t('access.inheritedRoles')}</h3>
            {user.effectiveRoleAssignments.filter(assignment => assignment.teams.length > 0).map(assignment => <p key={assignment.role.id} className="text-xs text-ui-fg-subtle">{assignment.role.name} · {assignment.teams.map((team, index) => <span key={team.id}>{index > 0 && ', '}<a className="underline-offset-4 hover:underline" href="/dashboard/settings/access/teams">{team.name}</a></span>)}</p>)}
            {!user.effectiveRoleAssignments.some(assignment => assignment.teams.length > 0) && <p className="text-xs text-ui-fg-subtle">{t('settings.teams.noRoles')}</p>}
          </div>
          <div className="grid gap-1 border-t border-ui-border-base pt-2"><h3 className="text-xs font-semibold text-ui-fg-base">{t('access.effectiveRoles')}</h3>
            {user.effectiveRoleAssignments.map(assignment => <p key={assignment.role.id} className="text-xs text-ui-fg-base">{assignment.role.name}</p>)}
            {!user.effectiveRoleAssignments.length && <p className="text-xs text-ui-fg-subtle">{t('settings.teams.noRoles')}</p>}
          </div>
        </div>}
      </details>
    } }),
    userColumn.display({ id: 'teams', header: t('settings.teams.title'), cell: ({ row: { original: user } }) => <div className="max-w-48 truncate text-xs text-ui-fg-subtle" title={user.teamMemberships.map(team => team.name).join(', ')}>{user.teamMemberships.length ? user.teamMemberships.map(team => team.name).join(', ') : t('access.withoutTeams')}</div> }),
    userColumn.display({ id: 'permissions', header: t('access.effectivePermissions'), cell: ({ row: { original: user } }) => <details><summary className="cursor-pointer text-ui-fg-base">{t('access.permissionCount', { count: user.permissions.length })}</summary><div className="mt-2 grid max-h-40 gap-1 overflow-y-auto">{user.permissions.map(permission => { const metadata = permissionMetadata.data?.find(entry => entry.id === permission); const label = typeof metadata?.label === 'string' ? metadata.label : metadata?.label?.en ?? permission; return <div key={permission}><span className="text-[10px] text-ui-fg-base">{label}</span><code className="ms-1 text-[9px] text-ui-fg-subtle">{permission}</code></div> })}<p className="text-[10px] text-ui-fg-subtle">{t('access.conditionalAccessNote')}</p></div></details> }),
    userColumn.accessor('status', { header: t('access.status'), cell: ({ getValue }) => t(`access.${getValue()}`) }),
    userColumn.display({ id: 'actions', header: () => <div className="text-end">{t('access.actions')}</div>, cell: UserActions }),
  ], [t, selectedRoles, roles.data, permissionMetadata.data, pending, client])
  const userTable = useDataTable({ data: userRows, columns: userColumns, getRowId: user => user.userId, isLoading: users.isLoading,
    rowSelection: { state: selectedUsers, onRowSelectionChange: next => setSelectedUsers(next), enableRowSelection: row => !row.original.superAdmin && (row.getIsSelected() || Object.values(selectedUsers).filter(Boolean).length < 100) } })
  const selectedIds = Object.entries(selectedUsers).filter(([, selected]) => selected).map(([id]) => id)
  const bulkRun = async (operation: () => Promise<unknown>) => {
    if (!selectedIds.length || pending) return
    setPending('bulk'); setError(undefined)
    try { await operation(); setSelectedUsers({}); setBulkRoleIds([]); setBulkTeamIds([]); await refresh() }
    catch { setError(t('access.saveFailed')) }
    finally { setPending(undefined) }
  }

  return <div className="mx-auto w-full max-w-[1400px]">
    <Page>
      <Page.Header><div className="min-w-0"><Page.Title>{t('access.title')}</Page.Title><Page.Description>{t('access.description')}</Page.Description></div></Page.Header>
      <Page.Main>
        {error && <Alert variant="destructive">{error}</Alert>}
        <div className="flex gap-2" aria-label={t('access.title')}>
          <Button type="button" variant={view === 'users' ? "default" : "ghost"} onClick={() => setView('users')}>{t('access.users')}</Button>
          <Button type="button" variant={view === 'roles' ? "default" : "ghost"} onClick={() => setView('roles')}>{t('access.roles')}</Button>
          <Button type="button" variant={view === 'invitations' ? "default" : "ghost"} onClick={() => setView('invitations')}>{t('access.invitations')}</Button>
        </div>
        {view === 'roles' ? <RoleManagement /> : view === 'invitations' ? <InvitationManagement /> : <>
        <Section>
          <Section.Header><div className="min-w-0"><h2 className="text-sm font-semibold text-ui-fg-base">{t('access.users')}</h2><p className="mt-1 text-xs text-ui-fg-subtle">{t('access.usersDescription')}</p></div></Section.Header>
          <Section.Body>
            <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); setPage(1); setSearch(query.trim()); setSelectedUsers({}) }}>
              <label className="grid min-w-56 flex-1 gap-1 text-xs text-ui-fg-subtle">{t('access.search')}<Input value={query} maxLength={120} onChange={event => queryField.handleChange(event.target.value)} /></label>
              <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('access.status')}<select className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm text-ui-fg-base" value={status} onChange={event => { setStatus(event.target.value as typeof status); setPage(1); setSelectedUsers({}) }}>
                <option value="all">{t('access.allStatuses')}</option><option value="active">{t('access.active')}</option><option value="inactive">{t('access.inactive')}</option>
              </select></label>
              <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('access.roleFilter')}<select className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm text-ui-fg-base" value={roleFilter} onChange={event => { setRoleFilter(event.target.value); setPage(1); setSelectedUsers({}) }}>
                <option value="">{t('access.allRoles')}</option>{(roles.data ?? []).map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
              </select></label>
              {roleFilter && <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('access.assignmentSource')}<select className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm text-ui-fg-base" value={roleAssignment} onChange={event => { setRoleAssignment(event.target.value as typeof roleAssignment); setPage(1); setSelectedUsers({}) }}><option value="effective">{t('access.effectiveRoles')}</option><option value="direct">{t('access.directRoles')}</option></select></label>}
              <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('settings.teams.title')}<select className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm text-ui-fg-base" value={teamFilter} onChange={event => { setTeamFilter(event.target.value); setPage(1); setSelectedUsers({}) }}><option value="all">{t('access.allTeams')}</option><option value="without">{t('access.withoutTeamsFilter')}</option>{(teams.data?.results ?? []).map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label>
              <Button type="submit" variant="secondary">{t('access.searchAction')}</Button>
            </form>
            {selectedIds.length > 0 && <div className="mb-4 grid gap-2 rounded-md border border-ui-border-base p-3 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-2 sm:col-span-2"><p className="text-xs text-ui-fg-subtle">{t('access.selectedUsers', { count: selectedIds.length })}</p><Button type="button" size="sm" variant="ghost" onClick={() => setSelectedUsers({})}>{t('access.clearSelection')}</Button></div>
              <div className="flex flex-wrap items-end gap-2"><label className="grid gap-1 text-xs text-ui-fg-subtle">{t('access.directRoles')}<select multiple size={3} className="min-w-48 rounded-md border border-ui-border-base bg-ui-bg-base px-2 py-1 text-sm text-ui-fg-base" value={bulkRoleIds} onChange={event => setBulkRoleIds(Array.from(event.currentTarget.selectedOptions, option => option.value))}>{(roles.data ?? []).map(role => <option key={role.id} value={role.id}>{role.name}</option>)}</select></label><Button type="button" size="sm" disabled={!bulkRoleIds.length || selectedIds.length * bulkRoleIds.length > 1000 || pending !== undefined} onClick={() => void bulkRun(() => client.changeUsersDirectRoles({ userIds: selectedIds, addRoleIds: bulkRoleIds, removeRoleIds: [] }))}>{t('access.addDirectRole')}</Button><Button type="button" size="sm" variant="secondary" disabled={!bulkRoleIds.length || selectedIds.length * bulkRoleIds.length > 1000 || pending !== undefined} onClick={() => void bulkRun(() => client.changeUsersDirectRoles({ userIds: selectedIds, addRoleIds: [], removeRoleIds: bulkRoleIds }))}>{t('access.removeDirectRole')}</Button></div>
              <div className="flex flex-wrap items-end gap-2"><label className="grid gap-1 text-xs text-ui-fg-subtle">{t('settings.teams.title')}<select multiple size={3} className="min-w-48 rounded-md border border-ui-border-base bg-ui-bg-base px-2 py-1 text-sm text-ui-fg-base" value={bulkTeamIds} onChange={event => setBulkTeamIds(Array.from(event.currentTarget.selectedOptions, option => option.value))}>{(teams.data?.results ?? []).map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label><Button type="button" size="sm" disabled={!bulkTeamIds.length || selectedIds.length * bulkTeamIds.length > 100 || pending !== undefined} onClick={() => void bulkRun(() => client.changeUserMemberships({ add: selectedIds.flatMap(userId => bulkTeamIds.map(teamId => ({ userId, teamId }))), remove: [] }))}>{t('access.addToTeam')}</Button><Button type="button" size="sm" variant="secondary" disabled={!bulkTeamIds.length || selectedIds.length * bulkTeamIds.length > 100 || pending !== undefined} onClick={() => void bulkRun(() => client.changeUserMemberships({ add: [], remove: selectedIds.flatMap(userId => bulkTeamIds.map(teamId => ({ userId, teamId }))) }))}>{t('access.removeFromTeam')}</Button></div>
            </div>}
            {users.isError || roles.isError ? <Alert variant="destructive">{t('access.loadFailed')}</Alert> : <DataView><DataView.Content><DataTable instance={userTable}><DataTable.Table emptyState={{ empty: { heading: t('access.noUsers') }, filtered: { heading: t('access.noUsers') } }} /></DataTable></DataView.Content></DataView>}
            <div className="mt-4 flex items-center justify-between gap-3 text-xs text-ui-fg-subtle"><span>{t('access.results', { count: users.data?.pagination.total.items ?? 0, page, pages: totalPages })}</span><div className="flex gap-2"><Button type="button" size="sm" variant="secondary" disabled={page <= 1 || users.isFetching} onClick={() => setPage(current => current - 1)}>{t('access.previous')}</Button><Button type="button" size="sm" variant="secondary" disabled={page >= totalPages || users.isFetching} onClick={() => setPage(current => current + 1)}>{t('access.next')}</Button></div></div>
          </Section.Body>
        </Section>
        </>}
      </Page.Main>
    </Page>
  </div>
}

function UserTeams({ userId }: { userId: string }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const bootstrap = useBootstrap().data
  const canRead = bootstrap?.permissions?.includes('teams:read') === true
  const canWrite = bootstrap?.permissions?.includes('teams:write') === true
  const [open, setOpen] = useState(false)
  const queryForm = useAppForm({ defaultValues: { query: '' } })
  const queryField = useField({ form: queryForm, name: 'query' })
  const query = queryField.state.value
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [selectedAdds, setSelectedAdds] = useState<Set<string>>(new Set())
  const [selectedRemoves, setSelectedRemoves] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const teams = useQuery({ queryKey: ['dashboard', 'access', 'user-teams', userId, search, page], enabled: open && canRead, queryFn: ({ signal }) => client.listAccessUserTeams(userId, { ...(search ? { query: search } : {}), page, limit: 50 }, signal) })
  const candidates = useQuery({ queryKey: ['dashboard', 'access', 'teams', 'candidate', search], enabled: open && canWrite, queryFn: ({ signal }) => client.listAccessTeams({ ...(search ? { query: search } : {}), page: 1, limit: 100 }, signal) })
  const assigned = new Set((teams.data?.results ?? []).map(team => team.id))
  async function save() {
    if (busy || !canWrite || selectedAdds.size + selectedRemoves.size === 0) return
    setBusy(true); setError(false)
    try {
      await client.changeAccessUserTeams(userId, { addTeamIds: [...selectedAdds], removeTeamIds: [...selectedRemoves] })
      setSelectedAdds(new Set()); setSelectedRemoves(new Set())
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'user-teams', userId] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'teams'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'users'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'bootstrap'] }),
      ])
    } catch { setError(true) } finally { setBusy(false) }
  }
  return <>
    {canRead && <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>{t('settings.teams.userButton')}</Button>}
    <Drawer.Root open={open} onOpenChange={setOpen}>
      <Drawer.Content className="w-full sm:w-[min(90vw,36rem)]">
        <Drawer.Header><Drawer.Title>{t('settings.teams.userTitle')}</Drawer.Title><Drawer.Description>{t('settings.teams.userDescription')}</Drawer.Description></Drawer.Header>
        <Drawer.Body className="grid content-start gap-4">
          <form className="flex gap-2" onSubmit={event => { event.preventDefault(); setPage(1); setSearch(query.trim()) }}><Input aria-label={t('settings.teams.search')} value={query} maxLength={120} onChange={event => queryField.handleChange(event.target.value)} /><Button size="sm" type="submit" variant="secondary">{t('access.searchAction')}</Button></form>
          {teams.isError || candidates.isError ? <Alert variant="destructive">{t('settings.teams.loadFailed')}</Alert> : <>
            <section className="grid gap-2"><h3 className="text-xs font-semibold text-ui-fg-base">{t('settings.teams.assigned')}</h3>
              <ul className="grid gap-1">{(teams.data?.results ?? []).map(team => <li key={team.id} className="flex items-center gap-2 rounded border border-ui-border-base px-2 py-1.5 text-xs"><span className="min-w-0 flex-1 truncate">{team.name}</span><span className="text-ui-fg-subtle">{t('settings.teams.memberCount', { count: team.memberCount })}</span>{canWrite && <label className="flex items-center gap-1"><input type="checkbox" disabled={busy} checked={selectedRemoves.has(team.id)} onChange={event => setSelectedRemoves(current => { const next = new Set(current); if (event.target.checked) next.add(team.id); else next.delete(team.id); return next })} />{t('settings.teams.remove')}</label>}</li>)}</ul>
              {teams.data?.results.length === 0 && <p className="text-xs text-ui-fg-subtle">{t('settings.teams.noAssigned')}</p>}
              {teams.data && teams.data.pagination.total.items > 50 && <div className="flex items-center justify-between text-xs"><span>{t('access.results', { count: teams.data.pagination.total.items, page, pages: Math.ceil(teams.data.pagination.total.items / 50) })}</span><div className="flex gap-1"><Button type="button" size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(current => current - 1)}>{t('access.previous')}</Button><Button type="button" size="sm" variant="secondary" disabled={page >= Math.ceil(teams.data.pagination.total.items / 50)} onClick={() => setPage(current => current + 1)}>{t('access.next')}</Button></div></div>}
            </section>
            {canWrite && <section className="grid gap-2 border-t border-ui-border-base pt-3"><h3 className="text-xs font-semibold text-ui-fg-base">{t('settings.teams.addTeams')}</h3><ul className="grid max-h-52 gap-1 overflow-y-auto">
              {(candidates.data?.results ?? []).filter(team => !assigned.has(team.id)).map(team => <li key={team.id}><label className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-ui-bg-subtle"><input type="checkbox" disabled={busy} checked={selectedAdds.has(team.id)} onChange={event => setSelectedAdds(current => { const next = new Set(current); if (event.target.checked) next.add(team.id); else next.delete(team.id); return next })} /><span className="min-w-0 flex-1 truncate">{team.name}</span><span className="text-ui-fg-subtle">{t('settings.teams.memberCount', { count: team.memberCount })}</span></label></li>)}
            </ul></section>}
          </>}
          {error && <Alert variant="destructive">{t('settings.teams.saveFailed')}</Alert>}
        </Drawer.Body>
        <Drawer.Footer><Drawer.Close render={<Button type="button" variant="secondary">{t('common.actions.close')}</Button>} />{canWrite && <Button type="button" disabled={busy || selectedAdds.size + selectedRemoves.size === 0} loading={busy} onClick={() => void save()}>{t('settings.teams.saveMemberships', { count: selectedAdds.size + selectedRemoves.size })}</Button>}</Drawer.Footer>
      </Drawer.Content>
    </Drawer.Root>
  </>
}

function UserDetails({ user, fields }: { user: { userId: string; email: string; firstName: string; lastName: string; profile: Record<string, unknown>; superAdmin: boolean; version: number }; fields: readonly DashboardField[] }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const profileForm = useAppForm({ defaultValues: { draft: undefined as typeof user | undefined } })
  const profileField = useField({ form: profileForm, name: 'draft' })
  const draft = profileField.state.value
  const [reset, setReset] = useState(0)
  const discard = () => { profileForm.reset(); setError(false); setReset(value => value + 1) }
  const current = draft ?? user
  const { firstName, lastName, profile } = current
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  return <details className="relative">
    <summary className="cursor-pointer rounded-md px-2 py-1 text-xs text-ui-fg-base focus-visible:outline-2 focus-visible:outline-ui-border-interactive">{t('access.details')}</summary>
    <form className="absolute end-0 z-20 mt-2 grid w-72 gap-3 rounded-md border border-ui-border-base bg-ui-bg-base p-3 shadow-md" onSubmit={async event => {
      event.preventDefault()
      if (busy || user.superAdmin) return
      setBusy(true); setError(false)
      try {
        await client.updateAccessUser(user.userId, { expectedVersion: current.version, firstName, lastName, profile })
        await queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'users'] })
        discard()
      } catch { setError(true) } finally { setBusy(false) }
    }}>
      <p className="truncate text-xs text-ui-fg-subtle">{user.email}</p>
      <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('auth.firstName')}<Input value={firstName} maxLength={120} disabled={busy || user.superAdmin} onChange={event => profileField.handleChange({ ...current, firstName: event.target.value })} /></label>
      <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('auth.lastName')}<Input value={lastName} maxLength={120} disabled={busy || user.superAdmin} onChange={event => profileField.handleChange({ ...current, lastName: event.target.value })} /></label>
      {fields.length > 0 && <fieldset className="grid gap-2 border-t border-ui-border-base pt-2"><legend className="text-xs font-medium text-ui-fg-base">{t('access.profileFields')}</legend><ProfileFieldList key={`${current.version}:${reset}`} fields={fields} value={profile} disabled={busy || user.superAdmin} onChange={profile => profileField.handleChange({ ...current, profile })} /></fieldset>}
      {error && <p role="alert" className="text-xs text-ui-fg-error">{t('access.saveFailed')}</p>}
      {draft && <Button size="sm" type="button" disabled={busy} onClick={discard}>{t('common.actions.cancel')}</Button>}
      {!user.superAdmin && <Button size="sm" type="submit" loading={busy} disabled={busy || !firstName.trim() || !lastName.trim()}>{t('common.actions.save')}</Button>}
    </form>
  </details>
}

function ProfileFieldList({ fields, value, disabled, onChange }: { fields: readonly DashboardField[]; value: Record<string, unknown>; disabled: boolean; onChange: (value: Record<string, unknown>) => void }) {
  return <div className="grid gap-2">{fields.map(field => {
    const current = value[field.name]
    const label = field.label ?? field.name
    if (field.type === 'group') {
      const nested = isProfileRecord(current) ? current : {}
      return <fieldset key={field.path} className="grid gap-2 rounded-md border border-ui-border-base p-2">
        <legend className="px-1 text-xs text-ui-fg-subtle">{label}</legend>
        <ProfileFieldList fields={field.fields ?? []} value={nested} disabled={disabled} onChange={next => onChange(withProfileValue(value, field.name, next))} />
      </fieldset>
    }
    if (field.type === 'checkbox') return <label key={field.path} className="flex items-center gap-2 text-xs text-ui-fg-base">
      <input type="checkbox" checked={current === true} disabled={disabled} onChange={event => onChange(withProfileValue(value, field.name, event.target.checked))} />{label}
    </label>
    if (field.type === 'select') return <label key={field.path} className="grid gap-1 text-xs text-ui-fg-subtle">{label}
      <select className="h-9 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-ui-fg-base" value={typeof current === 'string' ? current : ''} disabled={disabled} onChange={event => onChange(withProfileValue(value, field.name, event.target.value || undefined))}>
        <option value=""></option>{field.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
    if (field.type === 'textarea' || ['json', 'array', 'blocks', 'richText'].includes(field.type)) return <JsonProfileField key={field.path} field={field} value={current} disabled={disabled} onChange={next => onChange(withProfileValue(value, field.name, next))} />
    const inputType = field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : field.type === 'datetime' ? 'datetime-local' : 'text'
    return <label key={field.path} className="grid gap-1 text-xs text-ui-fg-subtle">{label}
      <Input type={inputType} value={current === null || current === undefined ? '' : String(current)} min={field.min} max={field.max} maxLength={field.maxLength} disabled={disabled}
        onChange={event => onChange(withProfileValue(value, field.name, field.type === 'number' ? event.target.value === '' ? null : Number(event.target.value) : event.target.value))} />
    </label>
  })}</div>
}

function JsonProfileField({ field, value, disabled, onChange }: { field: DashboardField; value: unknown; disabled: boolean; onChange: (value: unknown) => void }) {
  const { t } = useTranslation('dashboard')
  const form = useAppForm({ defaultValues: {
    source: field.type === 'textarea' ? (typeof value === 'string' ? value : '') : value === undefined ? '' : JSON.stringify(value, null, 2),
  } })
  const source = useField({ form, name: 'source', validators: {
    onChange: ({ value }) => {
      if (field.type === 'textarea') return
      try { JSON.parse(value) } catch { return t('access.invalidJson') }
    },
  } })
  const label = field.label ?? field.name
  return <label className="grid gap-1 text-xs text-ui-fg-subtle">{label}
    <Textarea value={source.state.value} disabled={disabled} aria-invalid={!source.state.meta.isValid || undefined} rows={field.minRows ?? 3}
      onBlur={source.handleBlur} onChange={event => {
        const next = event.target.value
        source.handleChange(next)
        const error = source.state.meta.errors[0]
        event.currentTarget.setCustomValidity(error ?? '')
        onChange(error ? value : field.type === 'textarea' ? next : JSON.parse(next))
      }} />
    {!source.state.meta.isValid && <span className="text-ui-fg-error">{t('access.invalidJson')}</span>}
  </label>
}

function isProfileRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function withProfileValue(profile: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const next = { ...profile }
  if (value === undefined) delete next[key]
  else next[key] = value
  return next
}

function UserSessions({ userId }: { userId: string }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const sessions = useQuery({ queryKey: ['dashboard', 'access', 'user-sessions', userId], queryFn: () => client.listAccessUserSessions(userId), enabled: false, staleTime: 0 })
  const [busy, setBusy] = useState<string>()
  return <details className="relative" onToggle={event => { if (event.currentTarget.open && !sessions.data) void sessions.refetch() }}>
    <summary className="cursor-pointer rounded-md px-2 py-1 text-xs text-ui-fg-base focus-visible:outline-2 focus-visible:outline-ui-border-interactive">{t('access.sessions')}</summary>
    <div className="absolute z-20 mt-2 grid max-h-64 w-72 gap-2 overflow-auto rounded-md border border-ui-border-base bg-ui-bg-base p-3 shadow-md">
      <p className="text-xs text-ui-fg-subtle">{t('access.sessionsDescription')}</p>
      {sessions.isError && <p role="alert" className="text-xs text-ui-fg-error">{t('access.sessionsFailed')}</p>}
      {(sessions.data ?? []).map(session => <div key={session.id} className="flex items-start justify-between gap-2 border-t border-ui-border-base pt-2">
        <div className="min-w-0"><p className="truncate text-xs text-ui-fg-base">{session.userAgent ?? t('account.unknownDevice')}</p><p className="text-[10px] text-ui-fg-subtle">{t('account.expires', { date: new Date(session.expiresAt).toLocaleString() })}</p></div>
        <Button type="button" size="sm" variant="ghost" loading={busy === session.id} disabled={busy !== undefined} onClick={async () => { setBusy(session.id); try { await client.revokeAccessUserSession(userId, session.id); await sessions.refetch(); await queryClient.invalidateQueries({ queryKey: ['dashboard', 'account', 'sessions'] }) } catch { await sessions.refetch() } finally { setBusy(undefined) } }}>{t('access.revokeSession')}</Button>
      </div>)}
      {!sessions.data?.length && !sessions.isLoading && !sessions.isError && <p className="text-xs text-ui-fg-subtle">{t('access.noSessions')}</p>}
    </div>
  </details>
}

function InvitationManagement() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const rolesQuery = useQuery({ queryKey: ['dashboard', 'access', 'roles'], queryFn: () => client.listAccessRoles() })
  const [teamSearch, setTeamSearch] = useState('')
  const teamsQuery = useQuery({ queryKey: ['dashboard', 'access', 'teams', 'invitation-options', teamSearch], queryFn: ({ signal }) => client.listAccessTeams({ ...(teamSearch ? { query: teamSearch } : {}), page: 1, limit: 100 }, signal) })
  const [invitationPage, setInvitationPage] = useState(1)
  const invitationQuery = useQuery({ queryKey: ['dashboard', 'access', 'invitations', invitationPage],
    queryFn: ({ signal }) => client.listAccessInvitations('pending', signal, invitationPage) })
  const formDefaults: { roleIds: string[]; teamIds: string[] } = { roleIds: [], teamIds: [] }
  const form = useAppForm({ defaultValues: { email: '', expiresInDays: 7, ...formDefaults } })
  const roleIdsField = useField({ form, name: 'roleIds' })
  const roleIds = roleIdsField.state.value
  const teamIdsField = useField({ form, name: 'teamIds' })
  const teamIds = teamIdsField.state.value
  const expiresInDaysField = useField({ form, name: 'expiresInDays' })
  const expiresInDays = expiresInDaysField.state.value
  const emailField = useField({ form, name: 'email' })
  const email = emailField.state.value
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true); setError(undefined)
    try {
      await client.createAccessInvitation({ email: email.trim(), roleIds, teamIds, expiresInDays })
      emailField.handleChange(''); roleIdsField.handleChange([]); teamIdsField.handleChange([])
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'invitations'] })
    } catch { setError(t('access.invitationFailed')) }
    finally { setBusy(false) }
  }
  const revoke = async (invitation: NonNullable<typeof invitationQuery.data>['results'][number]) => {
    if (!await prompt(t => ({ title: t('access.revokeInvitationTitle'), description: invitation.email, confirmText: t('access.revokeInvitation'), cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
    setBusy(true); setError(undefined)
    try { await client.revokeAccessInvitation(invitation.id); await queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'invitations'] }) }
    catch { setError(t('access.invitationFailed')) }
    finally { setBusy(false) }
  }
  const roles = rolesQuery.data ?? []
  return <div className="grid gap-4">
    <Section>
      <Section.Header><div><h2 className="text-sm font-semibold text-ui-fg-base">{t('access.invitations')}</h2><p className="mt-1 text-xs text-ui-fg-subtle">{t('access.invitationsDescription')}</p></div></Section.Header>
      <Section.Body className="grid gap-3">
        {error && <Alert variant="destructive">{error}</Alert>}
        {invitationQuery.isError && <Alert variant="destructive">{t('access.loadFailed')}</Alert>}
        <form className="grid gap-3 sm:grid-cols-[minmax(14rem,1fr)_auto]" onSubmit={event => void send(event)}>
          <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('access.invitationEmail')}<Input type="email" required maxLength={254} value={email} disabled={busy} onChange={event => emailField.handleChange(event.target.value)} /></label>
          <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('access.invitationExpiry')}<select className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm text-ui-fg-base" value={expiresInDays} disabled={busy} onChange={event => expiresInDaysField.handleChange(Number(event.target.value))}><option value={1}>1</option><option value={7}>7</option><option value={14}>14</option><option value={30}>30</option></select></label>
          <fieldset className="grid gap-2 sm:col-span-2"><legend className="mb-1 text-xs text-ui-fg-subtle">{t('access.invitationRoles')}</legend><div className="flex flex-wrap gap-x-4 gap-y-2">{roles.map(role => <label key={role.id} className="flex items-center gap-2 text-sm text-ui-fg-base"><input type="checkbox" checked={roleIds.includes(role.id)} disabled={busy} onChange={event => roleIdsField.handleChange(current => event.target.checked ? [...current, role.id] : current.filter(id => id !== role.id))} />{role.name}</label>)}</div></fieldset>
          <fieldset className="grid gap-2 sm:col-span-2"><legend className="mb-1 text-xs text-ui-fg-subtle">{t('settings.teams.title')}</legend><Input aria-label={t('access.invitationTeamSearch')} placeholder={t('access.invitationTeamSearch')} value={teamSearch} maxLength={120} disabled={busy} onChange={event => setTeamSearch(event.target.value)} /><div className="flex flex-wrap gap-x-4 gap-y-2">{(teamsQuery.data?.results ?? []).map(team => <label key={team.id} className="flex items-center gap-2 text-sm text-ui-fg-base"><input type="checkbox" checked={teamIds.includes(team.id)} disabled={busy} onChange={event => teamIdsField.handleChange(current => event.target.checked ? [...current, team.id] : current.filter(id => id !== team.id))} />{team.name}</label>)}</div>{teamsQuery.data?.pagination.total.items === 100 && <p className="text-xs text-ui-fg-subtle">{t('access.invitationTeamSearch')}</p>}</fieldset>
          <div className="sm:col-span-2"><Button type="submit" disabled={busy || !email} loading={busy}>{t('access.sendInvitation')}</Button></div>
        </form>
      </Section.Body>
    </Section>
    <Section>
      <Section.Header><div><h2 className="text-sm font-semibold text-ui-fg-base">{t('access.pendingInvitations')}</h2></div></Section.Header>
      <Section.Body className="grid gap-2">{(invitationQuery.data?.results ?? []).map(invitation => <div key={invitation.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ui-border-base p-3"><div><div className="text-sm font-medium text-ui-fg-base">{invitation.email}</div><div className="text-xs text-ui-fg-subtle">{t('access.expiresOn', { date: new Date(invitation.expiresAt).toLocaleDateString() })} · {[...invitation.roleIds.map(id => roles.find(role => role.id === id)?.name ?? id), ...invitation.teamIds.map(id => teamsQuery.data?.results.find(team => team.id === id)?.name ?? id)].join(', ') || t('settings.teams.noRoles')}</div></div><Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void revoke(invitation)}>{t('access.revokeInvitation')}</Button></div>)}{!invitationQuery.data?.results.length && !invitationQuery.isLoading && <p className="text-sm text-ui-fg-subtle">{t('access.noInvitations')}</p>}
        {invitationQuery.data && (invitationPage > 1 || invitationQuery.data.pagination.nav.has.next) && <div className="flex gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={invitationPage <= 1} onClick={() => setInvitationPage(page => page - 1)}>{t('common.actions.previous')}</Button>
          <Button type="button" variant="secondary" size="sm" disabled={!invitationQuery.data.pagination.nav.has.next} onClick={() => setInvitationPage(page => page + 1)}>{t('common.actions.next')}</Button>
        </div>}
      </Section.Body>
    </Section>
  </div>
}

function RoleManagement() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const roleQuery = useQuery({ queryKey: ['dashboard', 'access', 'roles'], queryFn: () => client.listAccessRoles(), staleTime: 0 })
  const permissionQuery = useQuery({ queryKey: ['dashboard', 'access', 'permissions'], queryFn: () => client.listAccessPermissions(), staleTime: 60_000 })
  const [editing, setEditing] = useState<{ id: string; version: number } | null>()
  const roleFormDefaults: { selected: string[] } = { selected: [] }
  const roleForm = useAppForm({ defaultValues: { name: '', description: '', ...roleFormDefaults } })
  const nameField = useField({ form: roleForm, name: 'name' })
  const name = nameField.state.value
  const descriptionField = useField({ form: roleForm, name: 'description' })
  const description = descriptionField.state.value
  const selectedField = useField({ form: roleForm, name: 'selected' })
  const selected = selectedField.state.value
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const roles = roleQuery.data ?? []
  const permissions = permissionQuery.data ?? []
  const prompt = useDashboardPrompt()
  const groups = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase()
    const grouped: Record<string, typeof permissions[number][]> = {}
    for (const item of permissions) if (!item.protected && (!needle || `${item.id} ${item.resource} ${item.action} ${item.group} ${typeof item.label === 'string' ? item.label : Object.values(item.label).join(' ')}`.toLocaleLowerCase().includes(needle))) (grouped[item.group] ??= []).push(item)
    return grouped
  }, [permissions, search])
  const begin = (role?: typeof roles[number]) => {
    setEditing(role ? { id: role.id, version: role.version } : null)
    nameField.handleChange(role?.name ?? '')
    descriptionField.handleChange(role?.description ?? '')
    selectedField.handleChange(role ? [...role.permissions] : [])
    setError(undefined)
  }
  const toggleGroup = (ids: readonly string[], checked: boolean) => selectedField.handleChange(current => checked ? [...new Set([...current, ...ids])] : current.filter(id => !ids.includes(id)))
  const save = async () => {
    if (!name.trim() || busy) return
    setBusy(true); setError(undefined)
    try {
      if (editing) {
        if (!roles.some(item => item.id === editing.id)) throw new Error('Role no longer exists')
        await client.updateAccessRole(editing.id, { name, description, permissions: selected, expectedVersion: editing.version })
      } else await client.createAccessRole({ name, description, permissions: selected })
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'access'] })
      setEditing(undefined)
    } catch { setError(t('access.saveFailed')) }
    finally { setBusy(false) }
  }
  const remove = async (id: string) => {
    const role = roles.find(item => item.id === id)
    if (!role || !await prompt(t => ({ title: t('access.deleteRoleTitle', { name: role.name }), description: t('access.deleteRoleDescription'), confirmText: t('access.deleteRole'), cancelText: t('common.actions.cancel'), variant: 'danger' }))) return
    setBusy(true); setError(undefined)
    try { await client.deleteAccessRole(id); await queryClient.invalidateQueries({ queryKey: ['dashboard', 'access'] }) }
    catch { setError(t('access.roleDeleteFailed')) }
    finally { setBusy(false) }
  }
  return <div className="grid gap-4 xl:grid-cols-[minmax(16rem,0.8fr)_minmax(0,1.4fr)]">
    <Section>
      <Section.Header><div><h2 className="text-sm font-semibold text-ui-fg-base">{t('access.roles')}</h2><p className="mt-1 text-xs text-ui-fg-subtle">{t('access.rolesDescription')}</p></div><Button type="button" size="sm" onClick={() => begin()}>{t('access.createRole')}</Button></Section.Header>
      <Section.Body className="grid gap-2">
        {error && <Alert variant="destructive">{error}</Alert>}
        {roleQuery.isError && <Alert variant="destructive">{t('access.loadFailed')}</Alert>}
        {roles.map(role => <div key={role.id} className="flex items-center justify-between gap-3 rounded-md border border-ui-border-base p-3">
          <div className="min-w-0"><div className="truncate text-sm font-medium text-ui-fg-base">{role.name}</div><div className="text-xs text-ui-fg-subtle">{t('access.permissionCount', { count: role.permissions.length })}</div></div>
          <div className="flex shrink-0 items-center gap-2"><RoleMembers roleId={role.id} /><RoleTeams roleId={role.id} /><Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => begin(role)}>{t('access.editRole')}</Button><Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void remove(role.id)}>{t('access.deleteRole')}</Button></div>
        </div>)}
        {!roles.length && !roleQuery.isLoading && <p className="text-sm text-ui-fg-subtle">{t('access.noRoles')}</p>}
      </Section.Body>
    </Section>
    {editing !== undefined && <Section>
      <Section.Header><div><h2 className="text-sm font-semibold text-ui-fg-base">{editing ? t('access.editRole') : t('access.createRole')}</h2><p className="mt-1 text-xs text-ui-fg-subtle">{t('access.matrixDescription')}</p></div></Section.Header>
      <Section.Body className="grid gap-4">
        {error && <Alert variant="destructive">{error}</Alert>}
        <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('access.roleName')}<Input value={name} maxLength={120} onChange={event => nameField.handleChange(event.target.value)} /></label>
        <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('access.roleDescription')}<Textarea value={description} maxLength={1000} rows={2} onChange={event => descriptionField.handleChange(event.target.value)} /></label>
        <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('access.permissionSearch')}<Input value={search} onChange={event => setSearch(event.target.value)} /></label>
        {permissionQuery.isError && <Alert variant="destructive">{t('access.loadFailed')}</Alert>}
        <div className="grid max-h-[55vh] gap-3 overflow-y-auto pe-1">
          {Object.entries(groups).sort(([a], [b]) => a.localeCompare(b)).map(([group, entries]) => {
            const ids = entries!.map(entry => entry.id)
            const count = ids.filter(id => selected.includes(id)).length
            return <fieldset key={group} className="rounded-md border border-ui-border-base p-3">
              <legend className="px-1 text-sm font-medium text-ui-fg-base">{group}</legend>
              <label className="mb-2 flex items-center gap-2 border-b border-ui-border-base pb-2 text-xs font-medium text-ui-fg-base"><input type="checkbox" checked={count === ids.length} ref={element => { if (element) element.indeterminate = count > 0 && count < ids.length }} onChange={event => toggleGroup(ids, event.target.checked)} />{t('access.selectGroup')}</label>
              <div className="grid gap-2 sm:grid-cols-2">{entries!.map(permission => <label key={permission.id} className="flex min-w-0 items-start gap-2 text-xs text-ui-fg-base"><input type="checkbox" checked={selected.includes(permission.id)} onChange={event => toggleGroup([permission.id], event.target.checked)} /><span className="min-w-0"><span className="block">{typeof permission.label === 'string' ? permission.label : permission.label.en ?? permission.id}</span><code className="text-[10px] text-ui-fg-subtle">{permission.id}</code></span></label>)}</div>
            </fieldset>
          })}
          {Object.keys(groups).length === 0 && <p className="py-4 text-sm text-ui-fg-subtle">{t('access.noPermissions')}</p>}
        </div>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(undefined)}>{t('common.actions.cancel')}</Button><Button type="button" disabled={busy || !name.trim()} loading={busy} onClick={() => void save()}>{t('common.actions.save')}</Button></div>
      </Section.Body>
    </Section>}
  </div>
}

function RoleTeams({ roleId }: { roleId: string }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const [page, setPage] = useState(1)
  const teams = useQuery({ queryKey: ['dashboard', 'access', 'roles', roleId, 'teams', page], queryFn: ({ signal }) => client.listAccessRoleTeams(roleId, { page, limit: 20 }, signal), enabled: false })
  return <details onToggle={event => { if (event.currentTarget.open && !teams.data) void teams.refetch() }}>
    <summary className="cursor-pointer rounded px-2 py-1 text-xs text-ui-fg-base focus-visible:outline-2 focus-visible:outline-ui-border-interactive">{t('access.roleTeams')}</summary>
    <div className="absolute z-20 mt-2 grid max-h-56 w-64 gap-2 overflow-auto rounded-md border border-ui-border-base bg-ui-bg-base p-3 shadow-md">
      {teams.isError && <p role="alert" className="text-xs text-ui-fg-error">{t('settings.teams.loadFailed')}</p>}
      {(teams.data?.results ?? []).map(team => <a key={team.id} href="/dashboard/settings/access/teams" className="truncate text-xs text-ui-fg-base underline-offset-4 hover:underline">{team.name}</a>)}
      {!teams.data?.results.length && !teams.isLoading && !teams.isError && <p className="text-xs text-ui-fg-subtle">{t('settings.teams.noRoles')}</p>}
      {teams.data && teams.data.pagination.total.items > 20 && <div className="flex items-center justify-between border-t border-ui-border-base pt-2 text-xs"><span>{t('access.results', { count: teams.data.pagination.total.items, page, pages: Math.ceil(teams.data.pagination.total.items / 20) })}</span><div className="flex gap-1"><Button type="button" size="sm" variant="secondary" disabled={page <= 1 || teams.isFetching} onClick={() => setPage(current => current - 1)}>{t('access.previous')}</Button><Button type="button" size="sm" variant="secondary" disabled={page >= Math.ceil(teams.data.pagination.total.items / 20) || teams.isFetching} onClick={() => setPage(current => current + 1)}>{t('access.next')}</Button></div></div>}
    </div>
  </details>
}

function RoleMembers({ roleId }: { roleId: string }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const [page, setPage] = useState(1)
  const members = useQuery({ queryKey: ['dashboard', 'access', 'roles', roleId, 'direct-users', page], queryFn: ({ signal }) => client.listAccessUsers({ roleId, roleAssignment: 'direct', page, limit: 20 }, signal), enabled: false })
  return <details onToggle={event => { if (event.currentTarget.open && !members.data) void members.refetch() }}>
    <summary className="cursor-pointer rounded px-2 py-1 text-xs text-ui-fg-base focus-visible:outline-2 focus-visible:outline-ui-border-interactive">{t('access.roleUsers')}</summary>
    <div className="absolute z-20 mt-2 grid max-h-56 w-64 gap-2 overflow-auto rounded-md border border-ui-border-base bg-ui-bg-base p-3 shadow-md">
      {members.isError && <p role="alert" className="text-xs text-ui-fg-error">{t('access.loadFailed')}</p>}
      {(members.data?.results ?? []).map(user => <a key={user.userId} href="/dashboard/settings/access" className="truncate text-xs text-ui-fg-base underline-offset-4 hover:underline">{user.name || user.email}</a>)}
      {!members.data?.results.length && !members.isLoading && !members.isError && <p className="text-xs text-ui-fg-subtle">{t('access.noDirectUsers')}</p>}
      {members.data && members.data.pagination.total.items > 20 && <div className="flex items-center justify-between border-t border-ui-border-base pt-2 text-xs"><span>{t('access.results', { count: members.data.pagination.total.items, page, pages: Math.ceil(members.data.pagination.total.items / 20) })}</span><div className="flex gap-1"><Button type="button" size="sm" variant="secondary" disabled={page <= 1 || members.isFetching} onClick={() => setPage(current => current - 1)}>{t('access.previous')}</Button><Button type="button" size="sm" variant="secondary" disabled={page >= Math.ceil(members.data.pagination.total.items / 20) || members.isFetching} onClick={() => setPage(current => current + 1)}>{t('access.next')}</Button></div></div>}
    </div>
  </details>
}
