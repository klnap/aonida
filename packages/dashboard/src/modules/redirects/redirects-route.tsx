import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createDataTableColumnHelper, DataTable, useDataTable } from '../../components/data-table.js'
import { Button } from '../../components/ui/button.js'
import { Checkbox } from '../../components/ui/checkbox.js'
import { Drawer } from '../../components/ui/drawer.js'
import { Input } from '../../components/ui/input.js'
import { Textarea } from '../../components/ui/textarea.js'
import { Page } from '../../layouts/page.js'
import { PageHeading } from '../content/editorial-components.js'
import { useDashboardClient } from '../../core/api/dashboard-queries.js'
import type { DashboardRedirectInput, DashboardRedirectRule, DashboardRedirectScope } from '../../core/api/client.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { dashboardErrorMessage } from '../../i18n/errors.js'
import { icons } from '../../components/icons.js'
import type { DashboardExtension } from '../../core/extensions/dashboard-actions.js'

const columns = createDataTableColumnHelper<DashboardRedirectRule>()

export function RedirectsRoute() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const scopesQuery = useQuery({ queryKey: ['dashboard', 'redirect-scopes'], queryFn: ({ signal }) => client.listRedirectScopes(signal) })
  const scopes = scopesQuery.data?.scopes ?? []
  const [scopeFilter, setScopeFilter] = useState('all')
  const [scopeManagerOpen, setScopeManagerOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [statusCode, setStatusCode] = useState<301 | 302 | undefined>()
  const [origin, setOrigin] = useState<'manual' | 'automatic' | undefined>()
  const [enabled, setEnabled] = useState<boolean | undefined>()
  const [sort, setSort] = useState<{ id: 'sourcePath' | 'updatedAt'; desc: boolean }>({ id: 'updatedAt', desc: true })
  const [selected, setSelected] = useState<DashboardRedirectRule>()
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState<Record<string, boolean>>({})
  const [bulkResults, setBulkResults] = useState<readonly { id: string; outcome: 'deleted' | 'unknown' }[]>([])
  useEffect(() => {
    if (scopeFilter !== 'all' && scopes.length && !scopes.some(scope => scope.key === scopeFilter)) setScopeFilter('all')
  }, [scopeFilter, scopes])
  const activeScope = scopeFilter === 'all' ? (scopes.length === 1 ? scopes[0]?.key : undefined) : scopeFilter || scopes[0]?.key || 'default'
  const result = useQuery({
    queryKey: ['dashboard', 'redirects', page, query, scopeFilter, statusCode, origin, enabled, sort],
    queryFn: ({ signal }) => client.listRedirects({ page, limit: 20, query, ...(activeScope ? { scopeKey: activeScope } : {}), sort: `${sort.id === 'sourcePath' ? 'source' : 'updated'}-${sort.desc ? 'desc' : 'asc'}`, ...(statusCode ? { statusCode } : {}), ...(origin ? { origin } : {}), ...(enabled === undefined ? {} : { enabled }) }, signal),
  })
  const remove = useMutation({
    mutationFn: (id: string) => client.deleteRedirect(id),
    onSuccess: async (_result, id) => { setSelection(current => { const next = { ...current }; delete next[id]; return next }); await queryClient.invalidateQueries({ queryKey: ['dashboard', 'redirects'] }) },
  })
  const data = result.data?.items ?? []
  const defs = useMemo(() => [
    columns.select(),
    ...(scopeFilter === 'all' && scopes.length > 1 ? [columns.accessor('scopeName', { header: t('modules.redirects.scope'), cell: ({ row }) => `${row.original.scopeName} (${row.original.scopeKey})` })] : []),
    columns.accessor('sourcePath', { header: t('modules.redirects.source'), enableSorting: true }),
    columns.accessor('destinationPath', { header: t('modules.redirects.destination') }),
    columns.accessor('statusCode', { header: t('modules.redirects.status') }),
    columns.accessor('origin', { header: t('modules.redirects.origin') }),
    columns.accessor('enabled', { header: t('modules.redirects.enabled'), cell: ({ getValue }) => getValue() ? t('modules.redirects.yes') : t('modules.redirects.disabled') }),
    columns.accessor('updatedAt', { header: t('modules.redirects.updated'), enableSorting: true, cell: ({ getValue }) => new Date(getValue()).toLocaleString() }),
    columns.display({ id: 'actions', header: t('modules.redirects.actions'), cell: ({ row }) => <div className="flex gap-2">
      <Button size="sm" variant="secondary" onClick={() => { setSelected(row.original); setOpen(true) }}>{t('modules.redirects.edit')}</Button>
      <Button size="sm" variant="ghost" onClick={() => { void (async () => { const accepted = await prompt(translate => ({ title: translate('modules.redirects.deleteTitle'), description: translate('modules.redirects.deleteSelected', { count: 1 }), confirmText: translate('modules.redirects.delete'), cancelText: translate('modules.redirects.cancel'), variant: 'danger' })); if (accepted) remove.mutate(row.original.id) })() }}>{t('modules.redirects.delete')}</Button>
    </div> }),
  ], [remove, prompt, scopeFilter, scopes.length, t])
  const instance = useDataTable({ data, columns: defs, getRowId: row => row.id, rowCount: result.data?.total ?? 0,
    isLoading: result.isPending, rowSelection: { state: selection, onRowSelectionChange: setSelection },
    search: { state: query, onSearchChange: value => { setPage(1); setQuery(value) } },
    sorting: { state: { id: sort.id, desc: sort.desc }, onSortingChange: value => { if (value.id === 'sourcePath' || value.id === 'updatedAt') { setPage(1); setSort({ id: value.id, desc: value.desc }) } } },
    pagination: { state: { pageIndex: page - 1, pageSize: 20 }, onPaginationChange: state => setPage(state.pageIndex + 1) },
  })
  const selectedIds = Object.keys(selection).filter(id => selection[id])
  async function deleteSelected() {
    const accepted = await prompt(translate => ({ title: translate('modules.redirects.deleteTitle'), description: translate('modules.redirects.deleteSelected', { count: selectedIds.length }), confirmText: translate('modules.redirects.delete'), cancelText: translate('modules.redirects.cancel'), variant: 'danger' }))
    if (!accepted) return
    const outcomes = await Promise.allSettled(selectedIds.map(id => client.deleteRedirect(id)))
    const summary = outcomes.map((outcome, index) => ({ id: selectedIds[index]!, outcome: outcome.status === 'fulfilled' ? 'deleted' as const : 'unknown' as const }))
    setBulkResults(summary)
    setSelection(Object.fromEntries(summary.filter(item => item.outcome === 'unknown').map(item => [item.id, true])))
    await queryClient.invalidateQueries({ queryKey: ['dashboard', 'redirects'] })
  }
  return <Page>
    <PageHeading title={t('modules.redirects.title')} actions={<div className="flex gap-2"><Button variant="secondary" onClick={() => setScopeManagerOpen(true)}>{t('modules.redirects.scopes')}</Button><Button onClick={() => { setSelected(undefined); setOpen(true) }}>{t('modules.redirects.create')}</Button></div>} />
    <div className="mb-3 flex flex-wrap items-center gap-2">
      {scopes.length > 1 && <select aria-label={t('modules.redirects.scope')} className="h-8 rounded-md border border-border bg-background px-2 text-sm" value={scopeFilter} onChange={event => { setPage(1); setScopeFilter(event.target.value) }}><option value="all">{t('modules.redirects.allScopes')}</option>{scopes.map(scope => <option key={scope.id} value={scope.key}>{scope.name}</option>)}</select>}
      <DataTable.Search aria-label={t('modules.redirects.search')} />
      <select aria-label={t('modules.redirects.statusFilter')} className="h-8 rounded-md border border-border bg-background px-2 text-sm" value={statusCode ?? ''} onChange={event => { setPage(1); setStatusCode(event.target.value ? Number(event.target.value) as 301 | 302 : undefined) }}>
        <option value="">{t('modules.redirects.allStatuses')}</option><option value="301">301</option><option value="302">302</option>
      </select>
      <select aria-label={t('modules.redirects.originFilter')} className="h-8 rounded-md border border-border bg-background px-2 text-sm" value={origin ?? ''} onChange={event => { setPage(1); setOrigin(event.target.value ? event.target.value as 'manual' | 'automatic' : undefined) }}>
        <option value="">{t('modules.redirects.allOrigins')}</option><option value="manual">{t('modules.redirects.manual')}</option><option value="automatic">{t('modules.redirects.automatic')}</option>
      </select>
      <select aria-label={t('modules.redirects.enabledFilter')} className="h-8 rounded-md border border-border bg-background px-2 text-sm" value={enabled === undefined ? '' : String(enabled)} onChange={event => { setPage(1); setEnabled(event.target.value ? event.target.value === 'true' : undefined) }}>
        <option value="">{t('modules.redirects.allEnabled')}</option><option value="true">{t('modules.redirects.enabled')}</option><option value="false">{t('modules.redirects.disabled')}</option>
      </select>
      {selectedIds.length > 0 && <Button variant="destructive" size="sm" onClick={() => void deleteSelected()}>{t('modules.redirects.deleteSelectedButton', { count: selectedIds.length })}</Button>}
    </div>
    {scopesQuery.isError && <p role="alert" className="mb-3 text-sm text-destructive">{scopesQuery.error.message}</p>}
    {bulkResults.length > 0 && <p role="status" className="mb-3 text-sm text-muted-foreground">{t('modules.redirects.bulkOutcome', { deleted: bulkResults.filter(item => item.outcome === 'deleted').length, unknown: bulkResults.filter(item => item.outcome === 'unknown').length })}</p>}
    <DataTable.Surface><DataTable instance={instance}><DataTable.Table emptyState={{ empty: { heading: t('modules.redirects.noRules') }, filtered: { heading: t('modules.redirects.noMatches') } }} /><DataTable.Pagination translations={{ of: t('modules.redirects.of'), results: t('modules.redirects.results'), pages: t('modules.redirects.pages'), prev: t('modules.redirects.previous'), next: t('modules.redirects.next') }} /></DataTable></DataTable.Surface>
    {(result.isError || remove.isError) && <p role="alert" className="mt-3 text-sm text-destructive">{(result.error ?? remove.error)?.message}</p>}
    <RedirectEditor key={`${selected?.id ?? (open ? 'new' : 'closed')}:${activeScope ?? ''}`} open={open} selected={selected} scopes={scopes} defaultScopeKey={activeScope ?? 'default'} onOpenChange={value => { setOpen(value); if (!value) setSelected(undefined) }} />
    <ScopeManager open={scopeManagerOpen} scopes={scopes} onOpenChange={setScopeManagerOpen} />
  </Page>
}

