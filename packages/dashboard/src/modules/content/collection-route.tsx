import { dashboardRoutes } from '../../core/navigation/dashboard-routes.js'
import { isUnavailableResource, modelInPerspective } from '../../core/workspace/workspace-access.js'
import { usePageActions, WorkspaceMenuActions, WorkspaceMenuItems } from '../../components/workspace-menu-actions.js'
import { SpreadsheetCell, useSpreadsheet } from './spreadsheet-editing.js'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useNavigate, useParams, useRouter, useRouterState, useSearch } from '@tanstack/react-router'
import { IconMenu2 as BarsThree } from '@tabler/icons-react'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { SearchInput } from '../../components/ui/search-input.js'
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Popover } from "../../components/ui/popover.js"
import { Select } from "../../components/ui/select.js"
import { Tooltip } from "../../components/ui/tooltip.js"
import { ToggleGroup, ToggleGroupItem } from '../../components/ui/toggle-group.js'
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { DataTable } from '../../components/data-table.js'
import { createDataTableColumnHelper } from '../../components/data-table.js'
import { useDataTable } from '../../components/data-table.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import { FocusModal } from '../../components/ui/focus-modal.js'
import type { DataTableFilter } from '../../components/data-table.js'
import type { DataTableFilteringState } from '../../components/data-table.js'
import type { TranslationFilter } from '@aonida/backend/browser'
import type { CollectionNavigation, SearchState } from '../../core/api/dashboard-queries.js'
import { CollectionOperations, collectionEditable } from './collection-editing.js'
import { canFilterCollectionField, canSortCollectionField, collectionBatchLimit, collectionSortFields, isCollectionFilterValue, readNumericCollectionFilter, replaceableText, supportsTrash } from '@aonida/backend/dashboard-contract'
import type { CollectionChange, CollectionChangeRecord } from '@aonida/backend/dashboard-contract'
import { legacySavedViewKey, SavedViews } from './saved-views.js'
import { useWorkspacePreferences } from '../../core/workspace/workspace-preferences.js'
import { useDashboardLayout } from '../../core/layout/use-dashboard-layout.js'
import { DocumentStatus, getDocumentTitle, PageHeading } from './editorial-components.js'
import { CollectionLayout, CollectionSkeleton, CollectionToolbar } from './collection-surface.js'
import { TableSelectionCommandBar } from './selection-command-bar.js'
import { ContextActions } from '../../components/context-actions.js'
import { collectionOptions, collectionTranslation, refreshEditorialFeed, refreshWorkspaceSearch } from '../../core/api/dashboard-queries.js'
import type { ReactNode } from 'react'
import type { DashboardBootstrap, DashboardDocument, DashboardField, DashboardFindResult, DashboardModel } from '@aonida/backend/dashboard-contract'
import { allLocaleOption, resolveLocaleScope } from '../../core/workspace/locale-scope.js'
import { HierarchyTree } from './hierarchy-components.js'
import { HierarchyOrganizer } from './hierarchy-organizer.js'
import { HierarchySettings } from './hierarchy-settings.js'
import { creationTitle, displayValue, formatDate, humanize } from '../../components/dashboard-format.js'
import { ErrorPanel, InlineError, NotFound } from '../../components/dashboard-states.js'
import { useBootstrap, useDashboardClient } from '../../core/api/dashboard-queries.js'
import { LocaleLabel, localeName } from '../../components/locale-label.js'
import { Page } from '../../layouts/page.js'
import { useTranslation } from 'react-i18next'
import { DashboardMessageError, message, messageText } from '../../i18n/errors.js'
import { asUsage } from '../media/media-preview.js'
type UI = ReactNode

const collectionToolbarLayout = {
  id: 'content.collection.toolbar',
  zones: [{ id: 'main' }],
  entries: [
    { id: 'views', zone: 'main', required: true },
    { id: 'columns', zone: 'main', required: true },
  ],
} as const

export function translationFilter(value: unknown): TranslationFilter | undefined {
  return value === 'missing' || value === 'exists' || value === 'published' || value === 'unpublished' ? value : undefined
}

export function CollectionRoute(): UI {
  const { t, i18n } = useTranslation('dashboard')
  const router = useRouter()
  const queryClient = useQueryClient()
  const location = useRouterState({ select: state => state.location })
  const dashboardClient = useDashboardClient()
  const { model: id } = useParams({ from: dashboardRoutes.model })
  const search = useSearch({ from: dashboardRoutes.model })
  const navigate = useNavigate({ from: dashboardRoutes.model })
  const bootstrap = useBootstrap()
  const model = bootstrap.data?.models.find(candidate => candidate.id === id)
  const { activeLocale: locale, selection } = resolveLocaleScope(bootstrap.data, model, search.locale)
  const stage = search.stage ?? 'draft'
  const allLocales = model?.localization !== 'none' && selection === allLocaleOption
  const listSearch = model?.publishing && stage === 'draft' ? search : { ...search, publication: undefined }
  const translation = collectionTranslation(model, search.translation)
  const collectionNavigation: CollectionNavigation = { model: id, search: { ...listSearch, locale: selection, stage, translation },
    originIndex: location.state.__TSR_index, originPage: search.page ?? 1, anchor: locale }
  const creating = useRouterState({ select: state => state.matches.some(match => match.routeId === dashboardRoutes.create) })
  const query = useQuery({ ...collectionOptions(dashboardClient, id, listSearch, locale, allLocales, translation),
    enabled: Boolean(model && !model.singleton && modelInPerspective(model, stage) && (model.localization === 'none' || locale)),
    placeholderData: (previous: DashboardFindResult | undefined, previousQuery) => previousQuery?.queryKey[2] === id &&
      previousQuery?.queryKey[3] === locale && previousQuery?.queryKey[4] === stage && previousQuery?.queryKey[9] === allLocales ? previous : undefined,
  })
  const actor = bootstrap.data?.recoveryIdentity
  const storageScope = actor ? JSON.stringify([dashboardClient.recoveryEndpoint, actor]) : undefined
  const tableScope = JSON.stringify([storageScope, id, selection, locale, stage])
  const lastResult = useRef<{ scope: string; data: DashboardFindResult } | undefined>(undefined)
  useEffect(() => {
    if (query.data && !query.isPlaceholderData) lastResult.current = { scope: tableScope, data: query.data }
  }, [query.data, query.isPlaceholderData, tableScope])
  // Keep the open sheet and its save queue mounted when a page request fails.
  const unavailable = isUnavailableResource(query.error)
  const holdRows = query.isError && lastResult.current?.scope === tableScope
  const result = unavailable ? undefined : query.data ?? (holdRows ? lastResult.current?.data : undefined)
  const lastPage = query.data && !query.isPlaceholderData ? Math.max(1, query.data.totalPages) : undefined
  useEffect(() => {
    if (creating || lastPage === undefined || (search.page ?? 1) <= lastPage) return
    void navigate({ search: { ...search, page: lastPage }, replace: true, resetScroll: false })
  }, [creating, lastPage, navigate, search.page])
  if (!model) return <NotFound title={t('collections.unavailable.modelNotFound')} detail={t('collections.unavailable.modelNotRegistered', { model: id })} />
  if (model.singleton) return <NotFound title={t('collections.unavailable.singletonTitle')} detail={t('collections.unavailable.singletonDetail')} />
  if (!modelInPerspective(model, stage)) return <NotFound title={t('errors.publishingDisabled')} detail={t('errors.readOnly')} />
  const writable = stage === 'draft' && model.publishing && bootstrap.data?.mutationsAllowed === true
  const setSearch = (patch: Partial<SearchState>) => void navigate({ search: (old: SearchState) => ({ ...old, ...patch, page: patch.page ?? 1 }) })
  const savedViewKey = actor ? legacySavedViewKey(dashboardClient.recoveryEndpoint, actor, model.id) : undefined
  const selectionKey = JSON.stringify([storageScope, id, selection, locale, stage, search.q ?? '', translation, listSearch.publication,
    Object.entries(search.filters ?? {}).sort(([a], [b]) => a.localeCompare(b))])
  const refresh = (ids: readonly string[]) => {
    void refreshEditorialFeed(queryClient)
    const list = queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', id] })
    for (const docId of ids) {
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', id, docId] })
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'translations', id, docId] })
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'revisions', id, docId] })
    }
    return list
  }
  const openDocument = (docId: string) => void navigate({ to: dashboardRoutes.document, params: { model: id, id: docId },
    search: { locale: selection, stage }, state: { collectionNavigation } })
  const resolveMatching = async (signal: AbortSignal) => {
    const page = await dashboardClient.listDocuments(id, { locale, stage, allLocales, limit: collectionBatchLimit, page: 1, view: 'selection',
      search: search.q, sort: search.sort, filters: search.filters, publication: stage === 'draft' ? listSearch.publication : undefined, ...(translation ? { translation } : {}) }, signal)
    if (page.totalDocs > collectionBatchLimit || page.docs.length !== page.totalDocs) throw new DashboardMessageError(message('collections.unavailable.retryQueryLimit', { limit: collectionBatchLimit }))
    return page.docs.map(item => item.id)
  }
  const collectionLabel = model.labels?.plural ?? model.label
  const createAction = stage === 'draft' && bootstrap.data?.mutationsAllowed === true && <Button id="collection-create-trigger" type="button" size="sm" onClick={() => {
    if (router.history.location.href !== router.state.location.publicHref || creating) return
    void navigate({ to: dashboardRoutes.create, params: { model: id }, search, resetScroll: false,
      state: { collectionCreateFrom: router.state.location.pathname, collectionNavigation } })
  }} disabled={model.localization !== 'none' && !locale}>{creationTitle(model, t)}</Button>
  const createChild = (parentId: string) => {
    if (stage !== 'draft' || bootstrap.data?.mutationsAllowed !== true || model.localization !== 'none' && !locale || creating) return
    void navigate({ to: dashboardRoutes.create, params: { model: id }, search: { ...search, parent: parentId }, resetScroll: false,
      state: { collectionCreateFrom: router.state.location.pathname, collectionNavigation } })
  }
  const listError = query.isError && (result
    ? <InlineError error={message('collections.unavailable.refreshFailed')} retrying={query.isFetching} retry={() => void query.refetch()} detail={query.error} />
    : <ErrorPanel title={t('collections.unavailable.loadFailed')} error={query.error} retrying={query.isFetching} retry={() => void query.refetch()} />)
  return <Page>
    {model.localization !== 'none' && !locale
      ? <CollectionLayout heading={<PageHeading title={collectionLabel} subtitle={model.description} actions={createAction} />}>
        <Text role="status" size="small" className="px-6 py-10 text-center text-muted-foreground">{t('localization.chooseModelLocale')}</Text>
      </CollectionLayout>
      : !result
      ? <CollectionLayout heading={<PageHeading title={collectionLabel} subtitle={model.description} actions={createAction} />}>
        {query.isError ? <>
          {listError}
          {(search.q || search.filters || search.publication || search.translation || search.sort) && <div className="px-6 py-3">
            <Button size="sm" variant="secondary" onClick={() => setSearch({ q: undefined, filters: undefined, publication: undefined, translation: undefined, sort: undefined })}>
              {t('collections.filters.reset')}
            </Button>
          </div>}
        </> : <CollectionSkeleton />}
      </CollectionLayout>
      : <CollectionTable key={tableScope}
        selectionKey={selectionKey} persistSelection={Boolean(storageScope && writable)} allLocales={allLocales} model={model}
        locale={locale} stage={stage} writable={writable} mutationsAllowed={bootstrap.data?.mutationsAllowed === true} result={result} page={search.page ?? 1} sort={search.sort ?? '-updatedAt'}
        query={search.q ?? ''} filters={search.filters ?? {}} refreshing={query.isPlaceholderData} updating={query.isFetching} listError={listError} staleRows={!query.data}
        searchState={{ ...listSearch, translation }} navigation={collectionNavigation} locales={model.effectiveLocales ?? bootstrap.data?.locales ?? []}
        localeMetadata={bootstrap.data?.localeMetadata} resolveMatching={resolveMatching}
        refresh={refresh} openDocument={openDocument} storageScope={storageScope} savedViewKey={savedViewKey}
        workspaceIdentity={bootstrap.data?.workspaceIdentity} actorIdentity={bootstrap.data?.recoveryIdentity}
        selectedView={search.savedView ?? ''} createAction={createAction} creating={creating}
        createChild={createChild}
        onViewChange={view => void navigate({ search: (old: SearchState) => ({ ...old, view }), resetScroll: false })}
        onPage={page => setSearch({ page })} onSearch={q => setSearch({ q: q || undefined })}
        onSort={sort => setSearch({ sort })} onQueryChange={setSearch} />}

    <Outlet />
  </Page>
}

