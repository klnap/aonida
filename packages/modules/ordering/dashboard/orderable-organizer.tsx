import { useEffect, useState } from 'react'
import { getRouteApi, useBlocker, useNavigate, useRouter } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { dashboardRoutes } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { resolveLocaleScope } from 'aonida/dashboard/workspace/locale-scope.js'
import { FocusModal, Button, Heading, Text, ScrollArea, Checkbox, Input, Select } from 'aonida/ui'
import { useDashboardPrompt } from 'aonida/dashboard/components/dashboard-prompt.js'
import { ErrorPanel } from 'aonida/dashboard/components/dashboard-states.js'
import { HierarchyTree } from '../../taxonomy/dashboard/hierarchy-components.js'
import { placeHierarchyNode } from '../../taxonomy/dashboard/hierarchy-projection.js'
import { useTranslation } from 'react-i18next'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { HierarchyNode } from 'aonida/contracts/dashboard'
import type { OrderingContext, OrderingSnapshot, OrderingSource } from '@aonida/modules/browser'

const route = getRouteApi(dashboardRoutes.organize)
const PAGE_SIZE = 50

export function OrderableOrganizeRoute() {
  const { t } = useTranslation('dashboard')
  const router = useRouter()
  const navigate = useNavigate()
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const { data: bootstrap } = useBootstrap()
  const { model: id } = route.useParams()
  const search = route.useSearch()
  const model = bootstrap?.models.find(candidate => candidate.id === id)
  const { activeLocale } = resolveLocaleScope(bootstrap, model, search.locale)
  const localized = model?.localization !== 'none'
  const locale = localized ? activeLocale : undefined
  const [offset, setOffset] = useState(0)
  const [source, setSource] = useState('global')
  const [contextId, setContextId] = useState('')
  const [contextSearch, setContextSearch] = useState('')
  const [contextOffset, setContextOffset] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const sourcesQuery = useQuery({ queryKey: ['cms-ordering-sources', id], enabled: model?.orderable === true,
    queryFn: ({ signal }) => client.orderingSources(id, signal) })
  const sourceRows = sourcesQuery.data?.sources ?? []
  const contextualSource = sourceRows.find(item => item.key === source)
  const contextsQuery = useQuery({ queryKey: ['cms-ordering-contexts', id, source, contextSearch, contextOffset], enabled: Boolean(contextualSource),
    queryFn: ({ signal }) => client.orderingContexts(id, { source, search: contextSearch, offset: contextOffset, limit: 50 }, signal) })
  const queryKey = ['cms-orderable', id, source, contextId, locale, offset] as const
  const query = useQuery({ queryKey, enabled: model?.orderable === true && (!localized || Boolean(locale)) && (source === 'global' || Boolean(contextId)),
    queryFn: ({ signal }) => client.ordering(id, { source, ...(contextId ? { contextId } : {}), ...(locale ? { locale } : {}), offset, limit: PAGE_SIZE }, signal) })
  const selectScope = (nextSource: string, nextContext = '') => { setSource(nextSource); setContextId(nextContext); setOffset(0); setContextOffset(0); setSettingsOpen(false) }
  const selectLocale = (nextLocale: string) => void navigate({ to: dashboardRoutes.organize, params: { model: id }, search: { ...search, locale: nextLocale }, replace: true, resetScroll: false })
  const dismiss = () => {
    const { pathname, state } = router.state.location
    const origin = state.collectionOrganizeFrom?.replace(/\/$/, '')
    if (origin && pathname.replace(/\/$/, '') === `${origin}/organize` && router.history.canGoBack()) router.history.back()
    else void navigate({ to: dashboardRoutes.model, params: { model: id }, search, replace: true, resetScroll: false })
  }
  if (!model?.orderable) return null
  return <OrderableEditor key={`${id}:${locale ?? ''}:${source}:${contextId}`} modelId={id} model={model.labels?.plural ?? model.label} snapshot={query.data} offset={offset} onPage={setOffset}
    hasHierarchy={model.hierarchy === true} onHierarchy={() => void navigate({ to: dashboardRoutes.organize, params: { model: id }, search: { ...search, view: 'tree' }, replace: true, resetScroll: false })}
    source={source} contextId={contextId} sourceRows={sourceRows} contexts={contextsQuery.data?.contexts ?? []} contextSearch={contextSearch}
    sourceEnabled={sourcesQuery.data?.enabled} sourceSettingsVersion={sourcesQuery.data?.version ?? 0}
    contextSearchChanged={value => { setContextSearch(value); setContextOffset(0) }} contextOffset={contextOffset} onContextPage={setContextOffset} contextTotal={contextsQuery.data?.total ?? 0} contextLoading={contextsQuery.isPending}
    settingsOpen={settingsOpen} setSettingsOpen={setSettingsOpen} onSelectScope={selectScope} locale={locale}
    localeOptions={model.localization !== 'none' ? (bootstrap?.locales ?? []).map(code => ({ code, label: code })) : []} onLocaleChange={selectLocale}
    error={query.error} pending={query.isPending} retry={() => void query.refetch()}
    dismiss={dismiss} restoreFocus={event => {
      if (!router.state.matches.some(match => match.routeId === dashboardRoutes.modelIndex && match.params.model === id)) return
      const trigger = document.getElementById('collection-organize-trigger')
      if (trigger) { event.preventDefault(); trigger.focus({ preventScroll: true }) }
    }}
    save={async (expectedVersion, beforeIds) => {
      await client.saveOrdering(id, { source, contextId, ...(locale ? { locale } : {}), expectedVersion, placements: beforeIds })
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', id] })
      const refreshed = await client.ordering(id, { source, contextId, ...(locale ? { locale } : {}), offset, limit: PAGE_SIZE })
      queryClient.setQueryData(queryKey, refreshed)
      return refreshed
    }} />
}

