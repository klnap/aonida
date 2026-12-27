import { useAppForm, useField } from 'aonida/dashboard/models/form-hooks.js'
import { DataView } from 'aonida/dashboard/layouts/data-view.js'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createDataTableColumnHelper, DataTable, useDataTable } from 'aonida/dashboard/components/data-table.js'
import { Button, Checkbox, Drawer, Input, Textarea } from 'aonida/ui'
import { Page } from 'aonida/dashboard/layouts/page.js'
import { useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import type { DashboardRedirectInput, DashboardRedirectRule, DashboardRedirectScope } from 'aonida/dashboard/api/client.js'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { dashboardErrorMessage } from 'aonida/dashboard/i18n/errors.js'
import { icons } from 'aonida/dashboard/components/icons.js'
import type { DashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'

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
  const [bulkPending, setBulkPending] = useState(false)
  useEffect(() => {
    if (scopeFilter !== 'all' && scopes.length && !scopes.some(scope => scope.key === scopeFilter)) {
      setScopeFilter('all'); setSelection({}); setPage(1)
    }
  }, [scopeFilter, scopes])
  const activeScope = scopeFilter === 'all' ? (scopes.length === 1 ? scopes[0]?.key : undefined) : scopeFilter || scopes[0]?.key || 'default'
  const result = useQuery({
    queryKey: ['dashboard', 'redirects', page, query, scopeFilter, statusCode, origin, enabled, sort],
    queryFn: ({ signal }) => client.listRedirects({ page, limit: 20, query, ...(activeScope ? { scopeKey: activeScope } : {}), sort: `${sort.id === 'sourcePath' ? 'source' : 'updated'}-${sort.desc ? 'desc' : 'asc'}`, ...(statusCode ? { statusCode } : {}), ...(origin ? { origin } : {}), ...(enabled === undefined ? {} : { enabled }) }, signal),
  })
  useEffect(() => {
    const total = result.data?.pagination.total.items
    if (total !== undefined && page > 1 && (page - 1) * 20 >= total) setPage(Math.max(1, Math.ceil(total / 20)))
  }, [page, result.data?.pagination.total.items])
  const remove = useMutation({
    mutationFn: (id: string) => client.deleteRedirect(id),
    onSuccess: async (_result, id) => { setSelection(current => { const next = { ...current }; delete next[id]; return next }); await queryClient.invalidateQueries({ queryKey: ['dashboard', 'redirects'] }) },
  })
  const toggle = useMutation({
    mutationFn: (rule: DashboardRedirectRule) => client.updateRedirect(rule.id, {
      sourcePath: rule.sourcePath, destinationPath: rule.destinationPath,
      statusCode: rule.statusCode, enabled: !rule.enabled, ...(rule.notes ? { notes: rule.notes } : {}), expectedUpdatedAt: rule.updatedAt,
    }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['dashboard', 'redirects'] }) },
  })
  const data = result.data?.results ?? []
  const rowMutationPending = toggle.isPending || remove.isPending || bulkPending
  const defs = useMemo(() => [
    columns.select(),
    ...(scopeFilter === 'all' && scopes.length > 1 ? [columns.accessor('scopeName', { header: t('modules.redirects.scope'), cell: ({ row }) => `${row.original.scopeName} (${row.original.scopeKey})` })] : []),
    columns.accessor('sourcePath', { header: t('modules.redirects.source'), enableSorting: true, cell: ({ getValue }) => <span className="break-all">{getValue()}</span> }),
    columns.accessor('destinationPath', { header: t('modules.redirects.destination'), cell: ({ getValue }) => <span className="break-all">{getValue()}</span> }),
    columns.accessor('statusCode', { header: t('modules.redirects.status'), cell: ({ getValue }) => t(getValue() === 301 ? 'modules.redirects.permanentStatus' : 'modules.redirects.temporaryStatus') }),
    columns.accessor('origin', { header: t('modules.redirects.origin'), cell: ({ getValue }) => t(`modules.redirects.${getValue()}`) }),
    columns.accessor('enabled', { header: t('modules.redirects.enabled'), cell: ({ getValue }) => getValue() ? t('modules.redirects.yes') : t('modules.redirects.disabled') }),
    columns.accessor('updatedAt', { header: t('modules.redirects.updated'), enableSorting: true, cell: ({ getValue }) => new Date(getValue()).toLocaleString() }),
    columns.display({ id: 'actions', header: t('modules.redirects.actions'), cell: ({ row }) => <div className="flex gap-2">
      <Button type="button" size="sm" variant="secondary" onClick={() => { setSelected(row.original); setOpen(true) }}>{t('modules.redirects.edit')}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={rowMutationPending} aria-label={`${row.original.enabled ? t('modules.redirects.disable') : t('modules.redirects.enable')} ${row.original.sourcePath}`} onClick={() => { void (async () => {
        const automatic = row.original.origin === 'automatic'
        const accepted = !automatic || await prompt(translate => ({ title: translate('modules.redirects.ownershipTitle'), description: translate('modules.redirects.ownershipToggle'), confirmText: translate('modules.redirects.continue'), cancelText: translate('modules.redirects.cancel'), variant: 'danger' }))
        if (accepted) toggle.mutate(row.original)
      })() }}>{row.original.enabled ? t('modules.redirects.disable') : t('modules.redirects.enable')}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={rowMutationPending} onClick={() => { void (async () => { const accepted = await prompt(translate => ({ title: translate('modules.redirects.deleteTitle'), description: translate('modules.redirects.deleteSelected', { count: 1 }), confirmText: translate('modules.redirects.delete'), cancelText: translate('modules.redirects.cancel'), variant: 'danger' })); if (accepted) remove.mutate(row.original.id) })() }}>{t('modules.redirects.delete')}</Button>
    </div> }),
  ], [remove, toggle, prompt, scopeFilter, scopes.length, rowMutationPending, t])
  const instance = useDataTable({ data, columns: defs, getRowId: row => row.id, rowCount: result.data?.pagination.total.items ?? 0,
    isLoading: result.isPending, rowSelection: { state: selection, onRowSelectionChange: setSelection },
    search: { state: query, onSearchChange: value => changeFilters(() => setQuery(value)) },
    sorting: { state: { id: sort.id, desc: sort.desc }, onSortingChange: value => { if (value && (value.id === 'sourcePath' || value.id === 'updatedAt')) { setPage(1); setSort({ id: value.id, desc: value.desc }) } } },
    pagination: { state: { pageIndex: page - 1, pageSize: 20 }, onPaginationChange: state => setPage(state.pageIndex + 1) },
  })
  const selectedIds = Object.keys(selection).filter(id => selection[id])
  function changeFilters(change: () => void) { setPage(1); setSelection({}); change() }
  async function deleteSelected() {
    if (rowMutationPending || !selectedIds.length) return
    const accepted = await prompt(translate => ({ title: translate('modules.redirects.deleteTitle'), description: translate('modules.redirects.deleteSelected', { count: selectedIds.length }), confirmText: translate('modules.redirects.delete'), cancelText: translate('modules.redirects.cancel'), variant: 'danger' }))
    if (!accepted) return
    setBulkPending(true)
    const outcomes = await Promise.allSettled(selectedIds.map(id => client.deleteRedirect(id)))
    const summary = outcomes.map((outcome, index) => ({ id: selectedIds[index]!, outcome: outcome.status === 'fulfilled' ? 'deleted' as const : 'unknown' as const }))
    setBulkResults(summary)
    setSelection(Object.fromEntries(summary.filter(item => item.outcome === 'unknown').map(item => [item.id, true])))
    setBulkPending(false)
    await queryClient.invalidateQueries({ queryKey: ['dashboard', 'redirects'] })
  }
  return <DataTable instance={instance}><Page>
    <Page.Header><Page.Title>{t('modules.redirects.title')}</Page.Title><Page.Controls><div className="flex gap-2"><Button type="button" variant="secondary" onClick={() => setScopeManagerOpen(true)}>{t('modules.redirects.scopes')}</Button><Button type="button" onClick={() => { setSelected(undefined); setOpen(true) }}>{t('modules.redirects.create')}</Button></div></Page.Controls></Page.Header>
    <Page.Main className="grow"><DataView>
    <DataView.Toolbar className="justify-start">
      {scopes.length > 1 && <select aria-label={t('modules.redirects.scope')} className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm" value={scopeFilter} onChange={event => changeFilters(() => setScopeFilter(event.target.value))}><option value="all">{t('modules.redirects.allScopes')}</option>{scopes.map(scope => <option key={scope.id} value={scope.key}>{scope.name}</option>)}</select>}
      <DataTable.Search aria-label={t('modules.redirects.search')} />
      <select aria-label={t('modules.redirects.statusFilter')} className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm" value={statusCode ?? ''} onChange={event => changeFilters(() => setStatusCode(event.target.value ? Number(event.target.value) as 301 | 302 : undefined))}>
        <option value="">{t('modules.redirects.allStatuses')}</option><option value="301">{t('modules.redirects.permanentStatus')}</option><option value="302">{t('modules.redirects.temporaryStatus')}</option>
      </select>
      <select aria-label={t('modules.redirects.originFilter')} className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm" value={origin ?? ''} onChange={event => changeFilters(() => setOrigin(event.target.value ? event.target.value as 'manual' | 'automatic' : undefined))}>
        <option value="">{t('modules.redirects.allOrigins')}</option><option value="manual">{t('modules.redirects.manual')}</option><option value="automatic">{t('modules.redirects.automatic')}</option>
      </select>
      <select aria-label={t('modules.redirects.enabledFilter')} className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2 text-sm" value={enabled === undefined ? '' : String(enabled)} onChange={event => changeFilters(() => setEnabled(event.target.value ? event.target.value === 'true' : undefined))}>
        <option value="">{t('modules.redirects.allEnabled')}</option><option value="true">{t('modules.redirects.enabled')}</option><option value="false">{t('modules.redirects.disabled')}</option>
      </select>
      {selectedIds.length > 0 && <Button type="button" variant="destructive" size="sm" loading={bulkPending} disabled={bulkPending} onClick={() => void deleteSelected()}>{t('modules.redirects.deleteSelectedButton', { count: selectedIds.length })}</Button>}
    </DataView.Toolbar>
    {scopesQuery.isError && <p role="alert" className="mb-3 text-sm text-ui-fg-error">{dashboardErrorMessage(t, scopesQuery.error)}</p>}
    {bulkResults.length > 0 && <p role="status" className="mb-3 text-sm text-ui-fg-subtle">{t('modules.redirects.bulkOutcome', { deleted: bulkResults.filter(item => item.outcome === 'deleted').length, unknown: bulkResults.filter(item => item.outcome === 'unknown').length })}</p>}
    <DataView.Content><DataTable.Table emptyState={{ empty: { heading: t('modules.redirects.noRules') }, filtered: { heading: t('modules.redirects.noMatches') } }} /></DataView.Content><DataView.Footer><DataTable.Pagination translations={{ of: t('modules.redirects.of'), results: t('modules.redirects.results'), pages: t('modules.redirects.pages'), prev: t('modules.redirects.previous'), next: t('modules.redirects.next') }} /></DataView.Footer></DataView></Page.Main>
    {(result.isError || remove.isError || toggle.isError) && <p role="alert" className="mt-3 text-sm text-ui-fg-error">{dashboardErrorMessage(t, toggle.error ?? remove.error ?? result.error)}</p>}
    <RedirectEditor key={`${selected?.id ?? (open ? 'new' : 'closed')}:${activeScope ?? ''}`} open={open} selected={selected} scopes={scopes} defaultScopeKey={activeScope ?? 'default'} onOpenChange={value => { setOpen(value); if (!value) setSelected(undefined) }} />
    <ScopeManager open={scopeManagerOpen} scopes={scopes} onOpenChange={setScopeManagerOpen} />
  </Page></DataTable>
}