const selectionStorageKey = 'tbd-collection-selection'
function readSelection(identity: string): { ids: Record<string, boolean>; all: boolean } {
  try {
    const record = JSON.parse(sessionStorage.getItem(selectionStorageKey) ?? '{}')[identity]
    if (record && typeof record.at === 'number' && Date.now() - record.at < 30 * 60_000 && Array.isArray(record.ids)) {
      const ids = Object.fromEntries(record.ids.slice(0, collectionBatchLimit).filter((id: unknown) => typeof id === 'string' && /^doc_[0-9a-hjkmnp-tv-z]{26}$/.test(id)).map((id: string) => [id, true]))
      return { ids, all: record.all === true && Object.keys(ids).length > 0 }
    }
  } catch { /* The browser may have disabled session storage. */ }
  return { ids: {}, all: false }
}

const CollectionCells = createContext<{
  field(document: DashboardDocument, field: DashboardField | undefined, title: boolean): UI
  translations(document: DashboardDocument): UI
  status(document: DashboardDocument): UI
  order(document: DashboardDocument): UI
} | null>(null)

function CollectionCell({ document, field, title = false, thumbnail }: {
  document: DashboardDocument; field: DashboardField | undefined; title?: boolean; thumbnail?: string | undefined
}) {
  const content = useContext(CollectionCells)?.field(document, field, title)
  return thumbnail ? <div className="flex items-center gap-3">
    <CollectionThumbnail value={document[thumbnail]} />
    {content}
  </div> : content
}
function CollectionThumbnail({ value, standalone = false }: { value: unknown; standalone?: boolean }) {
  const client = useDashboardClient()
  const usage = asUsage(value)
  const source = usage?.poster ?? usage
  return <DataTable.Thumbnail src={source ? client.assetThumbnailURL(source.model, source.assetId) : undefined}
    alt={standalone ? usage?.alt ?? '' : ''} />
}
function TranslationCell({ document }: { document: DashboardDocument }) { return useContext(CollectionCells)?.translations(document) }
function PublicationCell({ document }: { document: DashboardDocument }) { return useContext(CollectionCells)?.status(document) }
function OrderCell({ document }: { document: DashboardDocument }) { return useContext(CollectionCells)?.order(document) }

