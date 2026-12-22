import { IconButton, Icon, Button, Input, Select, Switch, Tooltip, Heading, Text, FocusModal, Drawer } from 'aonida/ui'
import { FieldValue } from 'aonida/dashboard/models/fields/field-value.js'
import type { ReactNode } from 'react'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { messageText } from 'aonida/dashboard/i18n/errors.js'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { lazy, Suspense, useState, useRef, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { icons } from 'aonida/dashboard/components/icons.js'
import { recoveryField } from 'aonida/dashboard/models/components/draft-recovery.js'
import { equalContent } from 'aonida/contracts/dashboard'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import type { LocalizationWorkspace } from '@aonida/modules/browser'
import { getDocumentTitle } from 'aonida/dashboard/models/components/editorial-components.js'
import type { DashboardBootstrap, DashboardDocument, DashboardField, DashboardModel, DashboardRevision } from 'aonida/contracts/dashboard'
import { displayValue, formatDate, humanize, isRecord } from 'aonida/dashboard/components/dashboard-format.js'
import { InlineError } from 'aonida/dashboard/components/dashboard-states.js'
import { LocaleLabel, localeName } from 'aonida/dashboard/components/locale-label.js'
import { RevisionChangeList, RevisionValue, revisionChanges, revisionValue } from './revision-review.js'
const ComparisonFields = lazy(() => import('./comparison-fields.js'))

interface FieldHistoryRequest {
  readonly path: string
  readonly localized: boolean
  readonly identity?: readonly string[] | undefined
  readonly nonce: number
  readonly locale?: string | undefined
}
type UI = ReactNode

export function DocumentHistory({ model, document, locale, workspace, metadata, client, fieldHistoryRequest, restore, restoreField, canMutate, canRestoreRevision, canManageCheckpoints, disabled }: {
  model: DashboardModel; document: DashboardDocument; locale?: string | undefined; workspace?: LocalizationWorkspace | undefined
  metadata: DashboardBootstrap['localeMetadata']; client: DashboardClient; fieldHistoryRequest?: FieldHistoryRequest | undefined
  restore(revision: DashboardRevision, locale?: string, includeShared?: boolean): Promise<void>
  restoreField(path: readonly string[], locale: string | undefined, value: unknown): Promise<void>
  canMutate: boolean; canRestoreRevision: boolean; canManageCheckpoints: boolean; disabled: boolean
}): UI {
  const { t, i18n } = useTranslation('dashboard')
  const queryClient = useQueryClient()
  const prompt = useDashboardPrompt()
  const trigger = useRef<HTMLButtonElement>(null)
  const transitioning = useRef(false)
  const [view, setView] = useState<'history' | 'comparison'>()
  const revisionsEnabled = Boolean(model.lifecycle?.revisions)
  const [tab, setTab] = useState<'revisions' | 'activity'>(revisionsEnabled ? 'revisions' : 'activity')
  const [selected, setSelected] = useState<DashboardRevision>()
  const [known, setKnown] = useState<readonly DashboardRevision[]>([])
  const [left, setLeft] = useState('published')
  const [right, setRight] = useState('draft')
  const [onlyChanges, setOnlyChanges] = useState(true)
  const [page, setPage] = useState(1)
  const [historyLocale, setHistoryLocale] = useState(locale)
  const [activityFilter, setActivityFilter] = useState({ field: '', action: '', scope: 'all', from: '', to: '' })
  const filterActivity = (key: keyof typeof activityFilter, value: string) => {
    setActivityFilter(previous => ({ ...previous, [key]: value }))
    setPage(1)
  }
  const [field, setField] = useState<FieldHistoryRequest>()
  const [fieldRevision, setFieldRevision] = useState<string>()
  const [checkpointName, setCheckpointName] = useState<string>()
  const [pendingAction, setPendingAction] = useState<'save-checkpoint' | 'remove-checkpoint' | 'restore-field' | `restore-revision-${string}`>()
  const busy = pendingAction !== undefined
  const changingHistory = useRef(false)
  const [error, setError] = useState<unknown>()
  const scopedLocale = field?.localized ? field.locale ?? historyLocale : historyLocale
  const revisionsKey = ['dashboard', 'revisions', model.id, document.id] as const
  const revisions = useQuery({ queryKey: [...revisionsKey, scopedLocale, page],
    queryFn: ({ signal }) => client.getRevisions(model.id, document.id, scopedLocale, { page, limit: 20, total: true }, signal),
    enabled: Boolean(view && revisionsEnabled && !field) })
  useEffect(() => {
    if (!revisions.data) return
    const entries = revisions.data.results
    setKnown(previous => [...previous.filter(item => !entries.some(entry => entry.id === item.id)), ...entries])
  }, [revisions.data])
  const activity = useQuery({
    queryKey: ['dashboard', 'activity', model.id, document.id, scopedLocale, field?.identity, field?.localized, field ? null : activityFilter, page, document.version],
    queryFn: ({ signal }) => client.getActivity(model.id, document.id, {
      ...(scopedLocale && (field ? field.localized : activityFilter.scope !== 'shared') ? { locale: scopedLocale } : {}),
      ...(field?.identity ? { fieldIdentity: field.identity, ...(model.localization !== 'none' ? { shared: !field.localized } : {}) } : {
        ...(activityFilter.field ? { field: activityFilter.field } : {}),
        ...(activityFilter.action ? { action: activityFilter.action } : {}),
        ...(activityFilter.scope === 'all' ? {} : { shared: activityFilter.scope === 'shared' }),
        ...(activityFilter.from ? { from: new Date(activityFilter.from).toISOString() } : {}),
        ...(activityFilter.to ? { to: new Date(activityFilter.to).toISOString() } : {}),
      }), pagination: { page, limit: 20, total: true },
    }, signal),
    enabled: view === 'history' && (field ? Boolean(field.identity?.length) : tab === 'activity'),
  })
  const comparison = useQuery({
    queryKey: ['dashboard', 'comparison', model.id, document.id, scopedLocale, left, right, document.version],
    queryFn: ({ signal }) => client.getRevisionComparison(model.id, document.id, left, right, scopedLocale, signal),
    enabled: view === 'comparison' && left !== right,
  })
  const detail = useQuery({
    queryKey: ['dashboard', 'revision', model.id, document.id, fieldRevision],
    queryFn: ({ signal }) => client.getRevision(model.id, document.id, fieldRevision!, signal),
    enabled: view === 'history' && Boolean(field?.identity?.length && fieldRevision),
  })
  const checkpointKey = ['dashboard', 'revision-checkpoint', model.id, document.id, selected?.id] as const
  const checkpoint = useQuery({ queryKey: checkpointKey, queryFn: ({ signal }) => client.getRevisionCheckpoint(model.id, document.id, selected!.id, signal),
    enabled: view === 'history' && Boolean(selected) && tab === 'revisions' })
  useEffect(() => {
    if (!fieldHistoryRequest) return
    setField(fieldHistoryRequest); setFieldRevision(undefined); setPage(1); setError(undefined); setView('history')
  }, [fieldHistoryRequest])
  const run = async (action: NonNullable<typeof pendingAction>, operation: () => Promise<void>) => {
    if (changingHistory.current) return
    changingHistory.current = true
    setPendingAction(action)
    setError(undefined)
    try { await operation() }
    catch (cause) { setError(cause) }
    finally {
      changingHistory.current = false
      setPendingAction(undefined)
    }
  }
  const saveCheckpoint = (name: string | null) => run(name === null ? 'remove-checkpoint' : 'save-checkpoint', async () => {
    if (!selected) return
    const saved = await client.saveRevisionCheckpoint(model.id, document.id, selected.id, name)
    queryClient.setQueryData(checkpointKey, saved)
    await queryClient.invalidateQueries({ queryKey: revisionsKey })
    setCheckpointName(undefined)
  })
  const close = () => { if (!busy) { setView(undefined); requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true })) } }
  const openHistory = () => {
    setField(undefined); setFieldRevision(undefined); setPage(1); setError(undefined); setView('history')
  }
  const compare = (revision?: DashboardRevision) => {
    if (revision) setKnown(previous => previous.some(item => item.id === revision.id) ? previous : [...previous, revision])
    setLeft(revision ? `revision:${revision.id}` : 'published')
    setRight('draft')
    setOnlyChanges(true)
    transitioning.current = true
    setView('comparison')
  }
  const chooseLocale = (locale: string) => {
    setHistoryLocale(locale); setSelected(undefined); setCheckpointName(undefined); setPage(1)
  }
  const selectedActivity = field?.identity ? activity.data?.results.flatMap(record => {
    const changes = record.changes.filter(change => matchesHistoryPath(change, field.identity!))
    return changes.length ? [{ ...record, changes }] : []
  }) : activity.data?.results
  const matchingSnapshot = detail.data?.snapshot && field?.identity && (!field.localized || detail.data.locale === scopedLocale) ? detail.data.snapshot : undefined
  const workingScope = workspace ? field?.localized ? workspace.locales.find(item => item.locale === scopedLocale)?.values : workspace.shared : document
  const historyField = field?.identity && (findHistoryField(model.fields, field.identity, workingScope) ?? findHistoryField(model.fields, field.identity, matchingSnapshot))
  const historicalValue = matchingSnapshot && field?.identity ? revisionValue(matchingSnapshot, field.identity) : undefined
  const currentValue = field?.identity ? revisionValue(workingScope, field.identity) : undefined
  const availableRevisions = known.filter(revision => !scopedLocale || revision.locale === scopedLocale)
  const resultPage = (tab === 'revisions' && !field ? revisions.data : activity.data)?.pagination
  const totalPages = resultPage && resultPage.mode === 'page' ? resultPage.total?.pages ?? 0 : 0
  const comparisonResult = comparison.data
  const activityLabels: Readonly<Record<string, string>> = {
    'content.create': t('editor.document.revisionOperations.create'),
    'content.createLocale': t('editor.document.activityOperations.createLocale'),
    'content.update': t('editor.document.revisionOperations.update'),
    'content.autosave': t('editor.document.activityOperations.autosave'),
    'content.publish': t('editor.document.revisionOperations.publish'),
    'content.unpublish': t('editor.document.revisionOperations.unpublish'),
    'content.discardDraft': t('editor.document.revisionOperations.discardDraft'),
    'content.restoreRevision': t('editor.document.revisionOperations.restoreRevision'),
    'content.delete': t('common.actions.delete'),
    'content.deleteLocale': t('editor.document.activityOperations.deleteLocale'),
    'content.trash': t('trash.move'),
    'content.purge': t('trash.deletePermanently'),
    'content.restoreTrash': t('common.actions.restore'),
  }
  const revisionLabel = (revision: DashboardRevision) => t('editor.document.revisionOption', {
    operation: t(`editor.document.revisionOperations.${revision.operation}`, { defaultValue: humanize(revision.operation) }),
    version: revision.version, date: formatDate(revision.createdAt, i18n.language),
  })
  const comparisonLabel = (point: string) => {
    if (point === 'draft') return t(model.publishing ? 'editor.document.currentDraft' : 'editor.document.currentSaved')
    if (point === 'published') return t('editor.document.currentPublished')
    const revision = availableRevisions.find(item => `revision:${item.id}` === point)
    return revision ? revisionLabel(revision) : t('editor.document.historicalRevision')
  }
  const revisionOptions = (other: string) => {
    const selectedRevision = availableRevisions.find(item => `revision:${item.id}` === other)
    return selectedRevision ? availableRevisions.filter(item => item.locale === selectedRevision.locale) : availableRevisions
  }
  const restoreActions = (revision: DashboardRevision) => revision.operation !== 'unpublish' && canMutate && canRestoreRevision && (revision.locale ? [false, true] : [false]).map(includeShared =>
                        <Button key={String(includeShared)} type="button" size="sm" variant="ghost" loading={pendingAction === `restore-revision-${revision.id}`} disabled={busy} onClick={() => void run(`restore-revision-${revision.id}`, async () => {
                        if (!await prompt(t => ({ title: t(model.publishing ? 'editor.document.restoreRevisionTitle' : 'editor.document.restoreCurrentTitle'), description: !model.publishing
                          ? t(includeShared ? 'editor.document.replaceCurrentShared' : 'editor.document.replaceCurrent') : includeShared
                          ? t('editor.document.restoreSharedRevision') : t('editor.document.restoreRecordedValues'),
                        confirmText: t('editor.document.restoreRevisionAction'), confirmIcon: icons.action.restore, cancelText: t('common.actions.cancel') }))) return
                        await restore(revision, revision.locale, includeShared)
                        await queryClient.invalidateQueries({ queryKey: revisionsKey })
                        setView(undefined)
                      })}><Icon icon={icons.action.restore} />{!model.publishing ? t(includeShared ? 'editor.document.restoreCurrentShared' : 'editor.document.restoreRevisionAction') : includeShared ? t('editor.document.restoreDraftWithShared') : t('editor.document.restoreDraft')}</Button>)
  const comparisonScope = comparisonResult?.scope === 'shared' ? { key: '', shared: true }
    : comparisonResult?.scope === 'localized' && scopedLocale ? { key: '', locale: scopedLocale } : { key: '' }
  const compared = comparisonResult?.left.snapshot && comparisonResult.right.snapshot
    ? revisionChanges(model, comparisonResult.left.snapshot, comparisonResult.right.snapshot,
      comparisonResult.scope === 'all' && scopedLocale ? [{ key: '', shared: true }, { key: '', locale: scopedLocale }] : [comparisonScope], false, !onlyChanges) : []
  const comparisonSource = (point: string, side: 'left' | 'right') => {
    const revision = availableRevisions.find(item => `revision:${item.id}` === point)
    if (revision) {
      const scope = revision.locale ? localeName(revision.locale, metadata) : t('settings.contentReleases.document')
      return <span className="wrap-anywhere">{revision.id} · {revision.actorId ?? t('editor.document.unknownAuthor')} · {formatDate(revision.createdAt, i18n.language)} · {t(`editor.document.revisionOperations.${revision.operation}`, { defaultValue: humanize(revision.operation) })} · {scope}</span>
    }
    if (!model.publishing) return <span>{t('editor.document.currentSaved')}</span>
    const stage = point === 'draft' ? 'draft' : 'published'
    return <span>{t(stage === 'draft' ? 'editor.document.draftContentState' : 'editor.document.publishedContentState')}{comparisonResult?.[side]?.stage ? ` · ${t(`common.status.${comparisonResult[side]!.stage}`)}` : ''}</span>
  }
  return <>
    <Tooltip content={t('editor.document.historyTitle')}><IconButton ref={trigger} type="button" size="small" variant="ghost" aria-label={t('editor.document.historyTitle')} disabled={disabled}
      onClick={openHistory}><Icon icon={icons.action.history} /></IconButton></Tooltip>
    {view === 'history' && <Drawer open onOpenChange={open => { if (!open) close() }}>
      <Drawer.Content onCloseAutoFocus={event => {
        event.preventDefault()
        if (transitioning.current) { transitioning.current = false; return }
        if (field?.identity) {
          const key = JSON.stringify([field.localized ? scopedLocale ?? null : null, ...field.identity])
          const target = Array.from(window.document.querySelectorAll<HTMLElement>('[data-editorial-field]')).find(candidate => candidate.dataset.editorialField === key)
          if (target) { target.focus({ preventScroll: true }); return }
        }
        trigger.current?.focus({ preventScroll: true })
      }}>
        <Drawer.Header><Drawer.Title>{field ? t('editor.document.historyField') : t('editor.document.historyTitle')}</Drawer.Title></Drawer.Header>
        <Drawer.Body className="min-h-0">
          <Drawer.Description className="mb-4">{field ? historyField?.label ?? field.path : getDocumentTitle(model, document) ?? model.label}
            {scopedLocale && (field?.localized || !field) ? ` · ${localeName(scopedLocale, metadata)}` : field ? ` · ${t('common.status.shared')}` : ''}</Drawer.Description>
          <div className="grid gap-3">
            {!field && <div className="flex flex-wrap gap-2">
              {revisionsEnabled && <><Button type="button" size="sm" variant={tab === 'revisions' ? "default" : 'secondary'} onClick={() => { setTab('revisions'); setPage(1) }}><Icon icon={icons.action.history} />{t('editor.document.versionsList')}</Button>
                {model.publishing && <Button type="button" size="sm" variant="secondary" onClick={() => compare()}><Icon icon={icons.content.collection} />{t('editor.document.compareVersions')}</Button>}</>}
              <Button type="button" size="sm" variant={tab === 'activity' ? "default" : 'secondary'} onClick={() => { setTab('activity'); setPage(1) }}><Icon icon={icons.action.history} />{t('editor.document.changelog')}</Button>
              {workspace && <Select value={historyLocale ?? ''} onValueChange={chooseLocale}><Select.Trigger aria-label={t('editor.document.historyLocale')}><Select.Value placeholder={t('localization.language')} /></Select.Trigger>
                <Select.Content>{workspace.locales.map(item => <Select.Item key={item.locale} value={item.locale}><LocaleLabel locale={item.locale} metadata={metadata} /></Select.Item>)}</Select.Content></Select>}
            </div>}
            {!field && tab === 'activity' && <div className="grid gap-2 sm:grid-cols-2">
              <Input aria-label={t('editor.document.changedFieldFilter')} placeholder={t('editor.document.fieldPath')} value={activityFilter.field} onChange={event => filterActivity('field', event.target.value)} />
              <Select value={activityFilter.action || 'all'} onValueChange={value => filterActivity('action', value === 'all' ? '' : value)}>
                <Select.Trigger aria-label={t('editor.document.activityAction')}><Select.Value /></Select.Trigger><Select.Content>
                  <Select.Item value="all">{t('editor.document.allActions')}</Select.Item>
                  {['create', 'createLocale', 'update', 'autosave', 'publish', 'unpublish', 'discardDraft', 'restoreRevision', 'delete', 'deleteLocale'].map(action => <Select.Item key={action} value={`common.content.${action}`}>{activityLabels[`common.content.${action}`]}</Select.Item>)}
                </Select.Content></Select>
              {workspace && <Select value={activityFilter.scope} onValueChange={value => filterActivity('scope', value)}>
                <Select.Trigger aria-label={t('editor.document.activityScope')}><Select.Value /></Select.Trigger><Select.Content><Select.Item value="all">{t('editor.document.allScopes')}</Select.Item>
                  <Select.Item value="shared">{t('common.status.shared')}</Select.Item><Select.Item value="localized">{t('localization.locale')}</Select.Item></Select.Content></Select>}
              <Input aria-label={t('editor.document.activityFrom')} type="datetime-local" value={activityFilter.from} onChange={event => filterActivity('from', event.target.value)} />
              <Input aria-label={t('editor.document.activityTo')} type="datetime-local" value={activityFilter.to} onChange={event => filterActivity('to', event.target.value)} />
            </div>}
            {error !== undefined && <Text role="alert" size="small" className="text-ui-fg-error">{messageText(t, error)}</Text>}
            {field && !field.identity?.length ? <Text size="small" className="text-ui-fg-subtle">{t('editor.document.noFieldIdentity')}</Text>
              : tab === 'revisions' && !field ? <>
                {revisions.isError ? <InlineError error={revisions.error} retrying={revisions.isFetching} retry={() => void revisions.refetch()} /> : revisions.isPending ? <Text size="small" role="status">{t('editor.document.loadingRevisions')}</Text>
                  : !revisions.data.results.length ? <Text size="small" className="text-ui-fg-subtle">{t('editor.document.noRevisions')}</Text>
                  : revisions.data.results.map(revision => <div key={revision.id} className="grid gap-2 border-b border-ui-border-base pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2"><Text size="small">{t(`editor.document.revisionOperations.${revision.operation}`, { defaultValue: humanize(revision.operation) })}</Text><Text size="xsmall" className="text-ui-fg-subtle">{formatDate(revision.createdAt, i18n.language)}</Text></div>
                    <Text size="xsmall" className="text-ui-fg-subtle">{t('editor.document.revisionVersion', { version: revision.version, scope: revision.locale ? localeName(revision.locale, metadata) : t('settings.contentReleases.document') })}{revision.actorId ? ` · ${revision.actorId}` : ''}</Text>
                    {revision.checkpoint && <Text size="small">{revision.checkpoint.name}</Text>}
                    {revision.changedFields?.length ? <Text size="xsmall" className="wrap-anywhere text-ui-fg-subtle">{revision.changedFields.join(', ')}</Text> : null}
                    <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="secondary" onClick={() => { setSelected(revision); setCheckpointName(undefined) }}><Icon icon={icons.action.preview} />{t('editor.document.viewRevision')}</Button>
                      <Button type="button" size="sm" variant="ghost" onClick={() => compare(revision)}><Icon icon={icons.content.collection} />{t('editor.document.compare')}</Button>
                      {restoreActions(revision)}
                    </div>
                    {selected?.id === revision.id && <div className="grid gap-2 rounded-md bg-ui-bg-subtle p-3">
                      <RevisionSnapshot client={client} model={model} document={document} revision={revision} />
                      {checkpoint.isError ? <InlineError error={checkpoint.error} retrying={checkpoint.isFetching} retry={() => void checkpoint.refetch()} /> : checkpoint.data?.checkpoint && <Text size="xsmall" className="text-ui-fg-subtle">{formatDate(checkpoint.data.checkpoint.createdAt, i18n.language)}{checkpoint.data.checkpoint.creator ? ` · ${checkpoint.data.checkpoint.creator}` : ''}</Text>}
                      {checkpoint.data && canManageCheckpoints && <div className="flex flex-wrap items-center gap-2">
                        {checkpointName === undefined ? <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setCheckpointName(checkpoint.data.checkpoint?.name ?? '')}>
                          <Icon icon={icons.action.edit} />{checkpoint.data.checkpoint ? t('editor.document.renameCheckpoint') : t('editor.document.nameCheckpoint')}</Button> : <>
                          <Input aria-label={t('editor.document.checkpointName')} maxLength={80} value={checkpointName} onChange={event => setCheckpointName(event.target.value)} />
                          <Button type="button" size="sm" loading={pendingAction === 'save-checkpoint'} disabled={!checkpointName.trim() || busy} onClick={() => void saveCheckpoint(checkpointName)}><Icon icon={icons.action.save} />{t('editor.document.saveCheckpoint')}</Button>
                          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setCheckpointName(undefined)}>{t('common.actions.cancel')}</Button>
                        </>}
                        {checkpoint.data.checkpoint && <Button type="button" size="sm" variant="destructive" loading={pendingAction === 'remove-checkpoint'} disabled={busy} onClick={() => void saveCheckpoint(null)}><Icon icon={icons.action.delete} />{t('editor.document.removeCheckpoint')}</Button>}
                      </div>}
                    </div>}
                  </div>)}
              </> : <>
                {activity.isError ? <InlineError error={activity.error} retrying={activity.isFetching} retry={() => void activity.refetch()} /> : activity.isPending ? <Text size="small" role="status">{t('editor.document.loadingChangelog')}</Text>
                  : !selectedActivity?.length ? <Text size="small" className="text-ui-fg-subtle">{field ? t('editor.document.historyNoFieldChanges') : t('editor.document.historyNoOperations')}</Text>
                  : selectedActivity.map(record => <article key={record.id} className="grid gap-2 border-b border-ui-border-base pb-3">
                    <Text size="small">{Object.hasOwn(activityLabels, record.action) ? activityLabels[record.action] : record.action} · {formatDate(record.createdAt, i18n.language)}</Text>
                    <Text size="xsmall" className="text-ui-fg-subtle">{[record.actor.id, record.locale ? localeName(record.locale, metadata) : record.scope, record.versionAfter === undefined ? undefined : `v${record.versionAfter}`].filter(Boolean).join(' · ')}</Text>
                    {record.changes.length ? record.changes.map((item, index) => <ActivityChangeView key={index} value={item} />)
                      : <Text size="xsmall" className="text-ui-fg-subtle">{t('editor.document.noFieldChanges')}</Text>}
                    {field && record.revisionReferences.length > 0 && <div className="flex flex-wrap gap-2">{record.revisionReferences.map(id => <Button type="button" key={id} size="sm" variant="secondary"
                      onClick={() => setFieldRevision(id)}><Icon icon={icons.action.preview} />{t('editor.document.inspectRevision')}{record.revisionReferences.length > 1 ? id.slice(-6) : ''}</Button>)}</div>}
                  </article>)}
                {fieldRevision && (detail.isError ? <InlineError error={detail.error} retrying={detail.isFetching} retry={() => void detail.refetch()} /> : detail.isPending ? <Text size="small">{t('editor.document.loadingRevision')}</Text>
                  : !matchingSnapshot || !historyField || !field?.identity ? <Text size="small">{t('editor.document.fieldAbsent')}</Text>
                  : <div className="grid gap-2 rounded-md bg-ui-bg-subtle p-3">
                    <RevisionChangeList changes={[{ field: historyField, path: field.identity, key: fieldRevision, scope: { key: '' }, name: field.path, before: historicalValue, after: currentValue, details: [] }]}
                      before={detail.data?.version === undefined ? t('editor.document.viewRevision') : t('editor.document.revisionNumber', { version: detail.data.version })} after={t('editor.document.latestSavedValue')} />
                    {canMutate && canRestoreRevision && recoveryField(historyField) && historicalValue !== undefined && !equalContent(historicalValue, currentValue) && <Button type="button" size="sm" loading={pendingAction === 'restore-field'} disabled={busy}
                      onClick={() => void run('restore-field', async () => {
                        if (!await prompt(t => ({ title: t('editor.document.restoreFieldTitle'), description: t('editor.document.restoreFieldDescription'), confirmText: t('editor.document.restoreFieldAction'), confirmIcon: icons.action.restore, cancelText: t('common.actions.cancel') }))) return
                        await restoreField(field.identity!, field.localized ? scopedLocale : undefined, historicalValue)
                        await queryClient.invalidateQueries({ queryKey: revisionsKey })
                        setView(undefined)
                      })}><Icon icon={icons.action.restore} />{t('editor.document.restoreField')}</Button>}
                  </div>)}
              </>}
          </div>
        </Drawer.Body>
        {resultPage && totalPages > 1 && <Drawer.Footer><Button type="button" size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(current => current - 1)}><Icon icon={icons.control.left} />{t('common.actions.previous')}</Button>
          <Text size="small">{page} / {totalPages}</Text><Button type="button" size="sm" variant="secondary" disabled={page >= totalPages} onClick={() => setPage(current => current + 1)}><Icon icon={icons.control.right} />{t('common.actions.next')}</Button></Drawer.Footer>}
      </Drawer.Content>
    </Drawer>}
    {view === 'comparison' && <FocusModal open onOpenChange={open => { if (!open) setView('history') }}>
      <FocusModal.Content className="mx-auto h-full w-full max-w-6xl sm:my-auto sm:h-[min(900px,calc(100dvh-1rem))]">
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('editor.document.compareTitle')}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body className="min-h-0"><div className="mx-auto grid max-w-[920px] gap-3 px-6 py-5">
          <div className="grid gap-1"><FocusModal.Description className="font-medium text-ui-fg-base">{getDocumentTitle(model, document) ?? model.label}</FocusModal.Description>
            <Text size="xsmall" className="text-ui-fg-subtle">{model.label}{scopedLocale ? ` · ${localeName(scopedLocale, metadata)}` : ''}</Text></div>
          <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">{([
            { value: left, onChange: setLeft, key: 'compareBefore' },
            { value: right, onChange: setRight, key: 'compareAfter' },
          ] as const).map(({ value, onChange, key }, index) => <div key={key} className="grid min-w-0 gap-1.5">
            <Text size="xsmall" className="font-medium">{t(`editor.document.${key}`)}</Text><Select value={value} onValueChange={onChange}>
              <Select.Trigger aria-label={t(`editor.document.${key}`)}><Select.Value /></Select.Trigger><Select.Content>
                <Select.Item value="draft">{t(model.publishing ? 'editor.document.currentDraft' : 'editor.document.currentSaved')}</Select.Item>{model.publishing && <Select.Item value="published">{t('editor.document.currentPublished')}</Select.Item>}
                {revisionOptions(index === 0 ? right : left).map(revision => <Select.Item key={revision.id} value={`revision:${revision.id}`}>{revisionLabel(revision)}</Select.Item>)}
              </Select.Content></Select><Text size="xsmall" className="min-h-4 text-ui-fg-subtle">{comparisonSource(value, index === 0 ? 'left' : 'right')}</Text>
            {model.publishing && comparison.isSuccess && left !== right && availableRevisions.filter(rev => 'revision:' + rev.id === value)
              .map(rev => <div key={rev.id} className="flex flex-wrap gap-1">{restoreActions(rev)}</div>)}
          </div>)}
            <IconButton type="button" size="small" variant="ghost" aria-label={t('editor.document.swapVersions')} title={t('editor.document.swapVersions')}
              disabled={left === right} onClick={() => { setLeft(right); setRight(left) }}><icons.control.sort aria-hidden="true" /></IconButton>
          </div>
          {error !== undefined && <Text role="alert" size="small" className="text-ui-fg-error">{messageText(t, error)}</Text>}
          {revisions.data?.pagination && revisions.data.pagination.mode === 'page' && (revisions.data.pagination.total?.pages ?? 1) > page &&
            <Button type="button" variant="secondary" disabled={revisions.isFetching} onClick={() => setPage(current => current + 1)}>{t('editor.document.moreVersions')}</Button>}
          {left === right ? <Text size="small">{t('editor.document.selectVersion')}</Text> : comparison.isError ? <InlineError error={comparison.error} retrying={comparison.isFetching} retry={() => void comparison.refetch()} />
            : comparison.isPending ? <Text size="small" role="status">{t('editor.document.loadingComparison')}</Text>
            : comparisonResult && (!comparisonResult.left.snapshot || !comparisonResult.right.snapshot) ? <Text size="small">{t('editor.document.noSavedComparison', { version: comparisonLabel(!comparisonResult.left.snapshot ? left : right) })}</Text>
            : <><div className="flex flex-wrap items-center justify-between gap-3 border-y border-ui-border-base py-3">
              <Text size="small" className="font-medium">{t('editor.document.comparisonChanges', { count: compared.filter(change => !equalContent(change.before, change.after)).length })}</Text>
              <label className="flex items-center gap-2 text-sm"><span>{t('editor.document.onlyChanges')}</span><Switch checked={onlyChanges} onCheckedChange={setOnlyChanges} aria-label={t('editor.document.onlyChanges')} /></label>
            </div>
              {[comparisonResult?.left, comparisonResult?.right].map((source, index) => source?.unavailablePaths?.length ? <Text size="xsmall" className="wrap-anywhere text-ui-fg-subtle" key={index}>
                {t('editor.document.comparisonUnknownFields', { version: comparisonLabel(index === 0 ? left : right) })} {source.unavailablePaths.join(', ')}
              </Text> : null)}{compared.length ? <Suspense fallback={<Text size="small">{t('editor.document.loadingComparison')}</Text>}><ComparisonFields key={JSON.stringify([left, right, onlyChanges])} model={model} changes={compared} metadata={metadata}
                before={comparisonLabel(left)} after={comparisonLabel(right)} renderValue={(field, value, locale) => <FieldValue field={field} value={value} locale={locale} metadata={metadata} />} /></Suspense>
                : <div className="grid justify-items-center gap-2 rounded-lg border border-dashed border-ui-border-base px-6 py-12 text-center"><icons.status.success className="size-6 text-ui-tag-green-text" aria-hidden="true" />
                  <Text size="small" className="font-medium">{t(onlyChanges ? 'editor.document.noComparisonChanges' : 'editor.document.noComparableFields')}</Text>
                  <Text size="xsmall" className="max-w-md text-ui-fg-subtle">{t('editor.document.comparisonReadOnly')}</Text></div>}</>}
        </div></FocusModal.Body>
        <FocusModal.Footer><Button type="button" variant="secondary" onClick={() => setView(undefined)}>{t('editor.document.returnToEditor')}</Button><FocusModal.Close asChild><Button type="button" variant="secondary">{t('common.actions.close')}</Button></FocusModal.Close></FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>}
  </>
}