function RedirectEditor({ open, selected, scopes, defaultScopeKey, onOpenChange }: { open: boolean; selected?: DashboardRedirectRule | undefined; scopes: readonly DashboardRedirectScope[]; defaultScopeKey: string; onOpenChange(value: boolean): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const redirectFormDefaults: { statusCode: 301 | 302 } = { statusCode: selected?.statusCode ?? 301 }
  const redirectForm = useAppForm({ defaultValues: { sourcePath: selected?.sourcePath ?? '', destinationPath: selected?.destinationPath ?? '', enabled: selected?.enabled ?? true, notes: selected?.notes ?? '', scopeKey: selected?.scopeKey ?? defaultScopeKey, ...redirectFormDefaults } })
  const sourcePathField = useField({ form: redirectForm, name: 'sourcePath' })
  const sourcePath = sourcePathField.state.value
  const destinationPathField = useField({ form: redirectForm, name: 'destinationPath' })
  const destinationPath = destinationPathField.state.value
  const statusCodeField = useField({ form: redirectForm, name: 'statusCode' })
  const statusCode = statusCodeField.state.value
  const enabledField = useField({ form: redirectForm, name: 'enabled' })
  const enabled = enabledField.state.value
  const notesField = useField({ form: redirectForm, name: 'notes' })
  const notes = notesField.state.value
  const scopeKeyField = useField({ form: redirectForm, name: 'scopeKey' })
  const scopeKey = scopeKeyField.state.value
  const mutation = useMutation({
    mutationFn: (input: DashboardRedirectInput) => {
      if (!selected) return client.createRedirect(input)
      const rule = { sourcePath: input.sourcePath, destinationPath: input.destinationPath, statusCode: input.statusCode, enabled: input.enabled, ...(input.notes ? { notes: input.notes } : {}) }
      return client.updateRedirect(selected.id, { ...rule, expectedUpdatedAt: selected.updatedAt })
    },
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['dashboard', 'redirects'] }); await close(true) },
  })
  const prompt = useDashboardPrompt()
  const sourceIssue = pathIssue(sourcePath, true)
  const destinationIssue = pathIssue(destinationPath)
  const dirty = selected
    ? sourcePath !== selected.sourcePath || destinationPath !== selected.destinationPath || statusCode !== selected.statusCode || enabled !== selected.enabled || notes !== (selected.notes ?? '')
    : Boolean(sourcePath || destinationPath || notes || scopeKey !== defaultScopeKey || statusCode !== 301 || enabled !== true)
  async function close(saved = false) {
    if (mutation.isPending && !saved) return
    if (!saved && dirty && !await prompt(translate => ({ title: translate('modules.redirects.discardTitle'), description: translate('modules.redirects.discardDescription'), confirmText: translate('modules.redirects.discardChanges'), cancelText: translate('modules.redirects.keepEditing'), variant: 'danger' }))) return
    onOpenChange(false)
  }
  const preview = sourcePath && destinationPath ? `${sourcePath} → ${destinationPath} · ${statusCode} ${statusCode === 301 ? t('modules.redirects.permanent') : t('modules.redirects.temporary')}` : t('modules.redirects.previewEmpty')
  return <Drawer open={open} onOpenChange={value => { if (value) onOpenChange(true); else void close() }}>
    <Drawer.Content><Drawer.Header><div><Drawer.Title>{selected ? t('modules.redirects.edit') : t('modules.redirects.create')}</Drawer.Title><Drawer.Description>{selected?.origin === 'automatic' ? t('modules.redirects.ownership') : t('modules.redirects.relativeOnly')}</Drawer.Description></div></Drawer.Header>
      <Drawer.Body className="grid content-start gap-4">
        {selected ? <p className="text-sm"><span className="font-medium">{t('modules.redirects.scope')}: </span>{selected.scopeName} ({selected.scopeKey})</p> : scopes.length > 1 ? <label className="grid gap-1">{t('modules.redirects.scope')}<select required className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2" value={scopeKey} onChange={event => scopeKeyField.handleChange(event.target.value)}>{scopes.map(scope => <option key={scope.id} value={scope.key}>{scope.name}</option>)}</select><span className="text-xs text-ui-fg-subtle">{t('modules.redirects.scopeSelectionHelp')}</span></label> : scopes[0] && <p className="text-sm"><span className="font-medium">{t('modules.redirects.scope')}: </span>{scopes[0].name} ({scopes[0].key})</p>}
      <label className="grid gap-1">{t('modules.redirects.source')}<Input maxLength={4096} autoFocus aria-invalid={Boolean(sourceIssue)} value={sourcePath} onChange={event => sourcePathField.handleChange(event.target.value)} placeholder={t('modules.redirects.sourcePlaceholder')} /><span className="text-xs text-ui-fg-subtle">{t('modules.redirects.sourceHelp')}</span>{sourceIssue && <span className="text-xs text-ui-fg-error">{t(sourceIssue === 'required' ? 'modules.redirects.pathRequired' : sourceIssue === 'fragment' ? 'modules.redirects.sourceFragment' : 'modules.redirects.pathInvalid')}</span>}</label>
      <label className="grid gap-1">{t('modules.redirects.destination')}<Input maxLength={4096} aria-invalid={Boolean(destinationIssue)} value={destinationPath} onChange={event => destinationPathField.handleChange(event.target.value)} placeholder={t('modules.redirects.destinationPlaceholder')} /><span className="text-xs text-ui-fg-subtle">{t('modules.redirects.destinationHelp')}</span>{destinationIssue && <span className="text-xs text-ui-fg-error">{t(destinationIssue === 'required' ? 'modules.redirects.pathRequired' : 'modules.redirects.pathInvalid')}</span>}</label>
        <label className="grid gap-1">{t('modules.redirects.status')}<select className="h-8 rounded-md border border-ui-border-base bg-ui-bg-base px-2" value={statusCode} onChange={event => statusCodeField.handleChange(Number(event.target.value) as 301 | 302)}><option value={301}>301 {t('modules.redirects.permanent')}</option><option value={302}>302 {t('modules.redirects.temporary')}</option></select><span className="text-xs text-ui-fg-subtle">{t(statusCode === 301 ? 'modules.redirects.permanentHelp' : 'modules.redirects.temporaryHelp')}</span></label>
        <label className="flex items-center gap-2"><Checkbox checked={enabled} onCheckedChange={value => enabledField.handleChange(value === true)} />{t('modules.redirects.enabled')}</label>
        <label className="grid gap-1">{t('modules.redirects.notes')}<Textarea maxLength={2000} value={notes} onChange={event => notesField.handleChange(event.target.value)} /></label>
        <section className="rounded-md border border-ui-border-base p-3"><h3 className="font-medium">{t('modules.redirects.preview')}</h3><p className="mt-1 break-all text-ui-fg-subtle">{preview}</p></section>
        {selected && <p className="text-sm text-ui-fg-subtle">{t('modules.redirects.originLabel', { origin: t(`modules.redirects.${selected.origin}`) })}</p>}
        {mutation.isError && <p role="alert" className="text-sm text-ui-fg-error">{dashboardErrorMessage(t, mutation.error)}</p>}
      </Drawer.Body>
      <Drawer.Footer><Button type="button" variant="secondary" disabled={mutation.isPending} onClick={() => void close()}>{t('modules.redirects.cancel')}</Button><Button type="button" disabled={!sourcePath.trim() || !destinationPath.trim() || !scopeKey || Boolean(sourceIssue || destinationIssue) || mutation.isPending} loading={mutation.isPending} onClick={() => mutation.mutate({ scopeKey, sourcePath, destinationPath, statusCode, enabled, ...(notes.trim() ? { notes: notes.trim() } : {}) })}>{t('modules.redirects.save')}</Button></Drawer.Footer>
    </Drawer.Content>
  </Drawer>
}

