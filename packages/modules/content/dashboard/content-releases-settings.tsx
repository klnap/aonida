import { useAppForm, useField } from 'aonida/dashboard/models/form-hooks.js'
import { Link } from '@tanstack/react-router'
import { dashboardRoutes } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { dashboardActions } from 'aonida/contracts/dashboard'
import { useId, useEffect, useMemo, useState } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { DashboardContentRelease, DashboardContentReleaseEntry } from 'aonida/contracts/dashboard'
import { createDataTableColumnHelper, DataTable, useDataTable } from 'aonida/dashboard/components/data-table.js'
import { Button, Input, Select, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Alert, AlertDescription, AlertTitle, Drawer, StatusBadge } from 'aonida/ui'
import { RelationshipPicker } from 'aonida/dashboard/models/fields/relationship-picker.js'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { Page, Section } from 'aonida/dashboard/layouts/page.js'
import { zonedLocalTimeToIso } from 'aonida/dashboard/workspace/time/zoned-time.js'
import { DashboardMessageError, message, messageText } from 'aonida/dashboard/i18n/errors.js'
import { RevisionChangeList, revisionChanges } from '@aonida/modules/content/dashboard/revision-review.js'
import type { RevisionChange, RevisionScope } from '@aonida/modules/content/dashboard/revision-review.js'

const releaseKey = ['dashboard', 'content-releases'] as const
const releaseColumn = createDataTableColumnHelper<DashboardContentRelease>()
type Selection = { model: string; ids: readonly string[]; operation: 'publish' | 'unpublish' }
const entryKey = (model: string, id: string) => `${model}\0${id}`
const revisionKey = (model: string, id: string, locale?: string) => `${model}\0${id}\0${locale ?? ''}`