function findHistoryField(fields: readonly DashboardField[], path: readonly string[], values: unknown): DashboardField | undefined {
  const [name, next, ...rest] = path
  const field = fields.find(candidate => candidate.name === name && candidate.trackChanges !== false)
  if (!field || next === undefined || name === undefined) return field
  const fieldValue = revisionValue(values, [name])
  if (next.startsWith('@') && field.type === 'blocks' && rest[0]) {
    const row = revisionValue(fieldValue, [next])
    if (isRecord(row)) return findHistoryField(field.blocks?.find(block => block.id === row.type)?.fields ?? [], rest, row)
    return undefined
  }
  return next.startsWith('@')
    ? findHistoryField(field.fields ?? [], rest, revisionValue(fieldValue, [next]))
    : findHistoryField(field.fields ?? [], [next, ...rest], fieldValue)
}

function matchesHistoryPath(input: unknown, identity: readonly string[]): boolean {
  if (!isRecord(input) || !Array.isArray(input.path) || input.path.length < identity.length) return false
  return identity.every((segment, index) => {
    const part = (input.path as unknown[])[index]
    return isRecord(part) && (segment.startsWith('@') ? part.id === segment.slice(1) : part.name === segment)
  })
}

function RevisionSnapshot({ client, model, document, revision }: {
  client: DashboardClient; model: DashboardModel; document: DashboardDocument; revision: DashboardRevision
}): UI {
  const { t } = useTranslation('dashboard')
  const detail = useQuery({ queryKey: ['dashboard', 'revision', model.id, document.id, revision.id],
    queryFn: ({ signal }) => client.getRevision(model.id, document.id, revision.id, signal) })
  if (detail.isError) return <InlineError error={detail.error} retrying={detail.isFetching} retry={() => void detail.refetch()} />
  if (detail.isPending) return <Text size="small" role="status">{t('editor.document.loadingRevision')}</Text>
  const snapshot = detail.data.snapshot
  if (!snapshot) return <Text size="small" className="text-ui-fg-subtle">{t('editor.document.noHistoricalValues')}</Text>
  const showFields = (fields: readonly DashboardField[], prefix: readonly string[] = []): UI => fields.map(field => {
    const path = [...prefix, field.name]
    const value = revisionValue(snapshot, path)
    if (value === undefined || field.trackChanges === false) return null
    if (field.type === 'group') return showFields(field.fields ?? [], path)
    return <div key={field.path} className="grid gap-1">
      <Text size="xsmall">{field.label ?? path.join(' / ')}</Text>
      <RevisionValue value={value} field={field} />
    </div>
  })
  return <div className="grid gap-2">{showFields(model.fields)}
    {detail.data.unavailablePaths?.length ? <Text size="xsmall" className="wrap-anywhere text-ui-fg-subtle">{t('editor.document.historyMissingSchema', { fields: detail.data.unavailablePaths.join(', ') })}</Text> : null}
  </div>
}

