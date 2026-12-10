import { Icon } from '../../components/ui/icon.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, useBlocker, useNavigate, useRouter } from '@tanstack/react-router'
import { dashboardRoutes } from '../../core/navigation/dashboard-routes.js'
import { useBootstrap, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { allLocaleOption, resolveLocaleScope } from '../../core/workspace/locale-scope.js'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { Button } from '../../components/ui/button.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { ErrorPanel } from '../../components/dashboard-states.js'
import { LocaleLabel } from '../../components/locale-label.js'
import { icons } from '../../components/icons.js'
import { dashboardErrorMessage } from '../../i18n/errors.js'
import { useTranslation } from 'react-i18next'
import type { DashboardBootstrap, HierarchyNode, HierarchySnapshot } from '@aonida/runtime/dashboard-contract'
import { HierarchyTree, TreePicker } from './hierarchy-components.js'
import { isHierarchyDescendant, placeHierarchyNode } from './hierarchy-projection.js'
import { OrderableOrganizeRoute } from './orderable-organizer.js'

const organizeRouteApi = getRouteApi(dashboardRoutes.organize)

export function useCollectionHierarchy(model: string, locale: string | undefined, stage: 'draft' | 'published', enabled: boolean) {
  const client = useDashboardClient()
  const queryKey = ['dashboard', 'hierarchy', model, locale, stage] as const
  const query = useQuery({ queryKey, enabled, queryFn: ({ signal }) => client.hierarchy(model, { locale, stage }, signal) })
  return { query, queryKey }
}

export function HierarchyScope({ mode, locale, metadata }: {
  mode: HierarchySnapshot['mode']
  locale: string | undefined
  metadata: DashboardBootstrap['localeMetadata']
}) {
  const { t } = useTranslation('dashboard')
  return <span className="inline-flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
    {mode === 'global' ? <>
      <Icon icon={icons.localization.shared} />
      {t('hierarchy.sharedScope')}
    </> : <>
      {t('hierarchy.localizedScope')}
      {locale && <LocaleLabel locale={locale} metadata={metadata} />}
    </>}
  </span>
}

export function OrganizeRoute() {
  const { t } = useTranslation('dashboard')
  const router = useRouter()
  const navigate = useNavigate()
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const { model: id } = organizeRouteApi.useParams()
  const search = organizeRouteApi.useSearch()
  const { data } = useBootstrap()
  const model = data?.models.find(candidate => candidate.id === id)
  const { activeLocale, selection } = resolveLocaleScope(data, model, search.locale)
  const allLocales = model?.localization !== 'none' && selection === allLocaleOption
  const locale = allLocales ? allLocaleOption : activeLocale
  const { query, queryKey } = useCollectionHierarchy(id, locale, 'draft', model?.hierarchy === true && (model.localization === 'none' || Boolean(locale)))
  if (model?.orderable && (!model.hierarchy || search.view !== 'tree')) return <OrderableOrganizeRoute />
  if (!model?.hierarchy) return null

  const label = model.labels?.plural ?? model.label
  const dismiss = () => {
    const { pathname, state } = router.state.location
    const origin = state.collectionOrganizeFrom?.replace(/\/$/, '')
    if (origin && pathname.replace(/\/$/, '') === `${origin}/organize` && router.history.canGoBack()) {
      router.history.back()
      return
    }
    void navigate({ to: dashboardRoutes.model, params: { model: id }, search, replace: true, resetScroll: false })
  }
  const restoreFocus = (event: Event) => {
    if (!router.state.matches.some(match => match.routeId === dashboardRoutes.modelIndex && match.params.model === id)) return
    const trigger = document.getElementById('collection-organize-trigger')
    if (trigger) {
      event.preventDefault()
      trigger.focus({ preventScroll: true })
    }
  }
  const openDocument = (documentId: string) => {
    const { collectionNavigation } = router.state.location.state
    void navigate({ to: dashboardRoutes.document, params: { model: id, id: documentId }, search: { locale: selection, stage: 'draft' }, replace: true,
      state: { collectionNavigation: collectionNavigation?.model === id ? collectionNavigation
        : { model: id, search, originPage: search.page ?? 1, anchor: activeLocale } } })
  }
  const needsLocale = model.localization !== 'none' && !locale || allLocales && query.data?.mode === 'per-locale'
  if (!query.data || needsLocale) return <FocusModal open onOpenChange={open => { if (!open) dismiss() }}>
    <FocusModal.Content onCloseAutoFocus={restoreFocus}>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2">{t('hierarchy.organize', { collection: label })}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body>
        {needsLocale ? <FocusModal.Description className="p-6">{t('hierarchy.chooseLocale')}</FocusModal.Description>
          : query.isError ? <ErrorPanel title={t('collections.unavailable.loadFailed')} error={query.error} retrying={query.isFetching} retry={() => void query.refetch()} />
            : <FocusModal.Description role="status" className="p-6">{t('common.status.loading')}</FocusModal.Description>}
      </FocusModal.Body>
    </FocusModal.Content>
  </FocusModal>

  return <HierarchyOrganizer key={JSON.stringify([id, locale])} dismiss={dismiss} restoreFocus={restoreFocus} snapshot={query.data} label={label}
    hasOrderable={model.orderable === true} onRankings={() => void navigate({ to: dashboardRoutes.organize, params: { model: id }, search: { ...search, view: 'rankings' }, replace: true, resetScroll: false })}
    scope={<HierarchyScope mode={query.data.mode} locale={allLocales ? undefined : locale} metadata={data?.localeMetadata} />}
    onOpenDocument={openDocument} save={async input => {
      const snapshot = await client.saveHierarchy(id, { ...input, ...(locale ? { locale } : {}) })
      queryClient.setQueryData(queryKey, snapshot)
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', id] })
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', id] })
      return snapshot
    }} />
}

function HierarchyOrganizer({ dismiss, restoreFocus, snapshot, save, label, scope, onOpenDocument, hasOrderable, onRankings }: {
  dismiss(): void
  restoreFocus(event: Event): void
  snapshot: HierarchySnapshot
  save(input: { expectedVersion: number; placements: readonly { id: string; parentId: string | null; rank: number }[] }): Promise<HierarchySnapshot>
  label: string
  scope: ReactNode
  onOpenDocument(id: string): void
  hasOrderable: boolean
  onRankings(): void
}) {
  const { t } = useTranslation('dashboard')
  const prompt = useDashboardPrompt()
  const [baseline, setBaseline] = useState(snapshot.nodes)
  const [baselineVersion, setBaselineVersion] = useState(snapshot.version)
  const [nodes, setNodes] = useState(snapshot.nodes)
  const [error, setError] = useState<string>()
  const [conflicts, setConflicts] = useState<ReadonlySet<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [moved, setMoved] = useState<ReadonlySet<string>>(new Set())
  const [movingId, setMovingId] = useState<string>()
  const inFlight = useRef(false)
  const committed = useRef(false)
  const confirmingLeave = useRef(false)
  const changed = useMemo(() => changedNodes(baseline, nodes, moved), [baseline, nodes, moved])
  const dirty = changed.size > 0

  useEffect(() => {
    if (dirty || saving) return
    setBaseline(snapshot.nodes)
    setNodes(snapshot.nodes)
    setBaselineVersion(snapshot.version)
  }, [dirty, saving, snapshot])

  useBlocker({
    shouldBlockFn: async ({ current, next }) => {
      if (current.pathname === next.pathname && current.search.locale === next.search.locale && current.search.stage === next.search.stage && current.search.view === next.search.view) return false
      if (inFlight.current || confirmingLeave.current) return true
      if (!dirty || committed.current) return false
      confirmingLeave.current = true
      try {
        return !await prompt(t => ({ title: t('hierarchy.discardTitle'), description: t('hierarchy.discardDescription'), confirmText: t('common.actions.discard'), confirmIcon: icons.action.discard, cancelText: t('common.actions.cancel'), variant: 'danger' }))
      } finally { confirmingLeave.current = false }
    },
    enableBeforeUnload: () => inFlight.current || dirty && !committed.current,
  })
  const place = (id: string, parentId: string | null, rank: number) => {
    if (inFlight.current) return
    const node = nodes.find(node => node.id === id)
    if (!node) return
    if (node.parentId === parentId) {
      const currentRank = nodes.filter(sibling => sibling.parentId === parentId && precedes(sibling, node)).length
      if (currentRank === rank) return
    }
    committed.current = false
    setNodes(current => placeHierarchyNode(current, id, parentId, rank))
    setMoved(current => new Set([...current, id]))
    setConflicts(new Set())
    setError(undefined)
  }
  const persist = async () => {
    if (!dirty || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setError(undefined)
    try {
      const saved = await save({ expectedVersion: baselineVersion, placements: nodes.map(({ id, parentId, rank }) => ({ id, parentId, rank })) })
      setNodes(saved.nodes)
      setBaseline(saved.nodes)
      setBaselineVersion(saved.version)
      setConflicts(new Set())
      setMoved(new Set())
      committed.current = true
      inFlight.current = false
      dismiss()
    } catch (reason) {
      const params = reason && typeof reason === 'object' && 'params' in reason ? (reason as { params?: Record<string, unknown> }).params : undefined
      const ids = typeof params?.documentIds === 'string' ? params.documentIds.split(',').filter(Boolean) : []
      setConflicts(new Set(ids))
      setError(dashboardErrorMessage(t, reason))
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return <FocusModal open onOpenChange={next => { if (!next) dismiss() }}>
    <FocusModal.Content onCloseAutoFocus={restoreFocus}>
      <FocusModal.Header>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <FocusModal.Title asChild><Heading level="h2">{t('hierarchy.organize', { collection: label })}</Heading></FocusModal.Title>
          <div className="flex items-center gap-2">{scope}
            {hasOrderable && <Button size="sm" variant="outline" disabled={saving} onClick={onRankings}>{t('collections.ordering.rankingsView')}</Button>}
          </div>
        </div>
      </FocusModal.Header>
      <FocusModal.Body scrollArea={false} className="flex flex-col overflow-hidden">
        {error && <Text role="alert" size="small" className="shrink-0 border-b border-destructive/30 bg-destructive/10 px-4 py-2">{error}</Text>}
        <HierarchyTree organizer nodes={nodes} label={label} onOpen={onOpenDocument} onMove={(id, placement) => place(id, placement.parentId, placement.rank)} onMoveTo={setMovingId} changedIds={changed} conflictIds={conflicts} allowDrag />
      </FocusModal.Body>
      <FocusModal.Footer><Button type="button" variant="secondary" onClick={dismiss} disabled={saving}>{t('common.actions.cancel')}</Button><Button type="button" onClick={() => void persist()} loading={saving} disabled={!dirty}><Icon icon={icons.action.save} />{t('common.actions.saveChanges')}</Button></FocusModal.Footer>
    </FocusModal.Content>
    {movingId && <TreePicker open onOpenChange={next => { if (!next) setMovingId(undefined) }} label={t('hierarchy.chooseParent')} allowRoot
      nodes={nodes.filter(node => node.id !== movingId && !isHierarchyDescendant(nodes, node.id, movingId))}
      value={nodes.flatMap(node => node.id === movingId && node.parentId ? [node.parentId] : [])}
      onChange={ids => {
        const parentId = ids[0] ?? null
        if (nodes.find(node => node.id === movingId)?.parentId !== parentId) {
          place(movingId, parentId, nodes.filter(node => node.parentId === parentId).length)
        }
      }} />}
  </FocusModal>
}

function changedNodes(before: readonly HierarchyNode[], after: readonly HierarchyNode[], moved: ReadonlySet<string>): ReadonlySet<string> {
  const prior = new Map(before.map(node => [node.id, node]))
  const current = new Map(after.map(node => [node.id, node]))
  const changed = new Set<string>()
  for (const id of moved) {
    const old = prior.get(id)
    const next = current.get(id)
    if (!old || !next) continue
    if (old.parentId !== next.parentId) {
      changed.add(id)
      continue
    }
    const reordered = before.some(sibling => {
      if (sibling.id === id || sibling.parentId !== old.parentId) return false
      const updated = current.get(sibling.id)
      return updated?.parentId === next.parentId && precedes(sibling, old) !== precedes(updated, next)
    })
    if (reordered) changed.add(id)
  }
  return changed
}

function precedes(left: HierarchyNode, right: HierarchyNode): boolean {
  return (left.rank - right.rank || left.id.localeCompare(right.id)) < 0
}