function OrderableEditor({ modelId, model, snapshot, offset, onPage, source, contextId, sourceRows, contexts, contextSearch, contextSearchChanged, contextOffset, onContextPage, contextTotal, contextLoading, hasHierarchy, onHierarchy,
  sourceEnabled, sourceSettingsVersion, settingsOpen, setSettingsOpen, onSelectScope, error, pending, retry, locale, localeOptions, onLocaleChange, dismiss, restoreFocus, save }: {
  modelId: string
  model: string
  hasHierarchy: boolean
  onHierarchy(): void
  snapshot?: OrderingSnapshot | undefined
  offset: number
  onPage(offset: number): void
  error: unknown
  source: string
  contextId: string
  sourceRows: readonly OrderingSource[]
  sourceEnabled: boolean | undefined
  sourceSettingsVersion: number
  contexts: readonly OrderingContext[]
  contextSearch: string
  contextSearchChanged(value: string): void
  contextOffset: number
  onContextPage(offset: number): void
  contextTotal: number
  contextLoading: boolean
  settingsOpen: boolean
  setSettingsOpen(value: boolean): void
  onSelectScope(source: string, contextId?: string): void
  pending: boolean
  retry(): void
  locale?: string | undefined
  localeOptions: readonly { readonly code: string; readonly label: string }[]
  onLocaleChange(locale: string): void
  dismiss(): void
  restoreFocus(event: Event): void
  save(version: number, placements: readonly { id: string; beforeId?: string; afterId?: string }[]): Promise<OrderingSnapshot>
}) {
  const { t } = useTranslation('dashboard')
  const prompt = useDashboardPrompt()
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const { data: bootstrap } = useBootstrap()
  const [nodes, setNodes] = useState<HierarchyNode[]>([])
  const [version, setVersion] = useState(0)
  const [saving, setSaving] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string>()
  const [sourceDraft, setSourceDraft] = useState<readonly string[]>([])
  const [globalEnabledDraft, setGlobalEnabledDraft] = useState(true)
  const [sourceSaving, setSourceSaving] = useState(false)
  const [modeSaving, setModeSaving] = useState(false)
  const [mergeLocale, setMergeLocale] = useState('')
  const [moveDocumentId, setMoveDocumentId] = useState('')
  const [targetSearch, setTargetSearch] = useState('')
  const [crossPlacement, setCrossPlacement] = useState<{ id: string; beforeId?: string; afterId?: string; edge?: 'beginning' | 'end' }>()
  const sourceContext = contexts.find(item => item.id === contextId)
  const dirty = Boolean(snapshot && (crossPlacement || nodes.some((node, index) => node.id !== snapshot.items[index]?.id)))
  const targetsQuery = useQuery({ queryKey: ['cms-orderable-targets', modelId, source, contextId, locale, targetSearch], enabled: Boolean(snapshot && targetSearch.trim().length >= 2),
    queryFn: ({ signal }) => client.ordering(modelId, { source, contextId, ...(locale ? { locale } : {}), search: targetSearch.trim(), offset: 0, limit: 20 }, signal) })
  useEffect(() => {
    if (!snapshot) return
    if (dirty) { setVersion(snapshot.version); return }
    setNodes(snapshot.items.map((item, index) => ({ id: item.id, parentId: null, rank: index, mpath: item.id, icon: null, title: item.title ?? item.id, path: null })))
    setVersion(snapshot.version)
  }, [snapshot, dirty])
  useEffect(() => { setSourceDraft(sourceRows.filter(item => item.enabled).map(item => item.key)) }, [sourceRows])
  useEffect(() => { if (sourceEnabled !== undefined) setGlobalEnabledDraft(sourceEnabled) }, [sourceEnabled])
  const leave = async () => {
    if (dirty && !await prompt(message => ({ title: message('hierarchy.discardTitle'), description: message('hierarchy.discardDescription'), confirmText: message('common.actions.discard'), cancelText: message('common.actions.cancel'), variant: 'danger' }))) return false
    return true
  }
  useBlocker({ shouldBlockFn: () => leave().then(shouldLeave => !shouldLeave), enableBeforeUnload: dirty })
  const onClose = async (open: boolean) => { if (!open && await leave()) dismiss() }
  const saveChanges = async () => {
    if (!snapshot || !dirty || saving) return
    setSaving(true); setErrorMessage(undefined)
    try {
      const placements: { id: string; beforeId?: string; afterId?: string }[] = []
      for (let index = nodes.length - 2; index >= 0; index--) placements.push({ id: nodes[index]!.id, beforeId: nodes[index + 1]!.id })
      if (crossPlacement) {
        if (crossPlacement.edge) {
          const edge = await client.ordering(modelId, { source, contextId, ...(locale ? { locale } : {}),
            offset: crossPlacement.edge === 'beginning' ? 0 : Math.max(0, snapshot.total - 1), limit: 1 })
          const target = edge.items[0]
          if (!target || target.id === crossPlacement.id) throw new Error('The requested ranking edge is no longer available.')
          placements.push(crossPlacement.edge === 'beginning' ? { id: crossPlacement.id, beforeId: target.id } : { id: crossPlacement.id, afterId: target.id })
        } else if (crossPlacement.beforeId) placements.push({ id: crossPlacement.id, beforeId: crossPlacement.beforeId })
        else if (crossPlacement.afterId) placements.push({ id: crossPlacement.id, afterId: crossPlacement.afterId })
        else throw new Error('Choose a valid ranking target.')
      }
      const result = await save(version, placements)
      setNodes(result.items.map((item, index) => ({ id: item.id, parentId: null, rank: index, mpath: item.id, icon: null, title: item.title ?? item.id, path: null })))
      setVersion(result.version); setCrossPlacement(undefined); setTargetSearch('')
    } catch (error) {
      if (error instanceof DashboardRequestError && error.code === 'CONCURRENCY_CONFLICT') {
        setErrorMessage(t('collections.ordering.stale'))
        void queryClient.invalidateQueries({ queryKey: ['cms-orderable', modelId, source, contextId] })
        void queryClient.invalidateQueries({ queryKey: ['cms-orderable-targets', modelId, source, contextId] })
      } else setErrorMessage(t('collections.ordering.saveFailed'))
    }
    finally { setSaving(false) }
  }
  const page = snapshot?.items.length ?? 0
  const toggleSource = (key: string, checked: boolean) => setSourceDraft(current => checked ? [...new Set([...current, key])] : current.filter(item => item !== key))
  const saveSources = async () => {
    setSourceSaving(true); setErrorMessage(undefined)
    try { await client.configureOrderingSources(modelId, { enabled: sourceDraft, globalEnabled: globalEnabledDraft, expectedVersion: sourceSettingsVersion }); await queryClient.invalidateQueries({ queryKey: ['cms-ordering-sources', modelId] }) }
    catch { setErrorMessage(t('collections.ordering.settingsSaveFailed')) }
    finally { setSourceSaving(false) }
  }
  const changeMode = async (mode: 'global' | 'per-locale') => {
    if (!snapshot || modeSaving) return
    if (mode === 'global' && snapshot.mode === 'per-locale' && !await prompt(message => ({
      title: message('collections.ordering.mergeTitle'), description: message('collections.ordering.mergeDescription', { locale: mergeLocale || locale || '' }),
      confirmText: message('collections.ordering.merge'), cancelText: message('common.actions.cancel'), variant: 'danger',
    }))) return
    setModeSaving(true); setErrorMessage(undefined)
    try {
      const saved = await client.setOrderingMode(modelId, { source, contextId, ...(locale ? { locale } : {}), expectedVersion: snapshot.modeVersion,
        mode, ...(mode === 'global' && mergeLocale ? { referenceLocale: mergeLocale } : {}) })
      setVersion(saved.version); queryClient.setQueryData(['cms-orderable', modelId, source, contextId, locale, offset], saved)
      await queryClient.invalidateQueries({ queryKey: ['cms-orderable', modelId, source, contextId] })
    } catch { setErrorMessage(t('collections.ordering.saveFailed')) }
    finally { setModeSaving(false) }
  }
  return <FocusModal open onOpenChange={open => { void onClose(open) }}>
    <FocusModal.Content className="w-full sm:max-w-5xl" onCloseAutoFocus={restoreFocus}>
      <FocusModal.Header className="flex items-center justify-between gap-4">
        <div className="min-w-0"><FocusModal.Title asChild><Heading level="h2">{t('collections.ordering.organize', { collection: model })}</Heading></FocusModal.Title>
          {snapshot && <Text size="small" className="text-ui-fg-subtle">{source === 'global' ? t('collections.ordering.globalRanking') : `${sourceContext?.title ?? contextId} · ${t('collections.ordering.contextRanking')}`} · {snapshot.mode === 'global' ? t('hierarchy.sharedScope') : `${t('hierarchy.localizedScope')} ${locale ?? ''}`}</Text>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {hasHierarchy && <Button type="button" size="sm" variant="secondary" disabled={dirty || saving} onClick={onHierarchy}>{t('collections.ordering.hierarchyView')}</Button>}
          {localeOptions.length > 0 && <Select value={locale ?? ''} onValueChange={value => { if (!dirty) onLocaleChange(value) }}>
            <Select.Trigger aria-label={t('collections.ordering.locale')}><Select.Value /></Select.Trigger><Select.Content>
              {localeOptions.map(item => <Select.Item key={item.code} value={item.code}>{item.label}</Select.Item>)}
            </Select.Content>
          </Select>}
          {bootstrap?.administrator && <Button type="button" size="sm" variant="secondary" disabled={dirty || saving || sourceSaving} onClick={() => setSettingsOpen(!settingsOpen)}>{t('collections.ordering.settings')}</Button>}
        </div>
      </FocusModal.Header>
      <FocusModal.Body className="flex min-h-0 flex-row">
        <aside className="flex w-64 shrink-0 flex-col border-e border-ui-border-base">
          {bootstrap?.administrator && settingsOpen ? <>
            <div className="border-b border-ui-border-base p-3"><Text size="small" className="font-medium">{t('collections.ordering.settings')}</Text><Text size="small" className="text-ui-fg-subtle">{t('collections.ordering.sourceSettingsDescription')}</Text></div>
            <ScrollArea className="min-h-0 flex-1 p-3"><div className="space-y-3">
              <label className="flex cursor-pointer items-start gap-2 text-sm"><Checkbox checked={globalEnabledDraft} onCheckedChange={value => setGlobalEnabledDraft(value === true)} />
                <span><span className="block">{t('collections.ordering.enableGlobal')}</span><span className="block text-xs text-ui-fg-subtle">{t('collections.ordering.globalSettingDescription')}</span></span>
              </label>
              <Text size="small" className="font-medium">{t('collections.ordering.relationshipSources')}</Text>
              {sourceRows.map(item => <label key={item.key} className="flex cursor-pointer items-start gap-2 text-sm">
                <Checkbox checked={sourceDraft.includes(item.key)} onCheckedChange={value => toggleSource(item.key, value === true)} />
                <span className="min-w-0"><span className="block">{item.label}</span><span className="block text-xs text-ui-fg-subtle">{item.direction === 'member-to-context' ? `${model} · ${item.field}` : `${item.contextModel} · ${item.field}`}</span></span>
              </label>)}
              {!sourceRows.length && <Text size="small" className="text-ui-fg-subtle">{t('collections.ordering.noRelationshipSources')}</Text>}
            </div></ScrollArea>
            {errorMessage && <Text role="alert" size="small" className="px-3 py-2 text-ui-fg-error">{errorMessage}</Text>}
            <div className="border-t border-ui-border-base p-3"><Button type="button" size="sm" className="w-full" disabled={sourceSaving} loading={sourceSaving} onClick={() => void saveSources()}>{t('common.actions.saveChanges')}</Button></div>
          </> : <>
            <div className="border-b border-ui-border-base p-3">{sourceEnabled ? <Button type="button" variant={source === 'global' ? 'secondary' : "ghost"} className="w-full justify-start" disabled={dirty || saving} onClick={() => onSelectScope('global')}>{t('collections.ordering.globalRanking')}</Button>
              : <Text size="small" className="text-ui-fg-subtle">{t('collections.ordering.globalDisabled')}</Text>}</div>
            <ScrollArea className="min-h-0 flex-1 p-3"><div className="space-y-4">
              {sourceRows.filter(item => item.enabled).map(item => <section key={item.key} className="space-y-1">
                <Text size="small" className="font-medium">{item.label}</Text>
                <Input aria-label={t('collections.ordering.searchContexts')} placeholder={t('collections.ordering.searchContexts')} value={source === item.key ? contextSearch : ''}
                  onChange={event => { if (source !== item.key) onSelectScope(item.key); contextSearchChanged(event.target.value) }} disabled={dirty || saving} />
                {source === item.key && contextLoading ? <Text size="small" className="px-2 py-2 text-ui-fg-subtle">{t('common.status.loading')}</Text>
                  : source === item.key && contexts.map(context => <Button type="button" key={context.id} size="sm" variant={contextId === context.id ? 'secondary' : "ghost"} className="w-full justify-start truncate" disabled={dirty || saving}
                    onClick={() => onSelectScope(item.key, context.id)}>{context.title}</Button>)}
                {source === item.key && contextTotal > 0 && <div className="flex items-center justify-between gap-2 pt-1">
                  <Text size="small" className="text-ui-fg-subtle">{t('collections.ordering.contextRange', { start: contextOffset + (contexts.length ? 1 : 0), end: contextOffset + contexts.length, total: contextTotal })}</Text>
                  <div className="flex gap-1"><Button type="button" size="sm" variant="ghost" disabled={contextOffset === 0 || contextLoading || dirty} onClick={() => onContextPage(Math.max(0, contextOffset - 50))}>{t('collections.ordering.contextPrevious')}</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={contextOffset + contexts.length >= contextTotal || contextLoading || dirty} onClick={() => onContextPage(contextOffset + 50)}>{t('collections.ordering.contextNext')}</Button></div>
                </div>}
              </section>)}
            </div></ScrollArea>
          </>}
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {source === 'global' && !sourceEnabled ? <Text role="status" className="p-8">{t('collections.ordering.globalDisabled')}</Text>
          : source !== 'global' && !contextId ? <Text role="status" className="p-8">{t('collections.ordering.chooseContext')}</Text>
          : pending ? <Text role="status" className="p-8">{t('common.status.loading')}</Text>
          : error ? <ErrorPanel title={t('collections.unavailable.loadFailed')} error={error} retrying={false} retry={retry} />
            : snapshot ? <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ui-border-base px-5 py-3"><Text size="small">{t('collections.ordering.range', {
                start: snapshot.total ? offset + 1 : 0, end: offset + snapshot.items.length, total: snapshot.total })}</Text>
                <div className="flex flex-wrap items-center gap-2">
                  {bootstrap?.administrator && (snapshot.mode === 'global' ? <Button type="button" size="sm" variant="secondary" disabled={!locale || modeSaving || dirty} loading={modeSaving} onClick={() => void changeMode('per-locale')}>{t('collections.ordering.splitByLocale')}</Button>
                    : <><Select value={mergeLocale} onValueChange={setMergeLocale}><Select.Trigger aria-label={t('collections.ordering.mergeSource')}><Select.Value placeholder={t('collections.ordering.mergeSource')} /></Select.Trigger><Select.Content>
                      {bootstrap?.locales.map(item => <Select.Item key={item} value={item}>{item}</Select.Item>)}
                    </Select.Content></Select><Button type="button" size="sm" variant="secondary" disabled={!mergeLocale || modeSaving || dirty} loading={modeSaving} onClick={() => void changeMode('global')}>{t('collections.ordering.merge')}</Button></>)}
                  <Button type="button" size="sm" variant="secondary" disabled={offset === 0 || dirty || saving} onClick={() => onPage(Math.max(0, offset - PAGE_SIZE))}>{t('collections.ordering.previousPage')}</Button>
                  <Button type="button" size="sm" variant="secondary" disabled={offset + snapshot.items.length >= snapshot.total || dirty || saving} onClick={() => onPage(offset + PAGE_SIZE)}>{t('collections.ordering.nextPage')}</Button></div></div>
              <div className="grid gap-2 border-b border-ui-border-base p-3 sm:grid-cols-[minmax(12rem,1fr)_minmax(16rem,2fr)_auto_auto] sm:items-end">
                <Select value={moveDocumentId} onValueChange={setMoveDocumentId}>
                  <Select.Trigger aria-label={t('collections.ordering.moveDocument')}><Select.Value placeholder={t('collections.ordering.moveDocument')} /></Select.Trigger><Select.Content>
                    {snapshot.items.map(item => <Select.Item key={item.id} value={item.id}>{item.title ?? item.id}</Select.Item>)}
                  </Select.Content>
                </Select>
                <Input aria-label={t('collections.ordering.searchTarget')} placeholder={t('collections.ordering.searchTarget')} value={targetSearch} onChange={event => setTargetSearch(event.target.value)} disabled={dirty && !crossPlacement} />
                <Button type="button" size="sm" variant="secondary" disabled={!moveDocumentId || saving} onClick={() => setCrossPlacement({ id: moveDocumentId, edge: 'beginning' })}>{t('collections.ordering.moveBeginning')}</Button>
                <Button type="button" size="sm" variant="secondary" disabled={!moveDocumentId || saving} onClick={() => setCrossPlacement({ id: moveDocumentId, edge: 'end' })}>{t('collections.ordering.moveEnd')}</Button>
                {targetSearch.trim().length >= 2 && <div className="sm:col-span-4" role="list" aria-label={t('collections.ordering.searchTarget')}>
                  {targetsQuery.isPending ? <Text size="small" role="status">{t('common.status.loading')}</Text> : (targetsQuery.data?.items ?? []).filter(item => item.id !== moveDocumentId && !snapshot.items.some(current => current.id === item.id)).map(item => <div key={item.id} className="flex items-center justify-between gap-2 border-t border-ui-border-base py-2">
                    <Text size="small" className="truncate">{item.title ?? item.id}</Text><div className="flex gap-2">
                      <Button type="button" size="sm" variant="secondary" disabled={!moveDocumentId || saving} onClick={() => setCrossPlacement({ id: moveDocumentId, beforeId: item.id })}>{t('collections.ordering.moveBefore')}</Button>
                      <Button type="button" size="sm" variant="secondary" disabled={!moveDocumentId || saving} onClick={() => setCrossPlacement({ id: moveDocumentId, afterId: item.id })}>{t('collections.ordering.moveAfter')}</Button>
                    </div></div>)}
                  {!targetsQuery.isPending && !targetsQuery.data?.items.some(item => item.id !== moveDocumentId && !snapshot.items.some(current => current.id === item.id)) && <Text size="small" className="py-2 text-ui-fg-subtle">{t('collections.ordering.noCrossPageTargets')}</Text>}
                </div>}
                {crossPlacement && <Text size="small" className="sm:col-span-4" role="status">{t('collections.ordering.pendingCrossPageMove', { document: snapshot.items.find(item => item.id === crossPlacement.id)?.title ?? crossPlacement.id })}</Text>}
              </div>
              <ScrollArea className="min-h-0 flex-1"><HierarchyTree organizer allowDrag nodes={nodes} label={model}
                onMove={(id, placement) => setNodes(current => placeHierarchyNode(current, id, null, placement.rank))} /></ScrollArea>
              {errorMessage && <Text role="alert" size="small" className="px-5 py-2 text-ui-fg-error">{errorMessage}</Text>}
            </> : null}
        </div>
      </FocusModal.Body>
      <FocusModal.Footer><Button type="button" variant="secondary" onClick={() => void onClose(false)} disabled={saving}>{t('common.actions.cancel')}</Button>
        <Button type="button" onClick={() => void saveChanges()} disabled={!dirty || saving} loading={saving}>{t('common.actions.saveChanges')}</Button></FocusModal.Footer>
    </FocusModal.Content>
  </FocusModal>
}