function ActivityChangeView({ value }: { value: import('@aonida/modules/browser').JsonValue }): UI {
  const { t } = useTranslation('dashboard')
  if (!isRecord(value)) return <div className="grid gap-2 rounded-md bg-ui-bg-subtle p-2 text-xs sm:grid-cols-[minmax(100px,180px)_75px_minmax(0,1fr)]">{t('editor.document.comparisonUnavailable')}</div>
  const path = Array.isArray(value.path) ? value.path.flatMap(part => isRecord(part) && typeof part.name === 'string' ? [part.name] : isRecord(part) && typeof part.nodeType === 'string' ? [`${humanize(part.nodeType)}${typeof part.id === 'string' ? ` · ${part.id.slice(0, 8)}` : ''}`] : isRecord(part) && typeof part.id === 'string' ? [`[${part.id}]`] : []).join(' / ') : t('editor.document.historyContent')
  const beforeKind = isRecord(value.before) ? value.before.kind : undefined
  const afterKind = isRecord(value.after) ? value.after.kind : undefined
  const before = beforeKind === 'value' && isRecord(value.before) ? value.before.value : undefined
  const after = afterKind === 'value' && isRecord(value.after) ? value.after.value : undefined
  return <div className="grid gap-2 rounded-md bg-ui-bg-subtle p-2 text-xs sm:grid-cols-[minmax(100px,180px)_75px_minmax(0,1fr)]"><strong className="font-normal">{path || t('editor.document.historyContent')}</strong><span className="text-ui-fg-subtle data-[kind=added]:text-ui-tag-green-text data-[kind=removed]:text-ui-fg-error" data-kind={String(value.kind ?? 'modified')}>{t(`history.values.${String(value.kind ?? 'modified')}`, { defaultValue: humanize(String(value.kind ?? 'modified')) })}</span><div className="flex min-w-0 flex-wrap gap-2 wrap-anywhere text-ui-fg-subtle"><span>{beforeKind === 'redacted' ? t('editor.document.historyRedacted') : beforeKind === 'missing' || before === undefined ? '—' : summarizeRichTextChange(before, t)}</span><span aria-hidden="true">→</span><span>{afterKind === 'redacted' ? t('editor.document.historyRedacted') : afterKind === 'missing' || after === undefined ? '—' : summarizeRichTextChange(after, t)}</span></div></div>
}