export function ContentReleasesSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const bootstrap = useBootstrap()
  const [page, setPage] = useState(1)
  const releases = useQuery({ queryKey: [...releaseKey, 'page', page],
    queryFn: ({ signal }) => client.listContentReleases({ pagination: { page, limit: 50 } }, signal) })
  const info = releases.data?.pagination

  const models = (bootstrap.data?.models ?? []).filter(model => model.publishing && !model.upload && (dashboardActions(model).publish || dashboardActions(model).unpublish))
  const initialOperation = (id?: string): Selection['operation'] => models.some(model => model.id === id && dashboardActions(model).publish) ? 'publish' : 'unpublish'
  const available = (release: DashboardContentRelease) => release.entries.every(entry => models.some(model =>
    model.id === entry.model && dashboardActions(model)[entry.operation] && (!entry.revisionIds?.length || dashboardActions(model).restore)))
  const [preview, setPreview] = useState(false)
  const [selected, setSelected] = useState<DashboardContentRelease>()
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('releaseId')
    if (!id) return
    const controller = new AbortController()
    void client.getContentRelease(id, controller.signal).then(setSelected, () => undefined)
    return () => controller.abort()
  }, [client])
  const [editingId, setEditingId] = useState<string>()
  const [editingVersion, setEditingVersion] = useState<number>()
  const releaseFormDefaults: { selections: Selection[]; selectedLocales: string[] } = { selections: [{ model: models[0]?.id ?? '', ids: [], operation: initialOperation(models[0]?.id) }], selectedLocales: [bootstrap.data?.defaultLocale ?? bootstrap.data?.locales[0] ?? ''].filter(Boolean) }
  const releaseForm = useAppForm({ defaultValues: { name: '', description: '', shared: false, scheduleAt: '', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', ...releaseFormDefaults } })
  const nameField = useField({ form: releaseForm, name: 'name' })
  const name = nameField.state.value
  const descriptionField = useField({ form: releaseForm, name: 'description' })
  const description = descriptionField.state.value
  const selectionsField = useField({ form: releaseForm, name: 'selections' })
  const selections = selectionsField.state.value
  const selectedLocalesField = useField({ form: releaseForm, name: 'selectedLocales' })
  const selectedLocales = selectedLocalesField.state.value
  const sharedField = useField({ form: releaseForm, name: 'shared' })
  const shared = sharedField.state.value
  const scheduleAtField = useField({ form: releaseForm, name: 'scheduleAt' })
  const scheduleAt = scheduleAtField.state.value
  const timeZoneField = useField({ form: releaseForm, name: 'timeZone' })
  const timeZone = timeZoneField.state.value
  const [reviewedEntries, setReviewedEntries] = useState<Map<string, DashboardContentReleaseEntry>>(new Map())
  const [revisionSelections, setRevisionSelections] = useState<Map<string, string>>(new Map())
  const [baselineLocales, setBaselineLocales] = useState<string[]>([])
  const [baselineShared, setBaselineShared] = useState(false)
  useEffect(() => { if (bootstrap.data?.project.defaultSchedulingTimeZone) timeZoneField.handleChange(bootstrap.data.project.defaultSchedulingTimeZone) }, [bootstrap.data?.project.defaultSchedulingTimeZone])
  const [busy, setBusy] = useState<string>()
  const [issues, setIssues] = useState<readonly string[]>([])
  const [changes, setChanges] = useState<readonly RevisionChange[]>([])
  const [reviewed, setReviewed] = useState(false)
  const [error, setError] = useState<unknown>()
  const revisionScopes = useMemo(() => selections.flatMap(selection => {
    const model = models.find(item => item.id === selection.model)
    if (!model?.lifecycle?.revisions || !dashboardActions(model).restore || selection.operation !== 'publish') return []
    const locales = model.localization === 'none' ? [undefined] : selectedLocales.filter(locale => (model.effectiveLocales ?? bootstrap.data?.locales ?? []).includes(locale))
    return selection.ids.flatMap(documentId => locales.map(locale => ({ model: model.id, documentId, locale })))
  }), [selections, models, selectedLocales, bootstrap.data?.locales])
  const revisionQueries = useQueries({ queries: revisionScopes.map(scope => ({
    queryKey: ['dashboard', 'document-revisions', scope.model, scope.documentId, scope.locale ?? null],
    queryFn: ({ signal }: { signal: AbortSignal }) => client.getRevisions(scope.model, scope.documentId, scope.locale, { page: 1 }, signal),
    enabled: Boolean(scope.model && scope.documentId), staleTime: 15_000,
  })) })
  const releaseTable = useDataTable({
    data: [...(releases.data?.results ?? [])], getRowId: release => release.id,
    columns: [
      releaseColumn.accessor('name', { header: t('settings.contentReleases.name'), cell: ({ row }) => <Button type="button" size="sm" variant="ghost" className="h-auto max-w-full justify-start whitespace-normal text-start" onClick={() => { setSelected(row.original); if (row.original.timeZone) timeZoneField.handleChange(row.original.timeZone); setIssues([]) }}>{row.original.name}</Button> }),
      releaseColumn.accessor('status', { header: t('settings.contentReleases.status'), cell: ({ row }) => <StatusBadge>{t(`settings.contentReleases.statuses.${row.original.status}`)}</StatusBadge> }),
      releaseColumn.accessor(row => row.entries.length, { id: 'items', header: t('settings.contentReleases.items') }),
      releaseColumn.accessor('updatedAt', { header: t('settings.contentReleases.updated'), cell: ({ row }) => new Date(row.original.updatedAt).toLocaleString() }),
    ],
  })

  useEffect(() => {
    if (!selectedLocales.length && bootstrap.data?.locales.length) selectedLocalesField.handleChange([bootstrap.data.defaultLocale ?? bootstrap.data.locales[0]!])
  }, [bootstrap.data, selectedLocales.length])

  async function create() {
    setBusy('create'); setError(undefined); setIssues([])
    try {
      const entries: DashboardContentReleaseEntry[] = []
      for (const selection of selections) for (const documentId of selection.ids) {
        const model = models.find(item => item.id === selection.model)
        if (!model || !dashboardActions(model)[selection.operation]) throw new DashboardMessageError('errors.methodUnavailable')
        const reviewed = reviewedEntries.get(entryKey(model.id, documentId))
        const applicable = new Set(model.effectiveLocales ?? bootstrap.data?.locales ?? [])
        const localesUnchanged = [...selectedLocales].sort().join('\0') === [...baselineLocales].sort().join('\0')
        const locales = model.localization === 'none' ? [] : reviewed && localesUnchanged ? [...reviewed.locales] : selectedLocales.filter(code => applicable.has(code))
        if (model.localization !== 'none' && !locales.length) throw new DashboardMessageError('settings.contentReleases.chooseLocale')
        const document = reviewed ? undefined : await client.getDocument(model.id, documentId, model.localization === 'none' ? undefined : locales[0] ?? undefined)
        const expectedVersion = reviewed?.expectedVersion ?? document?.document?.version
        if (!expectedVersion) throw new DashboardMessageError('settings.contentReleases.missingVersion')
        const revisionIds = model.lifecycle?.revisions && dashboardActions(model).restore && selection.operation === 'publish' ? locales.map(locale => revisionSelections.get(revisionKey(model.id, documentId, locale))).filter((id): id is string => Boolean(id)) : []
        if (revisionIds.length && revisionIds.length !== (locales.length || 1)) throw new DashboardMessageError(message('settings.contentReleases.revisionSelectionIncomplete'))
        entries.push({ model: model.id, documentId, operation: selection.operation, locales, expectedVersion,
          includeShared: model.localization === 'none' || (reviewed && shared === baselineShared ? reviewed.includeShared : shared),
          ...(revisionIds.length ? { revisionIds } : {}) })
      }
      const payload = { name, ...(description ? { description } : {}), entries }
      const created = editingId
        ? await client.updateContentRelease(editingId, { ...payload, expectedVersion: editingVersion ?? 0 })
        : await client.createContentRelease(payload)
      nameField.handleChange(''); descriptionField.handleChange(''); selectionsField.handleChange([{ model: models[0]?.id ?? '', ids: [], operation: initialOperation(models[0]?.id) }]); setSelected(created); setEditingId(undefined); setEditingVersion(undefined); setReviewedEntries(new Map()); setRevisionSelections(new Map()); setBaselineLocales([]); setChanges([]); setReviewed(false)
      await queryClient.invalidateQueries({ queryKey: releaseKey })
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'editorial-calendar'] })
    } catch (cause) { setError(cause) }
    finally { setBusy(undefined) }
  }
  async function mutate(release: DashboardContentRelease, action: 'review' | 'publish' | 'retry' | 'schedule' | 'reschedule' | 'cancel' | 'archive') {
    if (action !== 'cancel' && action !== 'archive' && !available(release)) return
    setBusy(action); setError(undefined); setIssues([])
    try {
      if (action === 'review') {
        const result = await client.reviewContentRelease(release.id, release.version)
        setSelected(result.release)
        const reviewIssues = [...result.review.issues]
        const comparisons: RevisionChange[] = []
        const seen = new Set<string>()
        for (const entry of release.entries) {
          const model = models.find(item => item.id === entry.model)
          if (!model) continue
          const locales: readonly (string | undefined)[] = entry.locales.length ? entry.locales : [undefined]
          let sharedCompared = false
          for (const locale of locales) {
            const [working, published] = await Promise.all([
              client.getDocument(entry.model, entry.documentId, locale),
              client.getDocument(entry.model, entry.documentId, locale, undefined, 'published'),
            ])
            if (working.document?.version !== entry.expectedVersion) {
              reviewIssues.push(`${entry.model}/${entry.documentId} changed after version ${entry.expectedVersion} was reviewed; current content is hidden until the release is updated.`)
              continue
            }
            const localeIndex = locale ? entry.locales.indexOf(locale) : 0
            const revisionId = localeIndex >= 0 ? entry.revisionIds?.[localeIndex] : undefined
            const selectedRevision = revisionId ? await client.getRevision(entry.model, entry.documentId, revisionId) : undefined
            const before = published.document ?? {}
            const after = entry.operation === 'unpublish' ? {} : selectedRevision?.snapshot ?? working.document ?? {}
            const scopes: RevisionScope[] = model.localization === 'none' ? [{ key: '' }] : [
              ...(entry.includeShared && !sharedCompared ? [{ key: '', shared: true }] : []),
              ...(locale ? [{ key: '', locale }] : []),
            ]
            sharedCompared ||= entry.includeShared
            for (const change of revisionChanges(model, before, after, scopes)) {
              if (!seen.has(change.key)) { seen.add(change.key); comparisons.push(change) }
            }
          }
        }
        setIssues([...new Set(reviewIssues)]); setChanges(comparisons); setReviewed(true)
      } else if (action === 'publish') setSelected(await client.publishContentRelease(release.id, release.version))
      else if (action === 'retry') setSelected(await client.retryContentRelease(release.id, release.version))
      else if (action === 'schedule' || action === 'reschedule') {
        if (!scheduleAt) throw new DashboardMessageError('settings.contentReleases.chooseTime')
        setSelected(await client.scheduleContentRelease(release.id, release.version, zonedLocalTimeToIso(scheduleAt, timeZone), timeZone, action === 'reschedule'))
      } else if (action === 'cancel') setSelected(await client.cancelContentRelease(release.id, release.version))
      else setSelected(await client.archiveContentRelease(release.id, release.version))
      await queryClient.invalidateQueries({ queryKey: releaseKey })
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'editorial-calendar'] })
    } catch (cause) { setError(cause) }
    finally { setBusy(undefined) }
  }

  return <Page><Page.Header><div className="min-w-0"><Page.Title>{t('settings.contentReleases.title')}</Page.Title><Page.Description>{t('settings.contentReleases.description')}</Page.Description></div></Page.Header><Page.Main>
    {error !== undefined && <Alert variant="destructive"><AlertTitle>{t('settings.contentReleases.actionFailed')}</AlertTitle><AlertDescription>{messageText(t, error)}</AlertDescription></Alert>}
    <Section><Section.Header><div><h2 className="font-medium text-ui-fg-base">{editingId ? t('settings.contentReleases.edit') : t('settings.contentReleases.create')}</h2><p className="mt-1 text-sm text-ui-fg-subtle">{t('settings.contentReleases.reviewHint')}</p></div></Section.Header><Section.Body>
      <form className="grid max-w-4xl gap-4" onSubmit={event => { event.preventDefault(); void create() }}>
        <label className="grid gap-1 text-sm">{t('settings.contentReleases.name')}<Input required maxLength={160} value={name} onChange={event => nameField.handleChange(event.target.value)} /></label>
        <label className="grid gap-1 text-sm">{t('settings.contentReleases.descriptionField')}<Input maxLength={2000} value={description} onChange={event => descriptionField.handleChange(event.target.value)} /></label>
        {selections.map((selection, index) => {
          const model = models.find(item => item.id === selection.model)
          return <div key={index} className="grid gap-3 rounded-md border border-ui-border-base p-3 sm:grid-cols-[12rem_1fr_12rem]">
            <label className="grid gap-1 text-sm">{t('settings.contentReleases.collection')}<Select value={selection.model} onValueChange={value => selectionsField.handleChange(current => current.map((item, row) => row === index ? { ...item, model: value ?? '', ids: [], operation: initialOperation(value ?? '') } : item))}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content>{models.map(item => <Select.Item key={item.id} value={item.id}>{item.labels?.plural ?? item.label}</Select.Item>)}</Select.Content></Select></label>
            {model && <RelationshipPicker client={client} model={model.id} label={t('settings.contentReleases.documents')} value={selection.ids} multiple stage="draft" onChange={value => selectionsField.handleChange(current => current.map((item, row) => row === index ? { ...item, ids: Array.isArray(value) ? value : value ? [value] : [] } : item))} />}
            {model?.lifecycle?.revisions && dashboardActions(model).restore && selection.operation === 'publish' && selection.ids.map(documentId => (model.localization === 'none' ? [undefined] : selectedLocales.filter(locale => (model.effectiveLocales ?? bootstrap.data?.locales ?? []).includes(locale))).map(locale => {
              const scopeIndex = revisionScopes.findIndex(scope => scope.model === model.id && scope.documentId === documentId && scope.locale === locale)
              const result = scopeIndex < 0 ? undefined : revisionQueries[scopeIndex]?.data
              const key = revisionKey(model.id, documentId, locale)
              const currentRevision = revisionSelections.get(key) ?? reviewedEntries.get(entryKey(model.id, documentId))?.revisionIds?.[locale ? reviewedEntries.get(entryKey(model.id, documentId))?.locales.indexOf(locale) ?? -1 : 0] ?? ''
              return <label key={key} className="grid gap-1 text-sm sm:col-span-3">{t('settings.contentReleases.revisionFor', { documentId, locale: locale ?? t('settings.contentReleases.document') })}<Select value={currentRevision || '__working__'} onValueChange={value => setRevisionSelections(current => { const next = new Map(current); if (!value || value === '__working__') next.delete(key); else next.set(key, value); return next })}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content><Select.Item value="__working__">{t('settings.contentReleases.workingVersion')}</Select.Item>{(result?.results ?? []).filter(revision => revision.operation !== 'delete' && revision.locale === locale).map(revision => <Select.Item key={revision.id} value={revision.id}>{t('settings.contentReleases.revisionOption', { version: revision.version, date: new Date(revision.createdAt).toLocaleString() })}</Select.Item>)}</Select.Content></Select></label>
            }))}
            <label className="grid gap-1 text-sm">{t('settings.contentReleases.operation')}<Select value={selection.operation} onValueChange={value => selectionsField.handleChange(current => current.map((item, row) => row === index ? { ...item, operation: (value ?? 'publish') as 'publish' | 'unpublish' } : item))}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content>{model && dashboardActions(model).publish && <Select.Item value="publish">{t('settings.contentReleases.publish')}</Select.Item>}{model && dashboardActions(model).unpublish && <Select.Item value="unpublish">{t('settings.contentReleases.unpublish')}</Select.Item>}</Select.Content></Select></label>
            <Button className="sm:col-span-3 sm:justify-self-start" type="button" variant="ghost" onClick={() => selectionsField.handleChange(current => current.filter((_, row) => row !== index))} disabled={selections.length === 1}>{t('settings.contentReleases.removeSelection')}</Button>
          </div>
        })}
        <div className="flex flex-wrap gap-3"><Button type="button" variant="secondary" onClick={() => selectionsField.handleChange(current => [...current, { model: models[0]?.id ?? '', ids: [], operation: initialOperation(models[0]?.id) }])}>{t('settings.contentReleases.addCollection')}</Button>
          <fieldset className="grid gap-2 text-sm"><legend>{t('settings.contentReleases.locales')}</legend><div className="flex flex-wrap gap-3">{(bootstrap.data?.locales ?? []).map(code => <label key={code} className="flex items-center gap-2"><input type="checkbox" checked={selectedLocales.includes(code)} onChange={event => selectedLocalesField.handleChange(current => event.target.checked ? [...new Set([...current, code])] : current.filter(item => item !== code))} />{bootstrap.data?.localeMetadata?.[code]?.label ?? code}</label>)}</div></fieldset>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={shared} onChange={event => sharedField.handleChange(event.target.checked)} />{t('settings.contentReleases.includeShared')}</label>
        </div>
        <div className="flex gap-2"><Button type="submit" loading={busy === 'create'} disabled={!models.length || selections.every(item => !item.ids.length)}>{editingId ? t('settings.contentReleases.save') : t('settings.contentReleases.create')}</Button>{editingId && <Button type="button" variant="secondary" onClick={() => { setEditingId(undefined); setEditingVersion(undefined); nameField.handleChange(''); descriptionField.handleChange(''); selectionsField.handleChange([{ model: models[0]?.id ?? '', ids: [], operation: initialOperation(models[0]?.id) }]); setReviewedEntries(new Map()); setBaselineLocales([]); setBaselineShared(false) }}>{t('settings.contentReleases.cancel')}</Button>}</div>
      </form>
    </Section.Body></Section>
    <Section><Section.Header><h2 className="font-medium text-ui-fg-base">{t('settings.contentReleases.workspace')}</h2></Section.Header><Section.Body>
      {releases.isLoading ? <p role="status">{t('common.status.loading')}</p> : releases.isError ? <p role="alert">{releases.error.message}</p> : <DataTable instance={releaseTable} className="min-w-0"><DataTable.Table emptyState={{ empty: { heading: t('settings.contentReleases.empty') }, filtered: { heading: t('settings.contentReleases.empty') } }} /></DataTable>}
      {info && info.mode === 'page' && (info.nav.has.prev || info.nav.has.next) && <div className="flex gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={!info.nav.has.prev} onClick={() => setPage(page - 1)}>{t('common.actions.previous')}</Button>
        <Button type="button" variant="secondary" size="sm" disabled={!info.nav.has.next} onClick={() => setPage(page + 1)}>{t('common.actions.next')}</Button>
      </div>}
    </Section.Body></Section>
    <Drawer.Root open={!!selected} onOpenChange={open => { if (!open) { setSelected(undefined); setPreview(false) } }}><Drawer.Content><Drawer.Header><div><Drawer.Title>{selected?.name ?? t('settings.contentReleases.details')}</Drawer.Title><Drawer.Description>{selected?.id}</Drawer.Description></div></Drawer.Header><Drawer.Body>
      {selected && preview && <ReleasePreview release={selected} exit={() => setPreview(false)} />}
      {selected && !preview && <div className="grid gap-5">
        {available(selected) && ['draft', 'scheduled'].includes(selected.status) &&
          <Button type="button" disabled={!!busy} variant="secondary" onClick={() => setPreview(true)}>{t('settings.contentReleases.preview')}</Button>}
        <dl className="grid grid-cols-2 gap-3 text-sm"><div><dt className="text-ui-fg-subtle">{t('settings.contentReleases.status')}</dt><dd>{t(`settings.contentReleases.statuses.${selected.status}`)}</dd></div><div><dt className="text-ui-fg-subtle">{t('settings.contentReleases.items')}</dt><dd>{selected.entries.length}</dd></div>{selected.scheduledAt && <div><dt className="text-ui-fg-subtle">{t('settings.contentReleases.scheduledAt')}</dt><dd>{new Date(selected.scheduledAt).toLocaleString()} ({selected.timeZone})</dd></div>}</dl>
        {['draft','failed','conflict'].includes(selected.status) && <Button type="button" variant="secondary" onClick={() => {
          const grouped = new Map<string, Selection>()
          for (const entry of selected.entries) { const key = `${entry.model}\0${entry.operation}\0${[...entry.locales].sort().join(',')}\0${entry.includeShared}`; const row = grouped.get(key) ?? { model: entry.model, operation: entry.operation, ids: [] }; grouped.set(key, { ...row, ids: [...row.ids, entry.documentId] }) }
          const locales = [...new Set(selected.entries.flatMap(entry => entry.locales))]
          nameField.handleChange(selected.name); descriptionField.handleChange(selected.description ?? ''); selectionsField.handleChange([...grouped.values()]); selectedLocalesField.handleChange(locales); setBaselineLocales(locales); sharedField.handleChange(selected.entries.every(entry => entry.includeShared)); setBaselineShared(selected.entries.every(entry => entry.includeShared)); setReviewedEntries(new Map(selected.entries.map(entry => [entryKey(entry.model, entry.documentId), entry]))); setRevisionSelections(new Map(selected.entries.flatMap(entry => (entry.revisionIds ?? []).map((id, index) => [revisionKey(entry.model, entry.documentId, entry.locales[index]), id] as const)))); setEditingId(selected.id); setEditingVersion(selected.version); setSelected(undefined)
        }}>{t('settings.contentReleases.edit')}</Button>}
        <Table containerProps={{ role: 'region', tabIndex: 0, 'aria-label': t('settings.contentReleases.items') }}><TableHeader><TableRow><TableHead>{t('settings.contentReleases.collection')}</TableHead><TableHead>{t('settings.contentReleases.document')}</TableHead><TableHead>{t('settings.contentReleases.operation')}</TableHead><TableHead>{t('settings.contentReleases.revision')}</TableHead></TableRow></TableHeader><TableBody>{selected.entries.map(entry => <TableRow key={`${entry.model}/${entry.documentId}/${entry.locales.join(',')}`}><TableCell>{entry.model}</TableCell><TableCell>{entry.documentId}{entry.locales.length ? ` · ${entry.locales.join(', ')}` : ''}</TableCell><TableCell>{t(`settings.contentReleases.${entry.operation}`)}</TableCell><TableCell>{entry.revisionIds?.length ? entry.revisionIds.map((id, index) => `${entry.locales[index] ?? 'document'}: ${id}`).join(', ') : `v${entry.expectedVersion}`}{entry.includeShared ? ` · ${t('settings.contentReleases.shared')}` : ''}</TableCell></TableRow>)}</TableBody></Table>
        {issues.length > 0 && <Alert variant="destructive"><AlertTitle>{t('settings.contentReleases.reviewRequired')}</AlertTitle><AlertDescription><ul className="list-disc ps-5">{issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul></AlertDescription></Alert>}
        {reviewed && <section className="grid gap-2"><h3 className="font-medium">{t('settings.contentReleases.review')}</h3>{changes.length ? <RevisionChangeList changes={changes} metadata={bootstrap.data?.localeMetadata} before={t('editor.fields.publishedValue')} after={t('editor.fields.workingValue')} /> : <p className="text-sm text-ui-fg-subtle">{t('editor.document.comparisonChanges', { count: 0 })}</p>}</section>}
        {selected.failure && <Alert variant="destructive"><AlertTitle>{selected.failure.code}</AlertTitle><AlertDescription>{selected.failure.message}</AlertDescription></Alert>}
        {['draft', 'scheduled'].includes(selected.status) && <div className="flex flex-wrap gap-2">{available(selected) && selected.status === 'draft' && <><Button type="button" variant="secondary" loading={busy === 'review'} onClick={() => void mutate(selected, 'review')}>{t('settings.contentReleases.review')}</Button><Button type="button" loading={busy === 'publish'} onClick={() => void mutate(selected, 'publish')}>{t('settings.contentReleases.publishNow')}</Button></>}
          <label className="grid gap-1 text-sm">{t('settings.contentReleases.scheduledAt')}<Input type="datetime-local" value={scheduleAt} onChange={event => scheduleAtField.handleChange(event.target.value)} /></label>
          <label className="grid gap-1 text-sm">{t('settings.schedules.timeZone')}<Select value={timeZone} onValueChange={value => timeZoneField.handleChange(value ?? 'UTC')}><Select.Trigger aria-label={t('settings.schedules.timeZone')}><Select.Value /></Select.Trigger><Select.Content className="max-h-(--available-height) overflow-y-auto">{releaseTimeZones(timeZone).map(zone => <Select.Item key={zone} value={zone}>{zone}</Select.Item>)}</Select.Content></Select></label>
          {available(selected) && <Button type="button" variant="secondary" loading={busy === 'schedule' || busy === 'reschedule'} onClick={() => void mutate(selected, selected.status === 'scheduled' ? 'reschedule' : 'schedule')}>{selected.status === 'scheduled' ? t('settings.contentReleases.reschedule') : t('settings.contentReleases.schedule')}</Button>}
          {selected.status === 'scheduled' && <Button type="button" variant="destructive" loading={busy === 'cancel'} onClick={() => void mutate(selected, 'cancel')}>{t('settings.contentReleases.cancel')}</Button>}</div>}
        {available(selected) && selected.status === 'failed' && <Button type="button" variant="secondary" loading={busy === 'retry'} onClick={() => void mutate(selected, 'retry')}>{t('settings.contentReleases.retry')}</Button>}
        {['completed', 'failed', 'conflict', 'cancelled'].includes(selected.status) && <Button type="button" variant="secondary" loading={busy === 'archive'} onClick={() => void mutate(selected, 'archive')}>{t('settings.contentReleases.archive')}</Button>}
        {!!selected.history?.length && <section><h3 className="font-medium">{t('settings.contentReleases.execution')}</h3><ol className="mt-2 grid gap-2">{selected.history.map(item => <li key={item.id} className="rounded-md border border-ui-border-base p-3 text-sm"><div className="flex justify-between gap-3"><span>{item.status}</span><time>{new Date(item.startedAt).toLocaleString()}</time></div>{item.error && <p className="mt-1 text-ui-tag-red-text">{item.error.code}: {item.error.message}</p>}</li>)}</ol></section>}
      </div>}
    </Drawer.Body></Drawer.Content></Drawer.Root>
  </Page.Main></Page>
}