function RedirectEditor({ open, selected, scopes, defaultScopeKey, onOpenChange }: { open: boolean; selected?: DashboardRedirectRule | undefined; scopes: readonly DashboardRedirectScope[]; defaultScopeKey: string; onOpenChange(value: boolean): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const [sourcePath, setSource] = useState(selected?.sourcePath ?? '')
  const [destinationPath, setDestination] = useState(selected?.destinationPath ?? '')
  const [statusCode, setStatus] = useState<301 | 302>(selected?.statusCode ?? 301)
  const [enabled, setEnabled] = useState(selected?.enabled ?? true)
  const [notes, setNotes] = useState(selected?.notes ?? '')
  const [scopeKey, setScopeKey] = useState(selected?.scopeKey ?? defaultScopeKey)
  const mutation = useMutation({
    mutationFn: (input: DashboardRedirectInput) => selected
      ? client.updateRedirect(selected.id, { ...input, expectedUpdatedAt: selected.updatedAt }) : client.createRedirect(input),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['dashboard', 'redirects'] }); onOpenChange(false) },
  })
  const preview = sourcePath && destinationPath ? `${sourcePath} → ${destinationPath} (${statusCode})` : t('modules.redirects.previewEmpty')
  return <Drawer open={open} onOpenChange={onOpenChange}>
    <Drawer.Content><Drawer.Header><div><Drawer.Title>{selected ? t('modules.redirects.edit') : t('modules.redirects.create')}</Drawer.Title><Drawer.Description>{selected?.origin === 'automatic' ? t('modules.redirects.ownership') : t('modules.redirects.relativeOnly')}</Drawer.Description></div></Drawer.Header>
      <Drawer.Body className="grid content-start gap-4">
        {selected ? <p className="text-sm"><span className="font-medium">{t('modules.redirects.scope')}: </span>{selected.scopeName} ({selected.scopeKey})</p> : scopes.length > 1 && <label className="grid gap-1">{t('modules.redirects.scope')}<select required className="h-8 rounded-md border border-border bg-background px-2" value={scopeKey} onChange={event => setScopeKey(event.target.value)}>{scopes.map(scope => <option key={scope.id} value={scope.key}>{scope.name}</option>)}</select></label>}
        <label className="grid gap-1">{t('modules.redirects.source')}<Input autoFocus value={sourcePath} onChange={event => setSource(event.target.value)} placeholder={t('modules.redirects.sourcePlaceholder')} /></label>
        <label className="grid gap-1">{t('modules.redirects.destination')}<Input value={destinationPath} onChange={event => setDestination(event.target.value)} placeholder={t('modules.redirects.destinationPlaceholder')} /></label>
        <label className="grid gap-1">{t('modules.redirects.status')}<select className="h-8 rounded-md border border-border bg-background px-2" value={statusCode} onChange={event => setStatus(Number(event.target.value) as 301 | 302)}><option value={301}>301 {t('modules.redirects.permanent')}</option><option value={302}>302 {t('modules.redirects.temporary')}</option></select></label>
        <label className="flex items-center gap-2"><Checkbox checked={enabled} onCheckedChange={value => setEnabled(value === true)} />{t('modules.redirects.enabled')}</label>
        <label className="grid gap-1">{t('modules.redirects.notes')}<Textarea maxLength={2000} value={notes} onChange={event => setNotes(event.target.value)} /></label>
        <section className="rounded-md border border-border p-3"><h3 className="font-medium">{t('modules.redirects.preview')}</h3><p className="mt-1 break-all text-muted-foreground">{preview}</p></section>
        {selected && <p className="text-sm text-muted-foreground">{t('modules.redirects.originLabel', { origin: selected.origin })}</p>}
        {mutation.isError && <p role="alert" className="text-sm text-destructive">{mutation.error.message}</p>}
      </Drawer.Body>
      <Drawer.Footer><Button variant="secondary" onClick={() => onOpenChange(false)}>{t('modules.redirects.cancel')}</Button><Button disabled={!sourcePath.trim() || !destinationPath.trim() || !scopeKey} loading={mutation.isPending} onClick={() => void mutation.mutateAsync({ scopeKey, sourcePath, destinationPath, statusCode, enabled, ...(notes.trim() ? { notes: notes.trim() } : {}) })}>{t('modules.redirects.save')}</Button></Drawer.Footer>
    </Drawer.Content>
  </Drawer>
}