function summarizeRichTextChange(input: unknown, t: TFunction<'dashboard'>): string {
  const value = input
  if (!isRecord(value)) return displayValue(value, t)
  if (typeof value.text === 'string') {
    const marks = Array.isArray(value.marks) ? value.marks.flatMap(mark => isRecord(mark) && typeof mark.type === 'string' ? [humanize(mark.type)] : []) : []
    return `${value.text}${marks.length ? ` · ${marks.join(', ')}` : ''}`.slice(0, 240)
  }
  const nodeType = typeof value.type === 'string' ? humanize(value.type) : undefined
  if (Array.isArray(value.content)) {
    const text = value.content.flatMap(child => isRecord(child) ? [summarizeRichTextChange(child, t)] : []).filter(item => item && item !== t('common.content.structuredValue')).join(' ')
    if (text) return (nodeType ? t('editor.document.historyNodeText', { node: nodeType, text }) : text).slice(0, 240)
  }
  if (isRecord(value.attrs)) {
    const node = nodeType ?? t('editor.richText.title')
    const attributes = Object.keys(value.attrs).filter(key => key !== 'id').join(', ')
    return attributes ? t('editor.document.historyNodeAttributes', { node, attributes }) : t('editor.document.historyAttributesUpdated', { node })
  }
  return nodeType ? t('editor.document.historyNodeContent', { node: nodeType }) : displayValue(value, t)
}