function pathIssue(value: string, source = false): string | undefined {
  if (!value.trim()) return 'required'
  if (source && value.includes('#')) return 'fragment'
  if (/[\\\u0000-\u001f\u007f]/.test(value) || /^\s*(?:\/\/|[a-z][a-z\d+.-]*:)/i.test(value)) return 'invalid'
  return undefined
}

function ScopeManager({ open, scopes, onOpenChange }: { open: boolean; scopes: readonly DashboardRedirectScope[]; onOpenChange(open: boolean): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const cache = useQueryClient()
  const prompt = useDashboardPrompt()
  const [selected, setSelected] = useState<DashboardRedirectScope>()
  const scopeForm = useAppForm({ defaultValues: { key: '', name: '', description: '' } })
  const keyField = useField({ form: scopeForm, name: 'key' })
  const key = keyField.state.value
  const nameField = useField({ form: scopeForm, name: 'name' })
  const name = nameField.state.value
  const descriptionField = useField({ form: scopeForm, name: 'description' })
  const description = descriptionField.state.value
  const [error, setError] = useState<unknown>()
  const [formOpen, setFormOpen] = useState(false)
  const create = useMutation({ mutationFn: () => client.createRedirectScope({ key, name, ...(description.trim() ? { description: description.trim() } : {}) }), onSuccess: async () => { await cache.invalidateQueries({ queryKey: ['dashboard', 'redirect-scopes'] }); setSelected(undefined); keyField.handleChange(''); nameField.handleChange(''); descriptionField.handleChange(''); setFormOpen(false) } })
  const update = useMutation({ mutationFn: () => client.updateRedirectScope(selected!.id, { name, ...(description.trim() ? { description: description.trim() } : {}), expectedUpdatedAt: selected!.updatedAt }), onSuccess: async () => { await cache.invalidateQueries({ queryKey: ['dashboard', 'redirect-scopes'] }); await cache.invalidateQueries({ queryKey: ['dashboard', 'redirects'] }); setSelected(undefined); setFormOpen(false); setError('') } })
  const remove = useMutation({ mutationFn: (id: string) => client.deleteRedirectScope(id), onSuccess: async (_result, id) => { await cache.invalidateQueries({ queryKey: ['dashboard', 'redirect-scopes'] }); await cache.invalidateQueries({ queryKey: ['dashboard', 'redirects'] }); if (selected?.id === id) { setSelected(undefined); setFormOpen(false) } setError(undefined) }, onError: cause => setError(cause) })
  const formDirty = selected
    ? name !== selected.name || description !== (selected.description ?? '')
    : Boolean(key || name || description)
  function edit(scope?: DashboardRedirectScope) { create.reset(); update.reset(); remove.reset(); setSelected(scope); keyField.handleChange(scope?.key ?? ''); nameField.handleChange(scope?.name ?? ''); descriptionField.handleChange(scope?.description ?? ''); setError(''); setFormOpen(true) }
  async function dismissForm(): Promise<boolean> {
    if (formDirty && !await prompt(translate => ({ title: translate('modules.redirects.discardTitle'), description: translate('modules.redirects.discardDescription'), confirmText: translate('modules.redirects.discardChanges'), cancelText: translate('modules.redirects.keepEditing'), variant: 'danger' }))) return false
    create.reset(); update.reset(); setError(undefined); setFormOpen(false); return true
  }
  async function requestClose() {
    if (create.isPending || update.isPending) return
    if (formOpen && !await dismissForm()) return
    onOpenChange(false)
  }
  async function deleteScope(scope: DashboardRedirectScope) {
    const accepted = await prompt(translate => ({ title: translate('modules.redirects.deleteScopeTitle'), description: `${scope.name} (${scope.key}) · ${translate('modules.redirects.scopeDeleteHelp')}`, confirmText: translate('modules.redirects.deleteScope'), cancelText: translate('modules.redirects.cancel'), variant: 'danger' }))
    if (accepted) remove.mutate(scope.id)
  }
  return <Drawer open={open} onOpenChange={value => { if (value) onOpenChange(true); else void requestClose() }}><Drawer.Content><Drawer.Header><div><Drawer.Title>{t('modules.redirects.scopes')}</Drawer.Title><Drawer.Description>{t('modules.redirects.scopeKeyHelp')}</Drawer.Description></div></Drawer.Header>
    <Drawer.Body className="grid content-start gap-4">
      <div className="grid gap-2">{scopes.map(scope => <div key={scope.id} className="flex items-center justify-between gap-2 rounded-md border border-ui-border-base p-2"><div className="min-w-0"><p className="font-medium">{scope.name}</p><p className="truncate text-xs text-ui-fg-subtle">{scope.key}{scope.description ? ` · ${scope.description}` : ''}</p></div><div className="flex shrink-0 gap-1"><Button type="button" size="sm" variant="secondary" onClick={() => edit(scope)}>{t('modules.redirects.editScope')}</Button>{scope.key !== 'default' && <Button type="button" size="sm" variant="ghost" disabled={remove.isPending} onClick={() => void deleteScope(scope)}>{t('modules.redirects.deleteScope')}</Button>}</div></div>)}</div>
      <Button type="button" variant="secondary" onClick={() => edit()}>{t('modules.redirects.createScope')}</Button>
      {Boolean(error) && !formOpen && <p role="alert" className="text-sm text-ui-fg-error">{dashboardErrorMessage(t, error)}</p>}
      {formOpen && <section className="grid gap-3 rounded-md border border-ui-border-base p-3"><h3 className="font-medium">{selected ? t('modules.redirects.editScope') : t('modules.redirects.createScope')}</h3>
        <label className="grid gap-1">{t('modules.redirects.scopeKey')}<Input maxLength={63} value={key} readOnly={Boolean(selected)} onChange={event => keyField.handleChange(event.target.value)} placeholder={t('modules.redirects.scopeKeyPlaceholder')} /></label>
        <label className="grid gap-1">{t('modules.redirects.scopeName')}<Input maxLength={120} value={name} onChange={event => nameField.handleChange(event.target.value)} /></label>
        <label className="grid gap-1">{t('modules.redirects.scopeDescription')}<Textarea maxLength={500} value={description} onChange={event => descriptionField.handleChange(event.target.value)} /></label>
        {(Boolean(error) || Boolean(create.error) || Boolean(update.error)) && <p role="alert" className="text-sm text-ui-fg-error">{dashboardErrorMessage(t, error ?? create.error ?? update.error)}</p>}
      </section>}
    </Drawer.Body><Drawer.Footer>{formOpen ? <><Button type="button" variant="secondary" disabled={create.isPending || update.isPending} onClick={() => void dismissForm()}>{t('modules.redirects.cancel')}</Button><Button type="button" disabled={!name.trim() || (!selected && !/^[a-z][a-z0-9-]{0,62}$/.test(key)) || create.isPending || update.isPending} loading={create.isPending || update.isPending} onClick={() => selected ? update.mutate() : create.mutate()}>{t('modules.redirects.save')}</Button></> : <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>{t('modules.redirects.cancel')}</Button>}</Drawer.Footer>
  </Drawer.Content></Drawer>
}

export const redirectsDashboardExtension: DashboardExtension = {
  id: 'redirects',
  module: 'redirects',
  routes: [{ id: 'rules', label: 'modules.redirects.title', icon: icons.navigation.developer, component: RedirectsRoute }],
}