function releaseTimeZones(current: string): string[] {
  const supportedValuesOf = (Intl as typeof Intl & { supportedValuesOf?: (key: 'timeZone') => string[] }).supportedValuesOf
  return [...new Set([current, ...(supportedValuesOf?.('timeZone') ?? ['UTC'])])].sort((a, b) => a === current ? -1 : b === current ? 1 : a.localeCompare(b))
}

function ReleasePreview({ release, exit }: { release: DashboardContentRelease; exit(): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const bootstrap = useBootstrap().data
  const instance = useId()
  const members = release.entries.flatMap(entry => (entry.locales.length ? entry.locales : [undefined]).map(locale => ({ entry, locale })))
  const [index, setIndex] = useState(0)
  const { entry, locale } = members[index]!
  const model = bootstrap?.models.find(candidate => candidate.id === entry.model)
  const preview = useQuery({
    queryKey: [...releaseKey, 'preview', instance, release.id, release.version, entry.model, entry.documentId, locale],
    gcTime: 0, retry: false,
    queryFn: ({ signal }) => client.releasePreview(entry.model, entry.documentId, release.id, release.version, locale, signal),
  })
  const data = preview.isSuccess && !preview.isFetching ? preview.data : undefined
  const scopes: RevisionScope[] = locale ? [{ key: '', shared: true }, { key: '', locale }] : [{ key: '' }]
  const changes = model && data ? revisionChanges(model, data.before ?? {}, data.after ?? {}, scopes) : []
  return <section className="grid gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <StatusBadge color="orange">{t('settings.contentReleases.readOnly')}</StatusBadge>
      <Button type="button" size="sm" variant="secondary" onClick={exit}>{t('settings.contentReleases.exit')}</Button>
    </div>
    {release.scheduledAt && <time dateTime={release.scheduledAt}>{new Date(release.scheduledAt).toLocaleString()}</time>}
    <Select value={String(index)} onValueChange={value => setIndex(Number(value))}>
      <Select.Trigger aria-label={t('settings.contentReleases.document')}><Select.Value>{[entry.model, entry.documentId, locale].filter(Boolean).join(' · ')}</Select.Value></Select.Trigger>
      <Select.Content>{members.map(({ entry: member, locale: code }, position) =>
        <Select.Item key={position} value={String(position)}>{[member.model, member.documentId, code].filter(Boolean).join(' · ')}</Select.Item>)}</Select.Content>
    </Select>
    {preview.isError ? <p role="alert">{t('settings.contentReleases.unavailable')}</p> : !data || !model
      ? <p role="status">{t('integrity.evaluating')}</p> : <>
        <strong>{t(!data.after ? 'settings.contentReleases.removed' : !data.before ? 'settings.contentReleases.added' :
          changes.length ? 'settings.contentReleases.changed' : 'settings.contentReleases.unchanged')}</strong>
        <RevisionChangeList changes={revisionChanges(model, data.before ?? {}, data.after ?? {}, scopes, false, true)}
          metadata={bootstrap?.localeMetadata} before={t('editor.fields.publishedValue')} after={t('settings.contentReleases.projected')} />
        {model.singleton
          ? <Link to={dashboardRoutes.model} params={{ model: model.id }} search={{ locale, stage: 'draft' }} onClick={exit}>{t('common.actions.openDocument')}</Link>
          : <Link to={dashboardRoutes.document} params={{ model: model.id, id: entry.documentId }} search={{ locale, stage: 'draft' }} onClick={exit}>{t('common.actions.openDocument')}</Link>}
      </>}
  </section>
}