function CollectionColumnsMenu({ columns, visibility, order, onVisibility, onOrder, onRestoreDefaults }: {
  columns: readonly { readonly id: string; readonly label: string; readonly hideable: boolean }[]
  visibility: Readonly<Record<string, boolean>>
  order: readonly string[]
  onVisibility(id: string, visible: boolean): void
  onOrder(order: readonly string[]): void
  onRestoreDefaults(): void
}) {
  const { t } = useTranslation('dashboard')
  const move = (id: string, offset: -1 | 1) => {
    const current = [...order]
    const index = current.indexOf(id)
    const destination = index + offset
    if (index < 0 || destination < 0 || destination >= current.length) return
    ;[current[index], current[destination]] = [current[destination]!, current[index]!]
    onOrder(current)
  }
  return <DropdownMenu>
    <Tooltip content={t('collections.columns.configure')}>
      <DropdownMenu.Trigger asChild>
        <Button type="button" size="sm" variant="ghost">
          <icons.action.configure aria-hidden="true" />
          {t('navigation.settings')}
        </Button>
      </DropdownMenu.Trigger>
    </Tooltip>
    <DropdownMenu.Content align="end" className="max-h-[var(--available-height)] overflow-y-auto p-1.5 [&_[role^=menuitem]]:min-h-9">
      <DropdownMenu.Group>
        <DropdownMenu.Label className="px-2 py-1 text-muted-foreground">{t('collections.columns.show')}</DropdownMenu.Label>
        {columns.map(column => <DropdownMenu.CheckboxItem key={column.id} checked={visibility[column.id] !== false}
          disabled={!column.hideable} onCheckedChange={checked => onVisibility(column.id, checked === true)}>
          <span className="max-w-56 truncate">{column.label}</span>
        </DropdownMenu.CheckboxItem>)}
      </DropdownMenu.Group>
      <DropdownMenu.Separator />
      <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger>{t('collections.columns.reorder')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className="max-h-[var(--available-height)] overflow-y-auto p-1.5 [&_[role^=menuitem]]:min-h-9">
          {order.map((id, index) => {
            const column = columns.find(item => item.id === id)
            if (!column) return null
            return <DropdownMenu.SubMenu key={id}>
              <DropdownMenu.SubMenuTrigger><span className="max-w-48 truncate">{column.label}</span></DropdownMenu.SubMenuTrigger>
              <DropdownMenu.SubMenuContent className="p-1.5 [&_[role^=menuitem]]:min-h-9">
                <DropdownMenu.Item disabled={index === 0} onSelect={() => move(id, -1)}>
                  <icons.control.up className="me-2 shrink-0" aria-hidden="true" />{t('collections.columns.moveUp', { column: column.label })}
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={index === order.length - 1} onSelect={() => move(id, 1)}>
                  <icons.control.down className="me-2 shrink-0" aria-hidden="true" />{t('collections.columns.moveDown', { column: column.label })}
                </DropdownMenu.Item>
              </DropdownMenu.SubMenuContent>
            </DropdownMenu.SubMenu>
          })}
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>
      <DropdownMenu.Separator />
      <DropdownMenu.Item onSelect={onRestoreDefaults}>{t('collections.columns.restoreDefaults')}</DropdownMenu.Item>
    </DropdownMenu.Content>
  </DropdownMenu>
}

function CollectionTable({ allLocales, model, locale, stage, writable, mutationsAllowed, result, page, sort, query, filters, refreshing, updating, listError, staleRows, storageScope, savedViewKey, selectedView, workspaceIdentity, actorIdentity, onPage, onSearch, onSort, createAction, createChild, creating, onViewChange,
  selectionKey, persistSelection, searchState, navigation, locales, localeMetadata, resolveMatching, refresh, openDocument, onQueryChange }: {
  model: DashboardModel; locale?: string | undefined; allLocales: boolean; stage: 'draft' | 'published'; writable: boolean; mutationsAllowed: boolean
  result: DashboardFindResult; page: number; sort: string; query: string; filters: Readonly<Record<string, string>>
  refreshing: boolean; updating: boolean; listError: UI; staleRows: boolean; storageScope?: string | undefined; savedViewKey?: string | undefined; selectedView: string; workspaceIdentity?: string | undefined; actorIdentity?: string | undefined; createAction: UI; creating: boolean
  createChild(id: string): void
  onPage(page: number): void; onSearch(query: string): void; onSort(sort: string): void
  onViewChange(view: SearchState['view']): void
  selectionKey: string; persistSelection: boolean; searchState: SearchState; navigation: CollectionNavigation; locales: readonly string[]
  localeMetadata: DashboardBootstrap['localeMetadata']
  resolveMatching(signal: AbortSignal): Promise<string[]>; refresh(ids: readonly string[]): Promise<void>; openDocument(id: string): void; onQueryChange(patch: Partial<SearchState>): void
}): UI {
  const { t, i18n } = useTranslation('dashboard')
  const collectionLayout = useDashboardLayout(collectionToolbarLayout, workspaceIdentity, actorIdentity,
  entry => t(entry.id === 'views' ? 'collections.views.title' : 'collections.columns.configure'))
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const hierarchyView = model.hierarchy === true && searchState.view === 'tree'
  const [treeSearch, setTreeSearch] = useState('')
  const [organizing, setOrganizing] = useState(false)
  const [hierarchySettings, setHierarchySettings] = useState(false)
  const hierarchyQuery = useQuery({
    queryKey: ['dashboard', 'hierarchy', model.id, allLocales ? 'all' : locale, stage],
    enabled: model.hierarchy === true,
    queryFn: ({ signal }) => client.hierarchy(model.id, { locale: allLocales ? 'all' : locale, stage }, signal),
  })
  const hierarchy = hierarchyQuery.data
  const needsHierarchyLocale = allLocales && hierarchy?.mode === 'per-locale'
  const canManageHierarchy = model.hierarchy && mutationsAllowed
  const canOrganize = canManageHierarchy && stage === 'draft'
  const hierarchyScope = hierarchy && <span className="inline-flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
    {hierarchy.mode === 'global' ? <>
      <icons.localization.shared className="size-4 shrink-0" aria-hidden="true" />
      {t('hierarchy.sharedScope')}
    </> : <>
      {t('hierarchy.localizedScope')}
      {!allLocales && locale && <LocaleLabel locale={locale} metadata={localeMetadata} />}
    </>}
  </span>
  const remembered = useMemo<ReturnType<typeof readSelection>>(() => persistSelection ? readSelection(selectionKey) : { ids: {}, all: false }, [selectionKey, persistSelection])
  const [selectionState, setSelectionState] = useState(() => ({ key: selectionKey, ...remembered }))
  const { ids: selection, all: allMatching } = selectionState.key === selectionKey ? selectionState : remembered
  const setSelection = (update: Record<string, boolean> | ((ids: Record<string, boolean>) => Record<string, boolean>), all = false) => {
    setSelectionState(previous => ({ key: selectionKey,
      ids: typeof update === 'function' ? update(previous.key === selectionKey ? previous.ids : remembered.ids) : update, all }))
  }
  const [requestPending, setRequestPending] = useState(false)
  const matchingRequest = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => matchingRequest.current?.abort(), [selectionKey, creating])
  const [editing, setEditing] = useState(false)
  const [cellLocale, setCellLocale] = useState('')
  const spreadsheetTitle = useRef<HTMLParagraphElement>(null)
  const actionsTrigger = useRef<HTMLButtonElement>(null)
  const restoreFocus = () => actionsTrigger.current?.focus()
  const sheet = useSpreadsheet({ model, client, open: editing, onClose: () => setEditing(false), refresh })
  const [operation, setOperation] = useState<{ mode: 'bulk' | 'replace'; initialKind?: 'trash'; scope: 'selection' | 'matching'; ids: readonly string[] }>()
  const [contextRowId, setContextRowId] = useState<string>()
  const [notice, setNotice] = useState<unknown>()
  const [dragged, setDragged] = useState<string>()
  const orderPending = useRef(false)
  const selectedIds = Object.keys(selection).filter(id => selection[id])
  useEffect(() => {
    if (!persistSelection) return
    try {
      const now = Date.now()
      const current = JSON.parse(sessionStorage.getItem(selectionStorageKey) ?? '{}') as Record<string, { at: number; ids: string[]; all?: boolean }>
      const recent = Object.entries(current).filter(([identity, value]) => identity !== selectionKey && value && now - value.at < 30 * 60_000)
        .sort(([, a], [, b]) => b.at - a.at).slice(0, 9)
      sessionStorage.setItem(selectionStorageKey, JSON.stringify(Object.fromEntries([...recent, [selectionKey, { at: now, ids: Object.keys(selection).filter(id => selection[id]), all: allMatching }]])))
    } catch { /* Selection remains available in the active table. */ }
  }, [selectionKey, selection, allMatching, persistSelection])
  const changeSelection = (next: Record<string, boolean>) => {
    if (Object.values(next).filter(Boolean).length > collectionBatchLimit) { setNotice(message('collections.unavailable.selectionLimit', { limit: collectionBatchLimit })); return }
    if (refreshing || staleRows || listError || matchingRequest.current || creating || editing || operation) return
    setNotice(undefined); setSelection(Object.fromEntries(Object.keys(next).filter(id => next[id]).map(id => [id, true])))
  }
  const openMatching = async (mode: 'select' | 'replace') => {
    if (matchingRequest.current || requestPending || refreshing) return
    const request = new AbortController()
    matchingRequest.current = request
    setRequestPending(true); setNotice(undefined)
    try {
      const ids = await resolveMatching(request.signal)
      if (request.signal.aborted) return
      if (!ids.length) { setNotice(message('collections.unavailable.noMatches')); return }
      if (mode === 'select' && (ids.length !== result.totalDocs || result.docs.some(row => !ids.includes(row.id)))) {
        setNotice(message('collections.unavailable.matchCountChanged'))
        void refresh([])
        return
      }
      if (mode === 'replace') setOperation({ mode, ids, scope: 'matching' })
      else setSelection(Object.fromEntries(ids.map(id => [id, true])), true)
    } catch (error) {
      if (!request.signal.aborted) setNotice(error instanceof Error ? error : message('collections.unavailable.resolveFailed'))
    } finally { matchingRequest.current = null; setRequestPending(false) }
  }
  const finish = (records: readonly CollectionChangeRecord[], change: CollectionChange) => {
    const resolved = new Set(records.filter(record => ['completed', 'unchanged', 'unknown'].includes(record.status)).map(record => record.id))
    if (resolved.size) setSelection(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !resolved.has(id))))
    const affected = records.filter(record => ['completed', 'unknown', 'conflict'].includes(record.status)).map(record => record.id)
    if (affected.length) void refresh(affected)
    if (affected.length) {
      void refreshWorkspaceSearch(queryClient)
      if (change.kind === 'trash') void queryClient.invalidateQueries({ queryKey: ['dashboard', 'trash'] })
      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'content-health', model.id] })
      if ('field' in change) {
        for (const id of affected) void queryClient.invalidateQueries({ queryKey: ['dashboard', 'integrity', model.id, id] })
      } else void queryClient.invalidateQueries({ queryKey: ['dashboard', 'integrity'] })
    }
  }
  const manual = Boolean(model.manualOrderField && sort === model.manualOrderField)
  const orderScope = manual && writable && !staleRows && !listError && !query && !Object.keys(filters).length && !searchState.translation && !searchState.publication
    && (model.localization === 'none' || allLocales) && result.page === 1 && result.totalDocs === result.docs.length && !refreshing
  const ranks = orderScope && model.manualOrderField ? result.docs.map(row => row[model.manualOrderField!]) : []
  const ranksReady = ranks.every(rank => typeof rank === 'number' && Number.isFinite(rank)) && new Set(ranks).size === ranks.length
  const canOrder = orderScope && ranksReady
  const move = async (first: DashboardDocument, second: DashboardDocument | undefined) => {
    if (!canOrder || orderPending.current || !second || first.version === undefined || second.version === undefined) return
    orderPending.current = true; setRequestPending(true); setNotice(undefined)
    try { await client.reorderCollection(model.id, first.id, second.id, first.version, second.version, locale); await refresh([first.id, second.id]) }
    catch (error) {
      setNotice(error instanceof Error ? error : message('collections.ordering.failed'))
      await refresh([first.id, second.id])
    }
    finally { orderPending.current = false; setRequestPending(false) }
  }
  const titleField = model.titleField ?? 'id'
  const configuredColumns = useMemo(() => new Map((model.admin?.columns ?? []).map(column => [column.field, column])), [model.admin?.columns])
  const fields = useMemo(() => {
    const available = model.fields.filter(field => !field.admin?.condition)
    const scalar = available.filter(field =>
      ['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime'].includes(field.type))
    const media = available.filter(field => field.type === 'assetUsage')
    const eligible = [...scalar, ...media]
    const configured = (model.admin?.columns ?? []).flatMap(column => {
      const field = eligible.find(candidate => candidate.name === column.field)
      return field ? [field] : []
    })
    const configuredNames = new Set(configured.map(field => field.name))
    const ordered = [...configured, ...eligible.filter(field => !configuredNames.has(field.name))]
    return ordered.filter(field => field.name !== titleField).slice(0, 64)
  }, [model, titleField])
  const columnIds = useMemo(() => [...new Set([titleField, ...fields.map(field => field.name),
    ...(model.localization !== 'none' ? ['translations'] : []), ...(model.publishing && !allLocales ? ['publication-status'] : []), 'updatedAt'])],
    [allLocales, fields, model.localization, model.publishing, titleField])
  const defaultColumnVisibility = useMemo(() => {
    const visibility: Record<string, boolean> = { [titleField]: true }
    for (const [index, field] of fields.entries()) {
      const configured = configuredColumns.get(field.name)
      const defaultVisible = field.type === 'assetUsage' ? field.name === 'cover' : !model.admin?.columns && index < 3
      visibility[field.name] = configured?.visible ?? defaultVisible
    }
    if (model.localization !== 'none') visibility.translations = true
    if (model.publishing && !allLocales) visibility['publication-status'] = true
    visibility.updatedAt = true
    return visibility
  }, [allLocales, configuredColumns, fields, model.admin?.columns, model.localization, model.publishing, titleField])
  const preferences = useWorkspacePreferences(storageScope)
  const storedColumns = preferences.collectionColumnPreference(model.id, columnIds, defaultColumnVisibility)
  const [columnOverride, setColumnOverride] = useState<typeof storedColumns>()
  const columnPreference = columnOverride ?? storedColumns
  const orderedColumnIds = [...new Set([...columnPreference.order.filter(id => columnIds.includes(id)), ...columnIds])]
  const tableColumnOrder = [...(writable ? ['select'] : []), ...orderedColumnIds.filter(id => id !== 'updatedAt'),
    ...(canOrder ? ['manual-order'] : []), ...(columnIds.includes('updatedAt') ? ['updatedAt'] : [])]
  const updateColumnPreference = (next: typeof storedColumns) => {
    const visibility = { ...defaultColumnVisibility, ...next.visibility, [titleField]: true }
    const order = [...new Set([...next.order.filter(id => columnIds.includes(id)), ...columnIds])]
    const normalized = { visibility, order }
    setColumnOverride(normalized)
    preferences.setCollectionColumnPreference(model.id, normalized)
  }
  const rowData = useMemo(() => [...result.docs], [result.docs])
  const cells = {
    field: (document: DashboardDocument, field: DashboardField | undefined, title: boolean, spreadsheet = false) => {
      if (spreadsheet && writable && field) {
        const targetLocale = allLocales ? cellLocale || undefined : locale
        const translationMissing = field.localized && targetLocale !== undefined &&
          result.lifecycle?.[document.id]?.locales.some(item => item.locale === targetLocale && item.working) === false
        return <SpreadsheetCell model={model} field={field} document={document} locale={targetLocale}
          referenceLocale={locale} sheet={sheet} allowEdit={!refreshing && !staleRows && !listError} translationMissing={translationMissing} />
      }
      if (spreadsheet || !title) return formatCell(title ? getDocumentTitle(model, document) ?? document.id : field ? document[field.name] : undefined, t, i18n.language, field, !spreadsheet && field?.type === 'number')
      return <Link to={dashboardRoutes.document} params={{ model: model.id, id: document.id }} data-collection-row-id={document.id}
        search={(previous: SearchState) => ({ locale: allLocales ? allLocaleOption : locale ?? previous.locale, stage })} state={{ collectionNavigation: navigation }}
        className="block max-w-64 truncate hover:text-foreground hover:underline">{getDocumentTitle(model, document) ?? document.id}</Link>
    },
    translations: (document: DashboardDocument) => <TranslationCount model={model} id={document.id} count={result.translations[document.id] ?? 0} locale={locale} stage={stage} />,
    status: (document: DashboardDocument) => {
      const status = stage === 'published' ? document.localeId || model.localization === 'none' ? 'published' : 'missing' : result.lifecycle?.[document.id]?.status
      return status ? <DocumentStatus status={status} compact /> : '—'
    },
    order: (document: DashboardDocument) => {
      const index = result.docs.findIndex(item => item.id === document.id)
      const source = dragged ? result.docs.findIndex(item => item.id === dragged) : -1
      const canDrop = canOrder && source >= 0 && Math.abs(source - index) === 1
      const before = index > 0 ? result.docs[index - 1] : undefined
      const after = index >= 0 ? result.docs[index + 1] : undefined
      const title = getDocumentTitle(model, document) ?? document.id
      return <div className="flex items-center gap-1" onDragOver={event => {
        if (canDrop) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' }
      }} onDrop={event => {
        const moved = result.docs[source]
        if (!canDrop || !moved || event.dataTransfer.getData('text/plain') !== moved.id) return
        event.preventDefault(); setDragged(undefined); void move(moved, document)
      }}>
        <span draggable={canOrder && !requestPending} title={t('collections.ordering.dragAdjacent')} aria-hidden="true"
          className={`px-1 text-muted-foreground ${requestPending ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'}`} onDragStart={event => {
            event.dataTransfer.setData('text/plain', document.id); event.dataTransfer.effectAllowed = 'move'; setDragged(document.id)
          }} onDragEnd={() => setDragged(undefined)}><BarsThree /></span>
        <Tooltip content={t('collections.ordering.moveUp')}><IconButton size="icon-sm" variant="ghost" aria-label={t('collections.ordering.moveDocumentUp', { document: title })}
          disabled={requestPending || !before} onClick={() => void move(document, before)}><icons.control.up aria-hidden="true" /></IconButton></Tooltip>
        <Tooltip content={t('collections.ordering.moveDown')}><IconButton size="icon-sm" variant="ghost" aria-label={t('collections.ordering.moveDocumentDown', { document: title })}
          disabled={requestPending || !after} onClick={() => void move(document, after)}><icons.control.down aria-hidden="true" /></IconButton></Tooltip></div>
    },
  }
  const columns = useMemo(() => {
    const helper = createDataTableColumnHelper<DashboardDocument>()
    const title = model.fields.find(field => field.name === titleField)
    const titleConfig = configuredColumns.get(titleField)
    const titleLabel = titleConfig?.label ?? (model.titleField ? title?.label ?? humanize(titleField) : t('collections.table.document'))
    const width = (value: 'compact' | 'standard' | 'wide' | undefined) => value === 'compact' ? 96 : value === 'wide' ? 288 : 160
    const primary = helper.accessor(titleField, { header: titleLabel, size: width(titleConfig?.width), minSize: width(titleConfig?.width),
      enableSorting: !title || canSortCollectionField(title),
      cell: ({ row }) => <CollectionCell document={row.original} field={title} title thumbnail={titleConfig?.thumbnail} />,
    })
    const configuredFieldColumns = fields.map(field => {
      const config = configuredColumns.get(field.name)
      const label = config?.label ?? field.label ?? humanize(field.name)
      if (field.type === 'assetUsage') return helper.display({
        id: field.name, header: label, size: width(config?.width ?? 'compact'), minSize: width(config?.width ?? 'compact'),
        cell: ({ row }) => <CollectionThumbnail value={row.original[field.name]} standalone />,
      })
      return helper.accessor(field.name, {
        header: label, size: width(config?.width), minSize: width(config?.width), enableSorting: canSortCollectionField(field),
        cell: ({ row }) => <CollectionCell document={row.original} field={field} thumbnail={config?.thumbnail} />,
      })
    })
    const translated = model.localization !== 'none' ? [helper.display({ id: 'translations', header: t('collections.table.translations'), cell: context => <TranslationCell document={context.row.original} /> })] : []
    const status = model.publishing && !allLocales ? [helper.display({ id: 'publication-status', header: t('collections.table.status'), cell: context => <PublicationCell document={context.row.original} /> })] : []
    const updated = helper.accessor('updatedAt', { header: t('collections.table.updated'), enableSorting: true, cell: context => formatDate(context.getValue(), i18n.language) })
    const ordering = canOrder ? [helper.display({ id: 'manual-order', header: t('collections.table.order'), cell: context => <OrderCell document={context.row.original} /> })] : []
    return [...(writable ? [helper.select()] : []), primary, ...configuredFieldColumns, ...translated, ...status, ...ordering, updated]
  }, [allLocales, configuredColumns, fields, model, titleField, writable, canOrder, t, i18n.language])
  const [unappliedFilters, setUnappliedFilters] = useState<DataTableFilteringState>({})
  const sorting = { id: sort.replace(/^-/, ''), desc: sort.startsWith('-') }
  const publicationId = '$publication'
  const translationId = '$translation'
  const radio = (id: string, label: string, options: { value: string; label: string }[]): DataTableFilter => ({ id, label, type: 'radio', options })
  const filterable: DataTableFilter[] = []
  if (model.publishing && stage === 'draft') filterable.push(radio(publicationId, allLocales ? t('collections.filters.publicationForLocale', { locale: localeName(locale ?? '', localeMetadata) }) : t('collections.filters.publication'), [
    { value: 'draft', label: t('collections.filters.draftOnly') }, { value: 'published', label: t('collections.filters.publishedUnchanged') }, { value: 'modified', label: t('collections.filters.modifiedSincePublication') },
  ]))
  if (model.localization !== 'none') filterable.push(radio(translationId, allLocales ? t('collections.filters.translationForLocale', { locale: localeName(locale ?? '', localeMetadata) }) : t('collections.filters.translation'), [
    { value: 'missing', label: t('collections.filters.missing') }, { value: 'exists', label: t('collections.filters.exists') },
    ...(model.publishing ? [{ value: 'published', label: t('collections.filters.published') }, { value: 'unpublished', label: t('collections.filters.unpublished') }] : []),
  ]))
  for (const field of model.fields) {
    if (!canFilterCollectionField(field)) continue
    const label = field.label ?? humanize(field.name)
    if (field.type === 'checkbox') filterable.push(radio(field.name, label, [{ value: 'true', label: t('collections.filters.yes') }, { value: 'false', label: t('collections.filters.no') }]))
    else if (field.type === 'select' && field.options?.length) filterable.push(radio(field.name, label, [...field.options]))
    else if (field.type === 'number') filterable.push({ id: field.name, label, type: 'number', placeholder: t('collections.filters.enterNumber') })
    else {
      const placeholder = field.type === 'date' ? t('collections.filters.enterDate')
        : field.type === 'datetime' ? t('collections.filters.enterDateTime') : t('collections.filters.enterText')
      filterable.push({ id: field.name, label, type: 'string', placeholder })
    }
  }
  // Existing deep links can contain a field filter whose editor is no longer available.
  for (const id of Object.keys(filters)) {
    if (!filterable.some(filter => filter.id === id)) filterable.push({ id, label: humanize(id), type: 'string' })
  }
  const appliedFilters: Record<string, string> = { ...filters, ...(searchState.publication ? { [publicationId]: searchState.publication } : {}),
    ...(searchState.translation ? { [translationId]: searchState.translation } : {}) }
  const nativeFilters: DataTableFilteringState = { ...appliedFilters }
  for (const field of model.fields) {
    if (field.type !== 'number' || appliedFilters[field.name] === undefined) continue
    const filter = readNumericCollectionFilter(appliedFilters[field.name]!, field)
    if (filter) nativeFilters[field.name] = { [`$${filter.operator}`]: filter.value }
  }
  const editableFields = useMemo(() => model.fields.filter(field => field.name !== model.manualOrderField && collectionEditable(field)), [model])
  const registry = useContext(WorkspaceMenuActions)
  const workspaceActions = registry?.actions ?? []
  const canEditCells = writable && editableFields.length > 0
  const canReplace = writable && model.fields.some(field => field.name !== model.manualOrderField && replaceableText(field))
  const showTrash = stage === 'draft' && supportsTrash(model)
  const pageSelected = result.docs.length > 0 && result.docs.every(document => selection[document.id])
  const pageBusy = refreshing || staleRows || Boolean(listError) || requestPending || creating || editing || Boolean(operation)
  const actionBlocked = hierarchyView || pageBusy
  const contextRow = rowData.find(row => row.id === contextRowId)
  function rowIdAt(target: EventTarget | null) {
    return target instanceof Element
      ? target.closest('tbody tr')?.querySelector('[data-collection-row-id]')?.getAttribute('data-collection-row-id') ?? undefined
      : undefined
  }
  const rowActions = contextRow ? [
    { label: t('collections.bulk.openDocument'), run: () => openDocument(contextRow.id) },
    ...(canReplace && !actionBlocked ? [{ label: t('collections.findReplace.title'), run: () =>
      setOperation({ mode: 'replace', ids: [contextRow.id], scope: 'selection' }) }] : []),
    ...(writable && showTrash && !actionBlocked ? [{ label: t('collections.bulk.moveToTrash'), danger: true, run: () =>
      setOperation({ mode: 'bulk', initialKind: 'trash', ids: [contextRow.id], scope: 'selection' }) }] : []),
  ] : []
  const command = (action: () => void) => () => {
    if (actionBlocked) return
    const active = document.activeElement
    if (active?.closest('input, textarea, select, [role="combobox"], [contenteditable]:not([contenteditable="false"]), [aria-hidden="true"]')) return
    // The native selection bar is an unlabelled non-modal Popover. The
    // Dashboard's named dialogs and active menus retain keyboard ownership.
    if (active?.closest('[role="dialog"][aria-labelledby], [role="dialog"][aria-label], [role="dialog"][aria-modal="true"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return
    action()
  }
  const [editCells, replaceMatching, bulkAction, replaceSelection, deselect] = usePageActions([
    { id: 'collection-edit-cells', label: 'collections.actions.editCells', icon: icons.action.edit,
      enabled: canEditCells && !actionBlocked && result.docs.length > 0, requires: 'write', run: () => setEditing(true) },
    { id: 'collection-replace-matching', label: 'collections.actions.findReplace', icon: icons.navigation.search,
      enabled: canReplace && !actionBlocked && result.totalDocs > 0, requires: 'write', run: () => openMatching('replace') },
    { id: 'collection-bulk-edit', commandBarShortcut: 'B', label: 'collections.bulk.title', icon: icons.action.edit,
      enabled: writable && !actionBlocked && selectedIds.length > 0, requires: 'write',
      run: () => setOperation({ mode: 'bulk', ids: selectedIds, scope: 'selection' }) },
    { id: 'collection-replace-selection', commandBarShortcut: 'R', label: 'collections.findReplace.selectedAction', icon: icons.navigation.search,
      enabled: canReplace && !actionBlocked && selectedIds.length > 0, requires: 'write',
      run: () => setOperation({ mode: 'replace', ids: selectedIds, scope: 'selection' }) },
    { id: 'collection-deselect', commandBarShortcut: 'D', label: 'collections.selection.deselect',
      enabled: writable && !actionBlocked && selectedIds.length > 0, run: () => changeSelection({}) },
  ])
  const selectionCommands = [bulkAction, replaceSelection, deselect].flatMap(action => {
    if (!action || action.disabled || !action.commandBarShortcut) return []
    return [{ label: action === replaceSelection ? t('collections.findReplace.title') : action.label,
      shortcut: action.commandBarShortcut, action: command(action.run) }]
  })
  const instance = useDataTable<DashboardDocument>({
    commands: selectionCommands,
    autoResetPageIndex: false,
    ...(writable ? { rowSelection: { state: selection, onRowSelectionChange: changeSelection,
      enableRowSelection: !actionBlocked } } : {}),
    data: rowData, columns, getRowId: row => row.id, rowCount: result.totalDocs,
    columnVisibility: { state: columnPreference.visibility, onColumnVisibilityChange: visibility => updateColumnPreference({
      visibility: { ...defaultColumnVisibility, ...visibility, [titleField]: true }, order: columnPreference.order,
    }) },
    columnOrder: { state: tableColumnOrder, onColumnOrderChange: order => updateColumnPreference({
      visibility: columnPreference.visibility, order: order.filter(id => columnIds.includes(id)),
    }) },
    ...(model.titleField ? { search: { state: query, onSearchChange: onSearch, debounce: 300 } } : {}),
    sorting: { state: sorting, onSortingChange: next => onSort(next ? next.desc ? `-${next.id}` : next.id : '-updatedAt') },
    pagination: { state: { pageIndex: page - 1, pageSize: result.limit }, onPaginationChange: next => onPage(next.pageIndex + 1) },
    filtering: { state: { ...unappliedFilters, ...nativeFilters }, onFilteringChange: next => {
      // The native filter bar keeps a new picker open while its value is empty.
      setUnappliedFilters(Object.fromEntries(Object.entries(next).filter(([, value]) => value === '' || value === null)))
      const applied: Record<string, string> = Object.create(null)
      for (const [id, value] of Object.entries(next)) {
        if (value === '' || value === null || value === undefined) continue
        let encoded = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : undefined
        if (typeof value === 'object' && !Array.isArray(value)) {
          const entry = Object.entries(value)[0]
          if (entry?.[0].startsWith('$') && typeof entry[1] === 'number') {
            encoded = entry[0] === '$eq' ? String(entry[1]) : `${entry[0].slice(1)}:${entry[1]}`
          }
        }
        const field = model.fields.find(item => item.name === id)
        if (encoded === undefined || field && !isCollectionFilterValue(field, encoded)) {
          setNotice(message('collections.filters.invalidValue', { field: field?.label ?? filterable.find(item => item.id === id)?.label ?? id }))
          return
        }
        applied[id] = encoded
      }
      setNotice(undefined)
      if (Object.keys(applied).length === Object.keys(appliedFilters).length &&
          Object.entries(applied).every(([id, value]) => appliedFilters[id] === value)) return
      const { [publicationId]: publication, [translationId]: translation, ...fields } = applied
      onQueryChange({ filters: Object.keys(fields).length ? fields : undefined, translation: translationFilter(translation),
        publication: publication === 'draft' || publication === 'published' || publication === 'modified' ? publication : undefined })
    } },
    filters: filterable,
  })
  const spreadsheetColumns = useMemo(() => {
    const helper = createDataTableColumnHelper<DashboardDocument>()
    const title = model.fields.find(field => field.name === titleField)
    return [
      helper.accessor(titleField, { header: model.titleField ? title?.label ?? humanize(titleField) : t('collections.table.document'), enableSorting: true, minSize: 208,
        cell: context => <CollectionCell document={context.row.original} field={title} title /> }),
      ...editableFields.filter(field => field.name !== titleField).map(field => helper.accessor(field.name, {
        header: field.label ?? humanize(field.name), enableSorting: true, minSize: 208,
        cell: context => <CollectionCell document={context.row.original} field={field} />,
      })),
    ]
  }, [model, titleField, editableFields, t])
  const spreadsheet = useDataTable<DashboardDocument>({
    autoResetPageIndex: false,
    data: rowData, columns: spreadsheetColumns, getRowId: row => row.id, rowCount: result.totalDocs,
    sorting: { state: sorting, onSortingChange: next => { if (sheet.commit()) onSort(next ? next.desc ? `-${next.id}` : next.id : '-updatedAt') } },
    pagination: { state: { pageIndex: (staleRows ? result.page : page) - 1, pageSize: result.limit },
      onPaginationChange: next => { if (sheet.commit()) onPage(next.pageIndex + 1) } },
  })
  const savedViews = storageScope ? <SavedViews key={JSON.stringify([storageScope, model.id])} storageScope={storageScope} modelId={model.id}
    fields={model.fields} columns={columnIds} publicationAvailable={model.publishing && stage === 'draft'}
    translationAvailable={model.localization !== 'none'} publicationTranslationAvailable={model.publishing} selected={selectedView}
    legacyKey={savedViewKey} value={{ ...searchState, columnVisibility: columnPreference.visibility, columnOrder: columnPreference.order }}
    onApply={(view, savedView) => {
      if (view.columnVisibility || view.columnOrder) {
        updateColumnPreference({ visibility: { ...defaultColumnVisibility, ...view.columnVisibility, [titleField]: true },
          order: [...(view.columnOrder ?? columnPreference.order)] })
      } else if (!savedView) updateColumnPreference({ visibility: defaultColumnVisibility, order: columnIds })
      onQueryChange({ q: view.q, filters: view.filters, sort: view.sort, translation: view.translation,
        publication: model.publishing ? view.publication : undefined, savedView })
    }} /> : null
  const columnLabels = [
    { id: titleField, label: configuredColumns.get(titleField)?.label ?? (model.titleField
      ? model.fields.find(field => field.name === titleField)?.label ?? humanize(titleField) : t('collections.table.document')), hideable: false },
    ...fields.map(field => ({ id: field.name, label: configuredColumns.get(field.name)?.label ?? field.label ?? humanize(field.name), hideable: true })),
    ...(model.localization !== 'none' ? [{ id: 'translations', label: t('collections.table.translations'), hideable: true }] : []),
    ...(model.publishing && !allLocales ? [{ id: 'publication-status', label: t('collections.table.status'), hideable: true }] : []),
    { id: 'updatedAt', label: t('collections.table.updated'), hideable: true },
  ]
  const columnMenu = <CollectionColumnsMenu columns={columnLabels} visibility={columnPreference.visibility} order={orderedColumnIds}
    onVisibility={(id, visible) => instance.setColumnVisibility({ ...columnPreference.visibility, [id]: visible, [titleField]: true })}
    onOrder={order => instance.setColumnOrder([...(writable ? ['select'] : []), ...order.filter(id => id !== 'updatedAt'),
      ...(canOrder ? ['manual-order'] : []), ...(columnIds.includes('updatedAt') ? ['updatedAt'] : [])])}
    onRestoreDefaults={() => updateColumnPreference({ visibility: defaultColumnVisibility, order: columnIds })} />
  const viewSwitcher = model.hierarchy && <ToggleGroup size="sm" variant="outline" spacing={0}
    value={[hierarchyView ? 'tree' : 'table']} aria-label={t('hierarchy.viewMode')} onValueChange={([view]) => {
      if (view === 'tree' || view === 'table') onViewChange(view === 'tree' ? view : undefined)
    }}>
    <ToggleGroupItem type="button" value="table">{t('hierarchy.table')}</ToggleGroupItem>
    <ToggleGroupItem type="button" value="tree">{t('hierarchy.tree')}</ToggleGroupItem>
  </ToggleGroup>
  const organizeAction = canOrganize && <Button type="button" size="sm" variant="secondary" onClick={() => setOrganizing(true)}
    disabled={!hierarchy || needsHierarchyLocale}>{t('hierarchy.organizeAction')}</Button>
  const toolbarControls = new Map<string, ReactNode>([
    ['views', <span key="views">{savedViews}</span>],
    ['columns', <span key="columns">{columnMenu}</span>],
  ])
  const orderedToolbarControls = collectionLayout.resolved.zones.main?.map(entry => toolbarControls.get(entry.id))
  const visibleSorts = new Set(instance.getAllColumns().filter(column => column.getIsVisible() && column.getCanSort()).map(column => column.id))
  const otherSorts = [
    { id: 'id', label: t('collections.table.documentId') },
    { id: 'createdAt', label: t('collections.table.created') },
    { id: 'updatedAt', label: t('collections.table.updated') },
    ...collectionSortFields(model.fields),
  ].filter(field => !visibleSorts.has(field.id))
  const sortingByOtherField = otherSorts.some(field => field.id === sorting.id)
  const customizeLayout = !hierarchyView && collectionLayout.available
  const hasCollectionActions = customizeLayout || model.hierarchy || showTrash || workspaceActions.length > 0 ||
    !hierarchyView && (canEditCells || canReplace || writable && model.manualOrderField || otherSorts.length > 0)
  const titleActions = hasCollectionActions && <DropdownMenu>
    <DropdownMenu.Trigger asChild>
      <IconButton ref={actionsTrigger} type="button" size="icon-sm" variant="ghost" aria-label={t('collections.actions.collection')}>
        <icons.control.menu aria-hidden="true" />
      </IconButton>
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="start" className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5" onCloseAutoFocus={event => { if (editing) event.preventDefault() }}>
      <WorkspaceMenuItems actions={[...workspaceActions, ...(!hierarchyView && canEditCells ? [editCells!] : []), ...(!hierarchyView && canReplace ? [replaceMatching!] : [])]} disabled={pageBusy} />
      {customizeLayout && <DropdownMenu.Item disabled={!collectionLayout.canEdit || collectionLayout.editing} onSelect={collectionLayout.startEditing}>
        <icons.action.configure aria-hidden="true" />{t('navigation.layout.customize')}
      </DropdownMenu.Item>}
      {model.hierarchy && <DropdownMenu.Item disabled={!canManageHierarchy || !hierarchy} onSelect={() => setHierarchySettings(true)}>
        <icons.navigation.settings aria-hidden="true" />{t('hierarchy.settings.title')}
      </DropdownMenu.Item>}
      {!hierarchyView && writable && model.manualOrderField && <DropdownMenu.Item disabled={actionBlocked}
        onSelect={() => onSort(manual ? '-updatedAt' : model.manualOrderField!)}>
        <BarsThree className="me-2 shrink-0" aria-hidden="true" /> {manual ? t('collections.actions.sortUpdated') : t('collections.actions.manualOrder')}
      </DropdownMenu.Item>}
      {showTrash && <DropdownMenu.Item asChild>
        <Link to={dashboardRoutes.trash} search={{ stage: 'draft', model: model.id }} state={{ collectionNavigation: navigation }}>
          <icons.action.delete className="me-2 shrink-0" aria-hidden="true" /> {t('collections.actions.viewTrash')}
        </Link>
      </DropdownMenu.Item>}
      {!hierarchyView && otherSorts.length > 0 && <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger disabled={creating || editing}>{t('collections.table.sortOtherFields')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className={`p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5 max-h-[var(--available-height)]`}>
          <DropdownMenu.RadioGroup value={sortingByOtherField ? sorting.id : ''} onValueChange={id => instance.setSorting({ id, desc: sorting.desc })}>
            {otherSorts.map(field => <DropdownMenu.RadioItem key={field.id} value={field.id}>{field.label}</DropdownMenu.RadioItem>)}
          </DropdownMenu.RadioGroup>
          {sortingByOtherField && <>
            <DropdownMenu.Separator />
            <DropdownMenu.RadioGroup value={sorting.desc ? 'desc' : 'asc'} onValueChange={value => instance.setSorting({ id: sorting.id, desc: value === 'desc' })}>
              <DropdownMenu.RadioItem value="asc">{t('collections.table.ascending')}</DropdownMenu.RadioItem>
              <DropdownMenu.RadioItem value="desc">{t('collections.table.descending')}</DropdownMenu.RadioItem>
            </DropdownMenu.RadioGroup>
          </>}
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>}
    </DropdownMenu.Content>
  </DropdownMenu>
  const beforeTable = <>
    {collectionLayout.editing ? collectionLayout.editor : collectionLayout.layouts.isError &&
      <InlineError error={collectionLayout.layouts.error} retry={() => void collectionLayout.layouts.refetch()} />}
    {!editing && !staleRows && listError}
    {manual && writable && !canOrder && !refreshing && !listError && <Text size="small" className="text-muted-foreground">
      {t(orderScope && !ranksReady ? 'collections.ordering.invalidRanks'
        : model.localization !== 'none' && !allLocales ? 'collections.ordering.unavailableAllLocales' : 'collections.ordering.unavailable')}
    </Text>}
    {notice !== undefined && <Text size="small" role="status" className="text-muted-foreground">{messageText(t, notice)}</Text>}
    {writable && !staleRows && !refreshing && !listError && (allMatching || pageSelected && result.totalDocs > result.docs.length) && <div className="flex flex-wrap items-center gap-x-2">
      <Text size="small" className="text-muted-foreground" role="status">{allMatching
        ? t('collections.selection.fromMatching', { count: selectedIds.length })
        : t('collections.selection.page', { count: result.docs.length })}</Text>
      {!allMatching && result.totalDocs > selectedIds.length && result.totalDocs <= collectionBatchLimit &&
        <Button size="sm" variant="ghost" loading={requestPending} disabled={actionBlocked}
          onClick={() => void openMatching('select')}>{t('collections.selection.selectMatching', { count: result.totalDocs })}</Button>}
      {!allMatching && result.totalDocs > collectionBatchLimit && <Text size="small" className="text-muted-foreground">
        {t('collections.unavailable.retryQueryLimit', { limit: collectionBatchLimit })}
      </Text>}
    </div>}
  </>
  return <>
    <DataTable instance={instance} className="min-w-0">
      <CollectionLayout
        tableToolbar={!hierarchyView}
        heading={<PageHeading title={model.labels?.plural ?? model.label} subtitle={model.description} titleActions={titleActions}
          actions={hierarchyScope || organizeAction || createAction ? <>{hierarchyScope}{organizeAction}{createAction}</> : undefined} />}
        toolbar={<CollectionToolbar instance={instance}
          views={hierarchyView ? viewSwitcher : <>{viewSwitcher}{orderedToolbarControls}</>}
          search={hierarchyView && !needsHierarchyLocale ? <SearchInput aria-label={t('hierarchy.search')} value={treeSearch} onChange={event => setTreeSearch(event.target.value)} /> : undefined}
          searchLabel={!hierarchyView && model.titleField ? t('collections.table.searchDocuments') : undefined}
          tableMode={!hierarchyView} showFilters={!hierarchyView} refreshing={!hierarchyView && updating && !editing} />}
        beforeTable={hierarchyView ? undefined : beforeTable}>
        {hierarchyView
          ? hierarchyQuery.isError
            ? <ErrorPanel title={t('collections.unavailable.loadFailed')} error={hierarchyQuery.error} retrying={hierarchyQuery.isFetching} retry={() => void hierarchyQuery.refetch()} />
            : needsHierarchyLocale
              ? <Text size="small" role="status" className="px-6 py-10 text-center text-muted-foreground">{t('hierarchy.chooseLocale')}</Text>
              : hierarchy
                ? <HierarchyTree nodes={hierarchy.nodes} label={model.labels?.plural ?? model.label} onOpen={openDocument} search={treeSearch} {...(canOrganize ? { onCreateChild: createChild } : {})} />
                : <CollectionSkeleton label={t('hierarchy.tree')} />
          : staleRows ? !editing && listError : <CollectionCells.Provider value={cells}><ContextActions actions={rowActions}>
          {open => <div className="min-w-0" onContextMenuCapture={event => {
            const id = rowIdAt(event.target)
            if (!id) { event.stopPropagation(); return }
            setContextRowId(id)
          }} onPointerDownCapture={event => {
            if (event.pointerType !== 'mouse') setContextRowId(rowIdAt(event.target))
          }}>
            <DataTable.Table contextRowId={open ? contextRow?.id : undefined} emptyState={{
              empty: { heading: t('collections.table.empty', { collection: (model.labels?.plural ?? model.label).toLocaleLowerCase(i18n.language) }) },
              filtered: { heading: t('collections.table.noMatches'), description: t('collections.table.adjustSearch') },
            }} />
          </div>}
        </ContextActions></CollectionCells.Provider>}
        {!hierarchyView && !staleRows && <DataTable.Pagination translations={{ of: t('collections.table.pagination.of'), results: t('collections.table.pagination.results'), pages: t('collections.table.pagination.pages'), prev: t('collections.table.pagination.previous'), next: t('collections.table.pagination.next') }} />}
      </CollectionLayout>
      {!hierarchyView && !actionBlocked && !registry?.paletteOpen && <TableSelectionCommandBar instance={instance} selectedLabel={count => t('collections.selection.selected', { count })} />}
    </DataTable>
    {organizing && hierarchyQuery.data && <HierarchyOrganizer open={organizing} onOpenChange={setOrganizing} snapshot={hierarchyQuery.data} label={model.labels?.plural ?? model.label} scope={hierarchyScope}
      onOpenDocument={openDocument} save={input => client.saveHierarchy(model.id, { ...input, ...((allLocales ? 'all' : locale) ? { locale: allLocales ? 'all' : locale! } : {}) }).then(snapshot => {
        queryClient.setQueryData(['dashboard', 'hierarchy', model.id, allLocales ? 'all' : locale, stage], snapshot)
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] })
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', model.id] })
        return snapshot
      })} />}
    {hierarchySettings && hierarchyQuery.data && <HierarchySettings open={hierarchySettings} onOpenChange={setHierarchySettings} snapshot={hierarchyQuery.data} locales={locales} {...(locale ? { locale } : {})}
      onSave={input => client.setHierarchyMode(model.id, { ...input, ...((allLocales ? 'all' : locale) ? { locale: allLocales ? 'all' : locale! } : {}) }).then(snapshot => {
        queryClient.setQueryData(['dashboard', 'hierarchy', model.id, allLocales ? 'all' : locale, 'draft'], snapshot)
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'hierarchy', model.id] })
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] })
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', model.id] })
        return snapshot
      })} />}
    {editing && <FocusModal open onOpenChange={open => { if (!open) void sheet.leave() }}>
      <FocusModal.Content onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }} onOpenAutoFocus={event => {
        event.preventDefault()
        spreadsheetTitle.current?.focus()
      }} onEscapeKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) { event.preventDefault(); return }
        if (!sheet.active) return
        event.preventDefault()
        const cell = spreadsheetTitle.current?.closest('[role="dialog"]')?.querySelector('[data-active-spreadsheet-cell]')
        sheet.cancel()
        requestAnimationFrame(() => cell?.querySelector<HTMLElement>('[data-cell-trigger]')?.focus())
      }}>
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('collections.editCells.title')}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body className="min-h-0">
          <DataTable instance={spreadsheet} className="[&_table]:w-max [&_table]:min-w-full">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
              <FocusModal.Description ref={spreadsheetTitle} tabIndex={-1} className="text-sm text-muted-foreground">{model.label}</FocusModal.Description>
              {allLocales && <Select size="small" value={cellLocale} onValueChange={value => { if (sheet.commit()) setCellLocale(value) }}>
                <Select.Trigger aria-label={t('collections.editCells.locale')} className="w-auto"><Select.Value placeholder={t('collections.editCells.chooseLocale')} /></Select.Trigger>
                <Select.Content>{locales.map(code => <Select.Item value={code} key={code} textValue={localeName(code, localeMetadata)}>
                  <LocaleLabel locale={code} metadata={localeMetadata} />
                </Select.Item>)}</Select.Content>
              </Select>}
              <Text size="xsmall" role="status" className="text-muted-foreground">
                {sheet.saving ? t('collections.editCells.saving') : sheet.hasErrors ? t('collections.editCells.failed')
                  : sheet.uncommitted ? t('collections.editCells.uncommitted') : t('collections.editCells.saved')}
              </Text>
            </div>
            {listError && <div className="px-4">{listError}</div>}
            {staleRows ? <Text size="small" className="px-4 py-2 text-muted-foreground">{t('collections.editCells.loadingPage')}</Text>
              : updating && <Text size="small" role="status" className="px-4 py-2 text-muted-foreground">{t('collections.table.updating')}</Text>}
            <CollectionCells.Provider value={{ ...cells, field: (document, field, title) => cells.field(document, field, title, true) }}>
              <DataTable.Table appearance="grid" />
            </CollectionCells.Provider>
            <DataTable.Pagination appearance="grid" translations={{ of: t('collections.table.pagination.of'), results: t('collections.table.pagination.results'), pages: t('collections.table.pagination.pages'), prev: t('collections.table.pagination.previous'), next: t('collections.table.pagination.next') }} />
          </DataTable>
        </FocusModal.Body>
      </FocusModal.Content>
    </FocusModal>}
    {operation && <CollectionOperations model={model} client={client} mode={operation.mode} initialKind={operation.initialKind} ids={operation.ids} scope={operation.scope} locales={locales}
      activeLocale={allLocales ? undefined : locale} localeMetadata={localeMetadata}
      onClose={() => setOperation(undefined)} onResults={finish} openDocument={openDocument} restoreFocus={restoreFocus} />}
  </>
}

