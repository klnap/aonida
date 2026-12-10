import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { DashboardContentRelease, DashboardContentReleaseEntry } from '@aonida/runtime/dashboard-contract'
import { createDataTableColumnHelper, DataTable, useDataTable } from '../../components/data-table.js'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Select } from '../../components/ui/select.js'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table.js'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.js'
import { Drawer } from '../../components/ui/drawer.js'
import { StatusBadge } from '../../components/status-badge.js'
import { RelationshipPicker } from '../content/relationship-picker.js'
import { useBootstrap, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { Page, Section } from '../../layouts/page.js'
import { zonedLocalTimeToIso } from '../../core/time/zoned-time.js'
import { DashboardMessageError, messageText } from '../../i18n/errors.js'
import { RevisionChangeList, revisionChanges } from '../content/revision-review.js'
import type { RevisionChange, RevisionScope } from '../content/revision-review.js'

const releaseKey = ['dashboard', 'content-releases'] as const
const releaseColumn = createDataTableColumnHelper<DashboardContentRelease>()
type Selection = { model: string; ids: readonly string[]; operation: 'publish' | 'unpublish' }
const entryKey = (model: string, id: string) => `${model}\0${id}`

export function ContentReleasesSettings() {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const bootstrap = useBootstrap()
  const releases = useQuery({ queryKey: releaseKey, queryFn: ({ signal }) => client.listContentReleases({ limit: 50 }, signal), refetchInterval: 5000 })
  const models = (bootstrap.data?.models ?? []).filter(model => model.publishing && !model.upload)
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
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selections, setSelections] = useState<Selection[]>([{ model: models[0]?.id ?? '', ids: [], operation: 'publish' }])
  const [selectedLocales, setSelectedLocales] = useState<string[]>([bootstrap.data?.defaultLocale ?? bootstrap.data?.locales[0] ?? ''].filter(Boolean))
  const [shared, setShared] = useState(false)
  const [reviewedEntries, setReviewedEntries] = useState<Map<string, DashboardContentReleaseEntry>>(new Map())
  const [baselineLocales, setBaselineLocales] = useState<string[]>([])
  const [baselineShared, setBaselineShared] = useState(false)
  const [scheduleAt, setScheduleAt] = useState('')
  const [timeZone, setTimeZone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
  useEffect(() => { if (bootstrap.data?.project.defaultSchedulingTimeZone) setTimeZone(bootstrap.data.project.defaultSchedulingTimeZone) }, [bootstrap.data?.project.defaultSchedulingTimeZone])
  const [busy, setBusy] = useState<string>()
  const [issues, setIssues] = useState<readonly string[]>([])
  const [changes, setChanges] = useState<readonly RevisionChange[]>([])
  const [reviewed, setReviewed] = useState(false)
  const [error, setError] = useState<unknown>()
  const releaseTable = useDataTable({
    data: [...(releases.data ?? [])], getRowId: release => release.id,
    columns: [
      releaseColumn.accessor('name', { header: t('settings.contentReleases.name'), cell: ({ row }) => <Button type="button" size="sm" variant="ghost" className="h-auto max-w-full justify-start whitespace-normal text-start" onClick={() => { setSelected(row.original); if (row.original.timeZone) setTimeZone(row.original.timeZone); setIssues([]) }}>{row.original.name}</Button> }),
      releaseColumn.accessor('status', { header: t('settings.contentReleases.status'), cell: ({ row }) => <StatusBadge>{t(`settings.contentReleases.statuses.${row.original.status}`)}</StatusBadge> }),
      releaseColumn.accessor(row => row.entries.length, { id: 'items', header: t('settings.contentReleases.items') }),
      releaseColumn.accessor('updatedAt', { header: t('settings.contentReleases.updated'), cell: ({ row }) => new Date(row.original.updatedAt).toLocaleString() }),
    ],
  })

  useEffect(() => {
    if (!selectedLocales.length && bootstrap.data?.locales.length) setSelectedLocales([bootstrap.data.defaultLocale ?? bootstrap.data.locales[0]!])
  }, [bootstrap.data, selectedLocales.length])

  async function create() {
    setBusy('create'); setError(undefined); setIssues([])
    try {
      const entries: DashboardContentReleaseEntry[] = []
      for (const selection of selections) for (const documentId of selection.ids) {
        const model = models.find(item => item.id === selection.model)
        if (!model) continue
        const reviewed = reviewedEntries.get(entryKey(model.id, documentId))
        const applicable = new Set(model.effectiveLocales ?? bootstrap.data?.locales ?? [])
        const localesUnchanged = [...selectedLocales].sort().join('\0') === [...baselineLocales].sort().join('\0')
        const locales = model.localization === 'none' ? [] : reviewed && localesUnchanged ? [...reviewed.locales] : selectedLocales.filter(code => applicable.has(code))
        if (model.localization !== 'none' && !locales.length) throw new DashboardMessageError('settings.contentReleases.chooseLocale')
        const document = reviewed ? undefined : await client.getDocument(model.id, documentId, model.localization === 'none' ? undefined : locales[0] ?? undefined)
        const expectedVersion = reviewed?.expectedVersion ?? document?.document?.version
        if (!expectedVersion) throw new DashboardMessageError('settings.contentReleases.missingVersion')
        entries.push({ model: model.id, documentId, operation: selection.operation, locales, expectedVersion, includeShared: model.localization === 'none' || (reviewed && shared === baselineShared ? reviewed.includeShared : shared) })
      }
      const payload = { name, ...(description ? { description } : {}), entries }
      const created = editingId
        ? await client.updateContentRelease(editingId, { ...payload, expectedVersion: editingVersion ?? 0 })
        : await client.createContentRelease(payload)
      setName(''); setDescription(''); setSelections([{ model: models[0]?.id ?? '', ids: [], operation: 'publish' }]); setSelected(created); setEditingId(undefined); setEditingVersion(undefined); setReviewedEntries(new Map()); setBaselineLocales([]); setChanges([]); setReviewed(false)
      await queryClient.invalidateQueries({ queryKey: releaseKey })
      await queryClient.invalidateQueries({ queryKey: ['dashboard', 'editorial-calendar'] })
    } catch (cause) { setError(cause) }
    finally { setBusy(undefined) }
  }
  async function mutate(release: DashboardContentRelease, action: 'review' | 'publish' | 'retry' | 'schedule' | 'reschedule' | 'cancel' | 'archive') {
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
            const before = published.document ?? {}
            const after = entry.operation === 'unpublish' ? {} : working.document ?? {}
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

  return <Page><Page.Header title={t('settings.contentReleases.title')} subtitle={t('settings.contentReleases.description')} /><Page.Body>
    {error !== undefined && <Alert variant="destructive"><AlertTitle>{t('settings.contentReleases.actionFailed')}</AlertTitle><AlertDescription>{messageText(t, error)}</AlertDescription></Alert>}
    <Section><Section.Header><div><h2 className="font-medium text-foreground">{editingId ? t('settings.contentReleases.edit') : t('settings.contentReleases.create')}</h2><p className="mt-1 text-sm text-muted-foreground">{t('settings.contentReleases.reviewHint')}</p></div></Section.Header><Section.Body>
      <form className="grid max-w-4xl gap-4" onSubmit={event => { event.preventDefault(); void create() }}>
        <label className="grid gap-1 text-sm">{t('settings.contentReleases.name')}<Input required maxLength={160} value={name} onChange={event => setName(event.target.value)} /></label>
        <label className="grid gap-1 text-sm">{t('settings.contentReleases.descriptionField')}<Input maxLength={2000} value={description} onChange={event => setDescription(event.target.value)} /></label>
        {selections.map((selection, index) => {
          const model = models.find(item => item.id === selection.model)
          return <div key={index} className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-[12rem_1fr_12rem]">
            <label className="grid gap-1 text-sm">{t('settings.contentReleases.collection')}<Select value={selection.model} onValueChange={value => setSelections(current => current.map((item, row) => row === index ? { ...item, model: value ?? '', ids: [] } : item))}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content>{models.map(item => <Select.Item key={item.id} value={item.id}>{item.labels?.plural ?? item.label}</Select.Item>)}</Select.Content></Select></label>
            {model && <RelationshipPicker client={client} model={model.id} label={t('settings.contentReleases.documents')} value={selection.ids} multiple stage="draft" onChange={value => setSelections(current => current.map((item, row) => row === index ? { ...item, ids: Array.isArray(value) ? value : value ? [value] : [] } : item))} />}
            <label className="grid gap-1 text-sm">{t('settings.contentReleases.operation')}<Select value={selection.operation} onValueChange={value => setSelections(current => current.map((item, row) => row === index ? { ...item, operation: (value ?? 'publish') as 'publish' | 'unpublish' } : item))}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content><Select.Item value="publish">{t('settings.contentReleases.publish')}</Select.Item><Select.Item value="unpublish">{t('settings.contentReleases.unpublish')}</Select.Item></Select.Content></Select></label>
            <Button className="sm:col-span-3 sm:justify-self-start" type="button" variant="ghost" onClick={() => setSelections(current => current.filter((_, row) => row !== index))} disabled={selections.length === 1}>{t('settings.contentReleases.removeSelection')}</Button>
          </div>
        })}
        <div className="flex flex-wrap gap-3"><Button type="button" variant="outline" onClick={() => setSelections(current => [...current, { model: models[0]?.id ?? '', ids: [], operation: 'publish' }])}>{t('settings.contentReleases.addCollection')}</Button>
          <fieldset className="grid gap-2 text-sm"><legend>{t('settings.contentReleases.locales')}</legend><div className="flex flex-wrap gap-3">{(bootstrap.data?.locales ?? []).map(code => <label key={code} className="flex items-center gap-2"><input type="checkbox" checked={selectedLocales.includes(code)} onChange={event => setSelectedLocales(current => event.target.checked ? [...new Set([...current, code])] : current.filter(item => item !== code))} />{bootstrap.data?.localeMetadata?.[code]?.label ?? code}</label>)}</div></fieldset>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={shared} onChange={event => setShared(event.target.checked)} />{t('settings.contentReleases.includeShared')}</label>
        </div>
        <div className="flex gap-2"><Button type="submit" loading={busy === 'create'} disabled={!models.length || selections.every(item => !item.ids.length)}>{editingId ? t('settings.contentReleases.save') : t('settings.contentReleases.create')}</Button>{editingId && <Button type="button" variant="outline" onClick={() => { setEditingId(undefined); setEditingVersion(undefined); setName(''); setDescription(''); setSelections([{ model: models[0]?.id ?? '', ids: [], operation: 'publish' }]); setReviewedEntries(new Map()); setBaselineLocales([]); setBaselineShared(false) }}>{t('settings.contentReleases.cancel')}</Button>}</div>
      </form>
    </Section.Body></Section>
    <Section><Section.Header><h2 className="font-medium text-foreground">{t('settings.contentReleases.workspace')}</h2></Section.Header><Section.Body>
      {releases.isLoading ? <p role="status">{t('common.status.loading')}</p> : releases.isError ? <p role="alert">{releases.error.message}</p> : <DataTable instance={releaseTable} className="min-w-0"><DataTable.Table emptyState={{ empty: { heading: t('settings.contentReleases.empty') }, filtered: { heading: t('settings.contentReleases.empty') } }} /></DataTable>}
    </Section.Body></Section>
    <Drawer.Root open={!!selected} onOpenChange={open => { if (!open) setSelected(undefined) }}><Drawer.Content><Drawer.Header><div><Drawer.Title>{selected?.name ?? t('settings.contentReleases.details')}</Drawer.Title><Drawer.Description>{selected?.id}</Drawer.Description></div></Drawer.Header><Drawer.Body>
      {selected && <div className="grid gap-5"><dl className="grid grid-cols-2 gap-3 text-sm"><div><dt className="text-muted-foreground">{t('settings.contentReleases.status')}</dt><dd>{t(`settings.contentReleases.statuses.${selected.status}`)}</dd></div><div><dt className="text-muted-foreground">{t('settings.contentReleases.items')}</dt><dd>{selected.entries.length}</dd></div>{selected.scheduledAt && <div><dt className="text-muted-foreground">{t('settings.contentReleases.scheduledAt')}</dt><dd>{new Date(selected.scheduledAt).toLocaleString()} ({selected.timeZone})</dd></div>}</dl>
        {['draft','failed','conflict'].includes(selected.status) && <Button variant="outline" onClick={() => {
          const grouped = new Map<string, Selection>()
          for (const entry of selected.entries) { const key = `${entry.model}\0${entry.operation}\0${[...entry.locales].sort().join(',')}\0${entry.includeShared}`; const row = grouped.get(key) ?? { model: entry.model, operation: entry.operation, ids: [] }; grouped.set(key, { ...row, ids: [...row.ids, entry.documentId] }) }
          const locales = [...new Set(selected.entries.flatMap(entry => entry.locales))]
          setName(selected.name); setDescription(selected.description ?? ''); setSelections([...grouped.values()]); setSelectedLocales(locales); setBaselineLocales(locales); setShared(selected.entries.every(entry => entry.includeShared)); setBaselineShared(selected.entries.every(entry => entry.includeShared)); setReviewedEntries(new Map(selected.entries.map(entry => [entryKey(entry.model, entry.documentId), entry]))); setEditingId(selected.id); setEditingVersion(selected.version); setSelected(undefined)
        }}>{t('settings.contentReleases.edit')}</Button>}
        <Table containerProps={{ role: 'region', tabIndex: 0, 'aria-label': t('settings.contentReleases.items') }}><TableHeader><TableRow><TableHead>{t('settings.contentReleases.collection')}</TableHead><TableHead>{t('settings.contentReleases.document')}</TableHead><TableHead>{t('settings.contentReleases.operation')}</TableHead><TableHead>{t('settings.contentReleases.revision')}</TableHead></TableRow></TableHeader><TableBody>{selected.entries.map(entry => <TableRow key={`${entry.model}/${entry.documentId}/${entry.locales.join(',')}`}><TableCell>{entry.model}</TableCell><TableCell>{entry.documentId}{entry.locales.length ? ` · ${entry.locales.join(', ')}` : ''}</TableCell><TableCell>{t(`settings.contentReleases.${entry.operation}`)}</TableCell><TableCell>v{entry.expectedVersion}{entry.includeShared ? ` · ${t('settings.contentReleases.shared')}` : ''}</TableCell></TableRow>)}</TableBody></Table>
        {issues.length > 0 && <Alert variant="destructive"><AlertTitle>{t('settings.contentReleases.reviewRequired')}</AlertTitle><AlertDescription><ul className="list-disc ps-5">{issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul></AlertDescription></Alert>}
        {reviewed && <section className="grid gap-2"><h3 className="font-medium">{t('settings.contentReleases.review')}</h3>{changes.length ? <RevisionChangeList changes={changes} metadata={bootstrap.data?.localeMetadata} before={t('editor.fields.publishedValue')} after={t('editor.fields.workingValue')} /> : <p className="text-sm text-muted-foreground">{t('editor.document.comparisonChanges', { count: 0 })}</p>}</section>}
        {selected.failure && <Alert variant="destructive"><AlertTitle>{selected.failure.code}</AlertTitle><AlertDescription>{selected.failure.message}</AlertDescription></Alert>}
        {['draft', 'scheduled'].includes(selected.status) && <div className="flex flex-wrap gap-2">{selected.status === 'draft' && <><Button variant="outline" loading={busy === 'review'} onClick={() => void mutate(selected, 'review')}>{t('settings.contentReleases.review')}</Button><Button loading={busy === 'publish'} onClick={() => void mutate(selected, 'publish')}>{t('settings.contentReleases.publishNow')}</Button></>}
          <label className="grid gap-1 text-sm">{t('settings.contentReleases.scheduledAt')}<Input type="datetime-local" value={scheduleAt} onChange={event => setScheduleAt(event.target.value)} /></label>
          <label className="grid gap-1 text-sm">{t('settings.schedules.timeZone')}<Select value={timeZone} onValueChange={value => setTimeZone(value ?? 'UTC')}><Select.Trigger aria-label={t('settings.schedules.timeZone')}><Select.Value /></Select.Trigger><Select.Content className="max-h-(--available-height) overflow-y-auto">{releaseTimeZones(timeZone).map(zone => <Select.Item key={zone} value={zone}>{zone}</Select.Item>)}</Select.Content></Select></label>
          <Button variant="outline" loading={busy === 'schedule' || busy === 'reschedule'} onClick={() => void mutate(selected, selected.status === 'scheduled' ? 'reschedule' : 'schedule')}>{selected.status === 'scheduled' ? t('settings.contentReleases.reschedule') : t('settings.contentReleases.schedule')}</Button>
          {selected.status === 'scheduled' && <Button variant="destructive" loading={busy === 'cancel'} onClick={() => void mutate(selected, 'cancel')}>{t('settings.contentReleases.cancel')}</Button>}</div>}
        {selected.status === 'failed' && <Button variant="outline" loading={busy === 'retry'} onClick={() => void mutate(selected, 'retry')}>{t('settings.contentReleases.retry')}</Button>}
        {['completed', 'failed', 'conflict', 'cancelled'].includes(selected.status) && <Button variant="outline" loading={busy === 'archive'} onClick={() => void mutate(selected, 'archive')}>{t('settings.contentReleases.archive')}</Button>}
        {!!selected.history?.length && <section><h3 className="font-medium">{t('settings.contentReleases.execution')}</h3><ol className="mt-2 grid gap-2">{selected.history.map(item => <li key={item.id} className="rounded-md border border-border p-3 text-sm"><div className="flex justify-between gap-3"><span>{item.status}</span><time>{new Date(item.startedAt).toLocaleString()}</time></div>{item.error && <p className="mt-1 text-danger">{item.error.code}: {item.error.message}</p>}</li>)}</ol></section>}
      </div>}
    </Drawer.Body></Drawer.Content></Drawer.Root>
  </Page.Body></Page>
}

function releaseTimeZones(current: string): string[] {
  const supportedValuesOf = (Intl as typeof Intl & { supportedValuesOf?: (key: 'timeZone') => string[] }).supportedValuesOf
  return [...new Set([current, ...(supportedValuesOf?.('timeZone') ?? ['UTC'])])].sort((a, b) => a === current ? -1 : b === current ? 1 : a.localeCompare(b))
}
