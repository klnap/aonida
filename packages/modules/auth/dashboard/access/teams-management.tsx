import { dashboardPagePath } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { createDataTableColumnHelper, DataTable, useDataTable } from 'aonida/dashboard/components/data-table.js'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { Drawer, Button, Input, Alert } from 'aonida/ui'
import { Page, Section } from 'aonida/dashboard/layouts/page.js'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'

const pageSize = 20
type Team = Awaited<ReturnType<ReturnType<typeof useDashboardClient>['listAccessTeams']>>['results'][number]
type Member = Awaited<ReturnType<ReturnType<typeof useDashboardClient>['listAccessTeamMembers']>>['results'][number]

export function TeamsManagement() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const canWrite = useBootstrap().data?.permissions?.includes('teams:write') === true
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [editorOpen, setEditorOpen] = useState(false)
  const [team, setTeam] = useState<Team>()
  const teams = useQuery({ queryKey: ['dashboard', 'access', 'teams', search, page], queryFn: ({ signal }) => client.listAccessTeams({ ...(search ? { query: search } : {}), page, limit: pageSize }, signal) })
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'teams'] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'users'] }),
  ])
  const columns = createDataTableColumnHelper<Team>()
  const tableColumns = useMemo(() => [
    columns.accessor('name', { header: t('settings.teams.name'), cell: ({ row }) => <div className="min-w-0"><div className="truncate font-medium text-ui-fg-base">{row.original.name}</div><div className="truncate text-xs text-ui-fg-subtle">{row.original.description || t('settings.teams.noDescription')}</div></div> }),
    columns.accessor('memberCount', { header: t('settings.teams.members'), cell: ({ getValue }) => t('settings.teams.memberCount', { count: getValue() }) }),
    columns.display({ id: 'actions', header: () => <div className="text-end">{t('access.actions')}</div>, cell: ({ row }) => <div className="flex justify-end"><Button type="button" size="sm" variant="secondary" onClick={() => { setTeam(row.original); setEditorOpen(true) }}>{canWrite ? t('settings.teams.manage') : t('settings.teams.details')}</Button></div> }),
  ], [columns, t, canWrite])
  const table = useDataTable({ data: [...(teams.data?.results ?? [])], columns: tableColumns, getRowId: item => item.id, isLoading: teams.isLoading })
  const totalPages = Math.max(1, Math.ceil((teams.data?.pagination.total.items ?? 0) / pageSize))

  return <div className="mx-auto w-full max-w-[1400px]"><Page>
    <Page.Header title={t('settings.teams.title')} subtitle={t('settings.teams.description')} />
    <Page.Body><Section>
      <Section.Header><div className="min-w-0"><h2 className="text-sm font-semibold text-ui-fg-base">{t('settings.teams.listTitle')}</h2><p className="mt-1 text-xs text-ui-fg-subtle">{t('settings.teams.listDescription')}</p></div>
        {canWrite && <Button type="button" size="sm" onClick={() => { setTeam(undefined); setEditorOpen(true) }}>{t('settings.teams.create')}</Button>}
      </Section.Header>
      <Section.Body>
        <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); setPage(1); setSearch(query.trim()) }}>
          <label className="grid min-w-56 flex-1 gap-1 text-xs text-ui-fg-subtle">{t('settings.teams.search')}<Input value={query} maxLength={120} onChange={event => setQuery(event.target.value)} /></label>
          <Button type="submit" variant="secondary">{t('access.searchAction')}</Button>
        </form>
        {teams.isError ? <Alert variant="destructive">{t('settings.teams.loadFailed')}</Alert> : <DataTable.Surface><DataTable instance={table}><DataTable.Table emptyState={{ empty: { heading: t('settings.teams.empty') }, filtered: { heading: t('settings.teams.empty') } }} /></DataTable></DataTable.Surface>}
        <div className="mt-4 flex items-center justify-between gap-3 text-xs text-ui-fg-subtle"><span>{t('access.results', { count: teams.data?.pagination.total.items ?? 0, page, pages: totalPages })}</span><div className="flex gap-2">
          <Button type="button" size="sm" variant="secondary" disabled={page <= 1 || teams.isFetching} onClick={() => setPage(current => current - 1)}>{t('access.previous')}</Button>
          <Button type="button" size="sm" variant="secondary" disabled={page >= totalPages || teams.isFetching} onClick={() => setPage(current => current + 1)}>{t('access.next')}</Button>
        </div></div>
      </Section.Body>
    </Section></Page.Body>
    <TeamDrawer open={editorOpen} team={team} canWrite={canWrite} onOpenChange={setEditorOpen} onSaved={async saved => { setTeam(saved); await refresh() }} onDeleted={async () => { setEditorOpen(false); await refresh() }} />
  </Page></div>
}