function ScopeManager({ open, scopes, onOpenChange }: { open: boolean; scopes: readonly DashboardRedirectScope[]; onOpenChange(open: boolean): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const cache = useQueryClient()
  const prompt = useDashboardPrompt()
  const [selected, setSelected] = useState<DashboardRedirectScope>()
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState<unknown>()
  const [formOpen, setFormOpen] = useState(false)
  const create = useMutation({ mutationFn: () => client.createRedirectScope({ key, name, ...(description.trim() ? { description: description.trim() } : {}) }), onSuccess: async () => { await cache.invalidateQueries({ queryKey: ['dashboard', 'redirect-scopes'] }); setSelected(undefined); setKey(''); setName(''); setDescription(''); setFormOpen(false) } })
  const update = useMutation({ mutationFn: () => client.updateRedirectScope(selected!.id, { name, ...(description.trim() ? { description: description.trim() } : {}), expectedUpdatedAt: selected!.updatedAt }), onSuccess: async () => { await cache.invalidateQueries({ queryKey: ['dashboard', 'redirect-scopes'] }); await cache.invalidateQueries({ queryKey: ['dashboard', 'redirects'] }); setSelected(undefined); setFormOpen(false); setError('') } })
  const remove = useMutation({ mutationFn: (id: string) => client.deleteRedirectScope(id), onSuccess: async (_result, id) => { await cache.invalidateQueries({ queryKey: ['dashboard', 'redirect-scopes'] }); await cache.invalidateQueries({ queryKey: ['dashboard', 'redirects'] }); if (selected?.id === id) { setSelected(undefined); setFormOpen(false) } setError(undefined) }, onError: cause => setError(cause) })
  function edit(scope?: DashboardRedirectScope) { create.reset(); update.reset(); remove.reset(); setSelected(scope); setKey(scope?.key ?? ''); setName(scope?.name ?? ''); setDescription(scope?.description ?? ''); setError(''); setFormOpen(true) }
  async function deleteScope(scope: DashboardRedirectScope) {
    const accepted = await prompt(translate => ({ title: translate('modules.redirects.deleteScopeTitle'), description: `${scope.name} (${scope.key})`, confirmText: translate('modules.redirects.deleteScope'), cancelText: translate('modules.redirects.cancel'), variant: 'danger' }))
    if (accepted) remove.mutate(scope.id)
  }
  return <Drawer open={open} onOpenChange={onOpenChange}><Drawer.Content><Drawer.Header><div><Drawer.Title>{t('modules.redirects.scopes')}</Drawer.Title><Drawer.Description>{t('modules.redirects.scopeKeyHelp')}</Drawer.Description></div></Drawer.Header>
    <Drawer.Body className="grid content-start gap-4">
      <div className="grid gap-2">{scopes.map(scope => <div key={scope.id} className="flex items-center justify-between gap-2 rounded-md border border-border p-2"><div className="min-w-0"><p className="font-medium">{scope.name}</p><p className="truncate text-xs text-muted-foreground">{scope.key}{scope.description ? ` · ${scope.description}` : ''}</p></div><div className="flex shrink-0 gap-1"><Button size="sm" variant="secondary" onClick={() => edit(scope)}>{t('modules.redirects.editScope')}</Button>{scope.key !== 'default' && <Button size="sm" variant="ghost" onClick={() => void deleteScope(scope)}>{t('modules.redirects.deleteScope')}</Button>}</div></div>)}</div>
      <Button variant="secondary" onClick={() => edit()}>{t('modules.redirects.createScope')}</Button>
      {Boolean(error) && !formOpen && <p role="alert" className="text-sm text-destructive">{dashboardErrorMessage(t, error)}</p>}
      {formOpen && <section className="grid gap-3 rounded-md border border-border p-3"><h3 className="font-medium">{selected ? t('modules.redirects.editScope') : t('modules.redirects.createScope')}</h3>
        <label className="grid gap-1">{t('modules.redirects.scopeKey')}<Input value={key} readOnly={Boolean(selected)} onChange={event => setKey(event.target.value)} placeholder={t('modules.redirects.scopeKeyPlaceholder')} /></label>
        <label className="grid gap-1">{t('modules.redirects.scopeName')}<Input value={name} onChange={event => setName(event.target.value)} /></label>
        <label className="grid gap-1">{t('modules.redirects.scopeDescription')}<Textarea maxLength={500} value={description} onChange={event => setDescription(event.target.value)} /></label>
        {(Boolean(error) || Boolean(create.error) || Boolean(update.error)) && <p role="alert" className="text-sm text-destructive">{dashboardErrorMessage(t, error ?? create.error ?? update.error)}</p>}
        <Button disabled={!name.trim() || (!selected && !/^[a-z][a-z0-9-]{0,62}$/.test(key))} loading={create.isPending || update.isPending} onClick={() => void (selected ? update.mutateAsync() : create.mutateAsync())}>{t('modules.redirects.save')}</Button>
      </section>}
    </Drawer.Body><Drawer.Footer><Button variant="secondary" onClick={() => onOpenChange(false)}>{t('modules.redirects.cancel')}</Button></Drawer.Footer>
  </Drawer.Content></Drawer>
}

export const redirectsDashboardExtension: DashboardExtension = {
  id: 'redirects',
  routes: [{ id: 'rules', label: 'modules.redirects.title', icon: icons.navigation.developer, component: RedirectsRoute }],
}