function TranslationCount({ model, id, count, locale, stage }: { model: DashboardModel; id: string; count: number; locale?: string | undefined; stage: 'draft' | 'published' }): UI {
  const { t } = useTranslation('dashboard')
  const dashboardClient = useDashboardClient()
  const [open, setOpen] = useState(false)
  const details = useQuery({ queryKey: ['dashboard', 'translations', model.id, id, stage], queryFn: ({ signal }) => dashboardClient.getTranslations(model.id, id, signal, stage), enabled: open })
  const bootstrap = useBootstrap()
  const [filter, setFilter] = useState('')
  const locales = model.effectiveLocales ?? bootstrap.data?.locales ?? []
  const available = new Set(details.data?.translations.map(item => item.locale) ?? [])
  const lifecycle = new Map(details.data?.lifecycle?.locales.map(item => [item.locale, item]) ?? [])
  const visible = locales.filter(code => `${code} ${localeName(code, bootstrap.data?.localeMetadata)}`.toLowerCase().includes(filter.toLowerCase()))
  return <Popover open={open} onOpenChange={setOpen}><Popover.Trigger asChild><Button size="sm" variant="secondary" className="font-normal tabular-nums" aria-label={t('collections.translationCount.label', { count, total: locales.length })}>{t('collections.translationCount.fraction', { available: count, configured: locales.length })}</Button></Popover.Trigger><Popover.Content align="start" className="w-[min(310px,calc(100vw-24px))]"><div className="mb-3 grid gap-1 text-sm [&>span]:text-muted-foreground"><strong>{t('collections.translationCount.title')}</strong><span>{t('collections.translationCount.summary', { available: count, configured: locales.length })}</span></div><SearchInput className="mb-2" aria-label={t('collections.translationCount.searchLanguages')} value={filter} onChange={event => setFilter(event.target.value)} />{details.isError ? <InlineError error={details.error} retry={() => void details.refetch()} /> : !details.data ? <div className="grid gap-2"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /></div> : <div className="max-h-[min(380px,55vh)] overflow-auto overscroll-contain">{visible.map(code => { const status = stage === 'published' ? lifecycle.get(code)?.published ? 'published' : 'missing' : lifecycle.get(code)?.status ?? (available.has(code) ? 'draft' : 'missing'); return <Link key={code} to={dashboardRoutes.document} params={{ model: model.id, id }} search={{ locale: code, stage }} className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted data-[current=true]:bg-muted focus-visible:ring-3 focus-visible:ring-ring/30 [&>span:first-child]:grid [&_small]:text-muted-foreground" data-current={code === locale} onClick={() => setOpen(false)}><span><strong><LocaleLabel locale={code} metadata={bootstrap.data?.localeMetadata} /></strong><small>{code}</small></span><span className="text-xs text-muted-foreground data-[status=published]:text-success data-[status=modified]:text-link" data-status={status}>{t(`collections.translationCount.status.${status}`)}</span></Link> })}</div>}</Popover.Content></Popover>
}

function formatCell(value: unknown, t: ReturnType<typeof useTranslation<'dashboard'>>['t'], language: string, field?: DashboardField, numeric = false): UI {
  const label = typeof value === 'boolean' ? t(value ? 'collections.filters.yes' : 'collections.filters.no')
    : typeof value === 'string' && (field?.type === 'date' || field?.type === 'datetime') ? formatDate(value, language)
      : field?.options?.find(option => option.value === value)?.label ?? displayValue(value, t)
  return <span className={numeric ? 'block truncate text-end tabular-nums' : 'block max-w-56 truncate'}>{label}</span>
}