function TeamDrawer({ open, team, canWrite, onOpenChange, onSaved, onDeleted }: {
  open: boolean; team: Team | undefined; canWrite: boolean; onOpenChange: (open: boolean) => void
  onSaved: (team: Team) => Promise<void>; onDeleted: () => Promise<void>
}) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const prompt = useDashboardPrompt()
  const queryClient = useQueryClient()
  const [name, setName] = useState(team?.name ?? '')
  const [description, setDescription] = useState(team?.description ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [memberSearch, setMemberSearch] = useState('')
  const [memberQuery, setMemberQuery] = useState('')
  const [memberPage, setMemberPage] = useState(1)
  const [candidateSearch, setCandidateSearch] = useState('')
  const [candidateQuery, setCandidateQuery] = useState('')
  const [selectedAdds, setSelectedAdds] = useState<Set<string>>(new Set())
  const [selectedRemoves, setSelectedRemoves] = useState<Set<string>>(new Set())
  const [selectedRoleAdds, setSelectedRoleAdds] = useState<Set<string>>(new Set())
  const [selectedRoleRemoves, setSelectedRoleRemoves] = useState<Set<string>>(new Set())
  const key = team?.id ?? 'new'
  useEffect(() => {
    setName(team?.name ?? '')
    setDescription(team?.description ?? '')
    setSelectedAdds(new Set())
    setSelectedRemoves(new Set())
    setSelectedRoleAdds(new Set())
    setSelectedRoleRemoves(new Set())
    setMemberSearch('')
    setMemberQuery('')
    setCandidateSearch('')
    setCandidateQuery('')
    setMemberPage(1)
    setError(false)
  }, [team?.id, open])
  const members = useQuery({ queryKey: ['dashboard', 'access', 'teams', key, 'members', memberQuery, memberPage], enabled: open && Boolean(team), queryFn: ({ signal }) => client.listAccessTeamMembers(team!.id, { ...(memberQuery ? { query: memberQuery } : {}), page: memberPage, limit: pageSize }, signal) })
  const candidates = useQuery({ queryKey: ['dashboard', 'access', 'team-candidates', candidateQuery], enabled: open && canWrite && Boolean(team), queryFn: () => client.listAccessTeamCandidates({ ...(candidateQuery ? { query: candidateQuery } : {}), limit: 100 }) })
  const teamRoles = useQuery({ queryKey: ['dashboard', 'access', 'teams', key, 'roles'], enabled: open && Boolean(team), queryFn: () => client.listAccessTeamRoles(team!.id) })
  const assignableRoles = useQuery({ queryKey: ['dashboard', 'access', 'team-role-options'], enabled: open && canWrite && Boolean(team), queryFn: () => client.listAssignableTeamRoles() })
  const assignedIds = useMemo(() => new Set((members.data?.results ?? []).map(member => member.userId)), [members.data])
  const assignedRoleIds = useMemo(() => new Set((teamRoles.data ?? []).map(role => role.id)), [teamRoles.data])

  async function saveTeam(event: FormEvent) {
    event.preventDefault()
    if (!canWrite || busy || !name.trim()) return
    setBusy(true); setError(false)
    try {
      const saved = team
        ? await client.updateAccessTeam(team.id, { name: name.trim(), description: description.trim(), expectedVersion: team.version })
        : await client.createAccessTeam({ name: name.trim(), description: description.trim() })
      await onSaved(saved)
      if (!team) { setName(saved.name); setDescription(saved.description) }
    } catch { setError(true) } finally { setBusy(false) }
  }
  async function changeMembers() {
    if (!team || !canWrite || busy || selectedAdds.size + selectedRemoves.size === 0) return
    setBusy(true); setError(false)
    try {
      await client.changeAccessTeamMembers(team.id, { addUserIds: [...selectedAdds], removeUserIds: [...selectedRemoves] })
      setSelectedAdds(new Set()); setSelectedRemoves(new Set())
      await Promise.all([
        members.refetch(),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'teams'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'users'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'access', 'user-teams'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'bootstrap'] }),
      ])
    } catch { setError(true) } finally { setBusy(false) }
  }
  async function changeRoles() {
    if (!team || !canWrite || busy || selectedRoleAdds.size + selectedRoleRemoves.size === 0) return
    setBusy(true); setError(false)
    try {
      await client.changeAccessTeamRoles(team.id, { addRoleIds: [...selectedRoleAdds], removeRoleIds: [...selectedRoleRemoves] })
      setSelectedRoleAdds(new Set()); setSelectedRoleRemoves(new Set())
      await Promise.all([
        teamRoles.refetch(),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'access'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'bootstrap'] }),
      ])
    } catch { setError(true) } finally { setBusy(false) }
  }
  async function removeTeam() {
    if (!team || !await prompt(tr => ({ title: tr('settings.teams.deleteTitle', { name: team.name }), description: tr('settings.teams.deleteDescription'), confirmText: tr('settings.teams.delete'), cancelText: tr('common.actions.cancel'), variant: 'danger' }))) return
    setBusy(true); setError(false)
    try { await client.deleteAccessTeam(team.id); await onDeleted() } catch { setError(true) } finally { setBusy(false) }
  }
  const memberColumns = createDataTableColumnHelper<Member>()
  const memberTableColumns = useMemo(() => [
    memberColumns.display({ id: 'member', header: t('settings.teams.member'), cell: ({ row }) => <div><div className="font-medium text-ui-fg-base">{row.original.name || row.original.email}</div><div className="text-xs text-ui-fg-subtle">{row.original.email}</div></div> }),
    memberColumns.accessor('status', { header: t('access.status'), cell: ({ getValue }) => t(`access.${getValue()}`) }),
    memberColumns.display({ id: 'remove', header: () => <div className="text-end">{t('access.actions')}</div>, cell: ({ row }) => <div className="flex justify-end"><label className="flex items-center gap-2 text-xs"><input type="checkbox" aria-label={t('settings.teams.removeMember', { name: row.original.name })} disabled={!canWrite || busy} checked={selectedRemoves.has(row.original.userId)} onChange={event => setSelectedRemoves(current => { const next = new Set(current); if (event.target.checked) next.add(row.original.userId); else next.delete(row.original.userId); return next })} />{t('settings.teams.remove')}</label></div> }),
  ], [memberColumns, t, canWrite, busy, selectedRemoves])
  const memberTable = useDataTable({ data: [...(members.data?.results ?? [])], columns: memberTableColumns, getRowId: member => member.userId, isLoading: members.isLoading })
  const memberPages = Math.max(1, Math.ceil((members.data?.pagination.total.items ?? 0) / pageSize))

  return <Drawer.Root open={open} onOpenChange={onOpenChange}>
    <Drawer.Content className="w-full sm:w-[min(90vw,48rem)]">
      <Drawer.Header><Drawer.Title>{team ? t(canWrite ? 'settings.teams.manageTitle' : 'settings.teams.details') : t('settings.teams.createTitle')}</Drawer.Title>
        {team && <Drawer.Description>{t('settings.teams.detailsDescription', { count: members.data?.pagination.total.items ?? team.memberCount })}</Drawer.Description>}
      </Drawer.Header>
      <Drawer.Body className="grid content-start gap-5">
        <form className="grid gap-3" onSubmit={event => void saveTeam(event)}>
          <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('settings.teams.name')}<Input value={name} maxLength={120} disabled={!canWrite || busy} onChange={event => setName(event.target.value)} /></label>
          <label className="grid gap-1 text-xs text-ui-fg-subtle">{t('settings.teams.descriptionField')}<Input value={description} maxLength={1000} disabled={!canWrite || busy} onChange={event => setDescription(event.target.value)} /></label>
          {canWrite && <Button type="submit" size="sm" className="justify-self-start" loading={busy} disabled={busy || !name.trim()}>{team ? t('common.actions.save') : t('settings.teams.create')}</Button>}
        </form>
        {team && <section className="grid gap-3 border-t border-ui-border-base pt-4">
          <div><h3 className="text-sm font-semibold text-ui-fg-base">{t('settings.teams.roles')}</h3><p className="mt-1 text-xs text-ui-fg-subtle">{t('settings.teams.rolesDescription')}</p></div>
          {teamRoles.isError || assignableRoles.isError ? <Alert variant="destructive">{t('settings.teams.loadFailed')}</Alert> : <>
            <div className="grid gap-2">{(teamRoles.data ?? []).map(role => <div key={role.id} className="flex items-center gap-2 rounded-md border border-ui-border-base px-3 py-2">
              <div className="min-w-0 flex-1"><a className="text-sm font-medium text-ui-fg-base underline-offset-4 hover:underline" href={dashboardPagePath('/access-management')}>{role.name}</a><p className="text-xs text-ui-fg-subtle">{t('access.permissionCount', { count: role.permissions.length })}</p></div>
              {canWrite && <label className="flex items-center gap-1 text-xs text-ui-fg-subtle"><input type="checkbox" disabled={busy} checked={selectedRoleRemoves.has(role.id)} onChange={event => setSelectedRoleRemoves(current => { const next = new Set(current); if (event.target.checked) next.add(role.id); else next.delete(role.id); return next })} />{t('settings.teams.remove')}</label>}
            </div>)}{!teamRoles.data?.length && !teamRoles.isLoading && <p className="text-xs text-ui-fg-subtle">{t('settings.teams.noRoles')}</p>}</div>
            {canWrite && <div className="grid gap-2 rounded-md border border-ui-border-base p-3">
              <p className="text-xs text-ui-fg-subtle">{t('settings.teams.availableRoles')}</p>
              <div className="grid max-h-40 gap-1 overflow-y-auto">{(assignableRoles.data ?? []).filter(role => !assignedRoleIds.has(role.id)).map(role => <label key={role.id} className="flex items-center gap-2 rounded px-2 py-1 text-xs text-ui-fg-base hover:bg-ui-bg-subtle">
                <input type="checkbox" disabled={busy} checked={selectedRoleAdds.has(role.id)} onChange={event => setSelectedRoleAdds(current => { const next = new Set(current); if (event.target.checked) next.add(role.id); else next.delete(role.id); return next })} />
                <span className="min-w-0 flex-1 truncate">{role.name}</span><span className="text-ui-fg-subtle">{t('access.permissionCount', { count: role.permissions.length })}</span>
              </label>)}</div>
              <Button type="button" size="sm" variant="secondary" loading={busy} disabled={busy || selectedRoleAdds.size + selectedRoleRemoves.size === 0} onClick={() => void changeRoles()}>{t('settings.teams.applyRoleChanges', { count: selectedRoleAdds.size + selectedRoleRemoves.size })}</Button>
            </div>}
          </>}
        </section>}
        {team && <section className="grid gap-3 border-t border-ui-border-base pt-4">
          <div><h3 className="text-sm font-semibold text-ui-fg-base">{t('settings.teams.members')}</h3><p className="mt-1 text-xs text-ui-fg-subtle">{t('settings.teams.membersDescription')}</p></div>
          <form className="flex gap-2" onSubmit={event => { event.preventDefault(); setMemberPage(1); setMemberQuery(memberSearch.trim()) }}><Input aria-label={t('settings.teams.searchMembers')} value={memberSearch} maxLength={120} onChange={event => setMemberSearch(event.target.value)} /><Button size="sm" type="submit" variant="secondary">{t('access.searchAction')}</Button></form>
          {members.isError ? <Alert variant="destructive">{t('settings.teams.loadFailed')}</Alert> : <DataTable.Surface><DataTable instance={memberTable}><DataTable.Table emptyState={{ empty: { heading: t('settings.teams.noMembers') }, filtered: { heading: t('settings.teams.noMembers') } }} /></DataTable></DataTable.Surface>}
          <div className="flex items-center justify-between gap-3 text-xs text-ui-fg-subtle"><span>{t('access.results', { count: members.data?.pagination.total.items ?? 0, page: memberPage, pages: memberPages })}</span><div className="flex gap-2"><Button type="button" size="sm" variant="secondary" disabled={memberPage <= 1 || members.isFetching} onClick={() => setMemberPage(value => value - 1)}>{t('access.previous')}</Button><Button type="button" size="sm" variant="secondary" disabled={memberPage >= memberPages || members.isFetching} onClick={() => setMemberPage(value => value + 1)}>{t('access.next')}</Button></div></div>
          {canWrite && <div className="grid gap-2 rounded-md border border-ui-border-base p-3">
            <form className="flex gap-2" onSubmit={event => { event.preventDefault(); setCandidateQuery(candidateSearch.trim()) }}><Input aria-label={t('settings.teams.searchUsers')} value={candidateSearch} maxLength={120} onChange={event => setCandidateSearch(event.target.value)} /><Button size="sm" type="submit" variant="secondary">{t('access.searchAction')}</Button></form>
            <div className="grid max-h-48 gap-1 overflow-y-auto">{(candidates.data ?? []).filter(candidate => !assignedIds.has(candidate.userId)).map(candidate => <label key={candidate.userId} className="flex items-center gap-2 rounded px-2 py-1 text-xs text-ui-fg-base hover:bg-ui-bg-subtle">
              <input type="checkbox" disabled={busy} checked={selectedAdds.has(candidate.userId)} onChange={event => setSelectedAdds(current => { const next = new Set(current); if (event.target.checked) next.add(candidate.userId); else next.delete(candidate.userId); return next })} />
              <span className="min-w-0 flex-1 truncate">{candidate.name || candidate.email} · {candidate.email}</span><span className="text-ui-fg-subtle">{t(`access.${candidate.status}`)}</span>
            </label>)}</div>
            <Button type="button" size="sm" variant="secondary" loading={busy} disabled={busy || selectedAdds.size + selectedRemoves.size === 0} onClick={() => void changeMembers()}>{t('settings.teams.applyMembershipChanges', { count: selectedAdds.size + selectedRemoves.size })}</Button>
          </div>}
        </section>}
        {error && <Alert variant="destructive">{t('settings.teams.saveFailed')}</Alert>}
      </Drawer.Body>
      <Drawer.Footer>
        <Drawer.Close render={<Button type="button" variant="secondary" disabled={busy}>{t('common.actions.close')}</Button>} />
        {team && canWrite && <Button type="button" variant="destructive" disabled={busy} onClick={() => void removeTeam()}>{t('settings.teams.delete')}</Button>}
      </Drawer.Footer>
    </Drawer.Content>
  </Drawer.Root>
}
