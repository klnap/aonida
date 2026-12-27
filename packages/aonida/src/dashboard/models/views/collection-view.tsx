import { DataView } from '../../layouts/data-view.js'
import { ViewRegion } from '../view-regions.js'
import { ListState } from "../view-state.js"
import { ResourceTags, TagFilterButton, useTagColumn } from '../../components/native-tags.js'
import { dashboardActions, defaultCollectionSort } from 'aonida/contracts/dashboard'
import { isDocumentId } from 'aonida/models/identity'
import { useModelContributions, useOptionalModelContributions } from '../../extensions/model-contributions.js'
import { InjectionZone } from '../../extensions/injection-zone.js'
import { useDashboardExtensions } from '../../extensions/dashboard-actions.js'
import { useWorkspacePreferences } from '../../workspace/workspace-preferences.js'
import { SavedViews, legacySavedViewKey } from '../components/saved-views.js'
import { Icon } from '../../components/ui/icon.js'
import type { FilterCondition } from 'aonida/contracts/dashboard'
import { collectionFieldRenames, renameCollectionSort, renameFieldKeys } from '../../workspace/collection-field-renames.js'
import { dashboardRoutes } from '../../navigation/dashboard-routes.js'
import { isUnavailableResource, modelInPerspective } from '../../workspace/workspace-access.js'
import { usePageActions, WorkspaceMenuActions, WorkspaceMenuItems } from '../../components/workspace-menu-actions.js'
import { SpreadsheetCell, useSpreadsheet } from '../components/spreadsheet-editing.js'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useNavigate, useRouter, useRouterState, useSearch } from '@tanstack/react-router'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { IconButton } from '../../components/ui/button.js'
import { SearchInput } from '../../components/ui/search-input.js'
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { Popover } from '../../components/ui/popover.js'
import { Select } from "../../components/ui/select.js"
import { Tooltip } from '../../components/ui/tooltip.js'
import { TruncatedText } from "../../components/truncated-text.js"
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
import type { TranslationFilter } from '@aonida/modules/browser'
import type { CollectionNavigation, SearchState } from '../../api/dashboard-queries.js'
import { CollectionOperations, collectionEditable } from '../components/collection-editing.js'
import { isNumericCollectionField, canFilterCollectionField, canSortCollectionField, collectionBatchLimit, coverageStates, collectionFilterWhere, collectionSortFields, filterGroups, filterOperators, statusFilterWhere, legacyFilterCondition, prependFilterConditions, replaceableText, supportsTrash } from 'aonida/contracts/dashboard'
import type { CollectionChange, CollectionChangeRecord } from 'aonida/contracts/dashboard'
import { useDashboardLayout } from '../../layouts/use-dashboard-layout.js'
import { DocumentStatus, getDocumentTitle } from '../components/editorial-components.js'
import { CollectionSkeleton, CollectionToolbar } from '../components/collection-surface.js'
import { TableSelectionCommandBar } from '../components/selection-command-bar.js'
import { ContextActions } from '../../components/context-actions.js'
import { collectionOptions, collectionFilterPerspective, collectionTranslation, perspectiveFilterExpression, refreshEditorialFeed, refreshWorkspaceSearch } from '../../api/dashboard-queries.js'
import type { ComponentProps, ReactNode } from 'react'
import type { DashboardBootstrap, DashboardDocument, DashboardField, DashboardFindResult, DashboardModel } from 'aonida/contracts/dashboard'
import { allLocaleOption, defaultModelLocale, resolveLocaleScope } from '../../workspace/locale-scope.js'
import { creationTitle, displayValue, formatDate, humanize } from '../../components/dashboard-format.js'
import { ErrorPanel, InlineError, NotFound } from '../../components/dashboard-states.js'
import { useBootstrap, useDashboardClient } from '../../api/dashboard-queries.js'
import { LocaleLabel, groupedLocales, localeName } from '../../components/locale-label.js'
import { Page } from '../../layouts/page.js'
import { useTranslation } from 'react-i18next'
import { DashboardMessageError, message, messageText } from '../../i18n/errors.js'
import type { DashboardClient } from '../../api/client.js'
import { RelationshipPicker } from '../fields/relationship-picker.js'
type UI = ReactNode
const tagColumnId = 'native:tags'
const rowActionsColumnId = '$actions'

function RelationshipFilterValue({ client, model, stage, locale, fieldLabel, label, value, multiple, onChange }: {
  client: DashboardClient; model: string; stage: 'draft' | 'published'; locale: string | undefined
  fieldLabel: string; label: string; value: string | string[]; multiple: boolean; onChange(value: string | string[]): void
}) {
  const [open, setOpen] = useState(false)
  const { t } = useTranslation('dashboard')
  const selected = typeof value === 'string' ? value : value.length ? t('collections.filterBuilder.selectedDocuments', { count: value.length }) : ''
  const placeholder = t(multiple ? 'collections.filterBuilder.chooseDocuments' : 'collections.filterBuilder.chooseDocument')
  return <Popover open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild><Button type="button" variant="secondary" aria-label={selected ? `${label}: ${selected}` : label}
      className="w-full min-w-0 justify-between gap-1.5 px-2 text-[13px] leading-5">
      <span className={selected ? 'truncate' : 'truncate text-ui-fg-muted'}>{selected || placeholder}</span>
      <Icon icon={icons.control.selector} className="text-ui-fg-subtle" />
    </Button></Popover.Trigger>
    <Popover.Content align="end" className="w-[min(22rem,var(--available-width))] max-h-(--available-height) overflow-y-auto">
      <RelationshipPicker client={client} model={model} locale={locale} stage={stage} label={fieldLabel} value={value || null} multiple={multiple} linkOnly
        onChange={next => {
          onChange(next ?? (multiple ? [] : ''))
          if (!multiple && typeof next === 'string') setOpen(false)
        }} />
    </Popover.Content>
  </Popover>
}

const collectionToolbarLayout = {
  id: 'content.collection.toolbar',
  zones: [{ id: 'main' }],
  entries: [{ id: 'views', zone: 'main' }, { id: 'perspectives', zone: 'main', required: true }],
} as const

export { translationFilter } from 'aonida/contracts/dashboard'

function collectionWhere(model: DashboardModel, search: SearchState): Record<string, unknown> | undefined {
  const clauses: Record<string, unknown>[] = []
  for (const [name, raw] of Object.entries(search.filters ?? {})) {
    const field = model.fields.find(candidate => candidate.name === name)
    const condition = field && legacyFilterCondition(field, raw)
    const where = field && condition && collectionFilterWhere(field, condition)
    if (where) clauses.push(where)
  }
  if (search.filterExpression?.length) {
    const groups = filterGroups(search.filterExpression).map(group => group.map(condition => {
      const field = model.fields.find(candidate => candidate.name === condition.field)
      return field ? collectionFilterWhere(field, condition) : statusFilterWhere(condition)
    }))
    if (groups.some(group => group.some(where => !where))) return { id: { in: [] } }
    clauses.push({ or: groups.map(group => ({ and: group })) })
  }
  if (!clauses.length) return undefined
  return clauses.length === 1 ? clauses[0] : { and: clauses }
}

export function ModelTable({ model: id, routeOutlet = false, showHeading = false, initialPageSize = 20 }: {
  model: string
  routeOutlet?: boolean
  showHeading?: boolean
  initialPageSize?: number | undefined
}): UI {
  const { t } = useTranslation('dashboard')
  const router = useRouter()
  const queryClient = useQueryClient()
  const location = useRouterState({ select: state => state.location })
  const dashboardClient = useDashboardClient()
  const routeSearch = useSearch({ strict: false })
  const [limit, setLimit] = useState(initialPageSize)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("Invalid page size")
  const [tableSearch, setTableSearch] = useState<SearchState>({})
  const search = routeOutlet ? routeSearch : { locale: routeSearch.locale, stage: routeSearch.stage, ...tableSearch }
  const navigate = useNavigate()
  const bootstrap = useBootstrap()
  const model = bootstrap.data?.models.find(candidate => candidate.id === id)
  const { activeLocale, selection } = resolveLocaleScope(bootstrap.data, model, search.locale)
  const stage = search.stage ?? 'draft'
  const allLocales = model?.localization !== 'none' && selection === allLocaleOption
  const locale = allLocales ? defaultModelLocale(bootstrap.data, model) : activeLocale
  const renames = collectionFieldRenames(model?.fields ?? [])
  const listSearch = { ...search, sort: renameCollectionSort(search.sort, renames) ?? (model && defaultCollectionSort(model)),
    filters: search.filters ? renameFieldKeys(search.filters, renames) : undefined,
    filterExpression: perspectiveFilterExpression(search.filterExpression?.map((condition: FilterCondition) => ({ ...condition, field: renames.get(condition.field) ?? condition.field })),
      collectionFilterPerspective(model, stage)),
    publication: model?.publishing && stage === 'draft' ? search.publication : undefined }
  const translation = collectionTranslation(model, search.translation)
  const collectionNavigation: CollectionNavigation = { model: id, search: { ...listSearch, locale: selection, stage, translation },
    originIndex: location.state.__TSR_index, originPage: search.page ?? 1, anchor: activeLocale }
  const creating = useRouterState({ select: state => state.matches.some(match => match.routeId === dashboardRoutes.create) })
  const organizing = useRouterState({ select: state => state.matches.some(match => match.routeId === dashboardRoutes.organize) })
  const query = useQuery({ ...collectionOptions(dashboardClient, id, listSearch, locale, allLocales, translation, limit),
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
  const lastPage = query.data && !query.isPlaceholderData ? Math.max(1, query.data.pagination !== false && query.data.pagination.mode === 'page' ? query.data.pagination.total?.pages ?? 1 : 1) : undefined
  useEffect(() => {
    if (creating || organizing || lastPage === undefined || (search.page ?? 1) <= lastPage) return
    if (routeOutlet) void navigate({ search: { ...search, page: lastPage }, replace: true, resetScroll: false })
    else setTableSearch(previous => ({ ...previous, page: lastPage }))
  }, [creating, organizing, lastPage, navigate, routeOutlet, search.page])
  if (!model) return <NotFound title={t('collections.unavailable.modelNotFound')} detail={t('collections.unavailable.modelNotRegistered', { model: id })} />
  if (model.singleton) return <NotFound title={t('collections.unavailable.singletonTitle')} detail={t('collections.unavailable.singletonDetail')} />
  if (!modelInPerspective(model, stage)) return <NotFound title={t('errors.publishingDisabled')} detail={t('errors.readOnly')} />
  const writable = stage === 'draft' && bootstrap.data?.mutationsAllowed === true &&
    dashboardActions(model).update && (model.access ? model.access.update : model.publishing)
  const setSearch = (patch: Partial<SearchState>) => {
    const next = { ...patch, page: patch.page ?? 1 }
    if (routeOutlet) void navigate({ search: { ...search, ...next } })
    else setTableSearch(previous => ({ ...previous, ...next }))
  }
  const savedViewKey = actor ? legacySavedViewKey(dashboardClient.recoveryEndpoint, actor, model.id) : undefined
  const selectionKey = JSON.stringify([storageScope, id, selection, locale, stage, search.q ?? '', translation, listSearch.publication,
    Object.entries(listSearch.filters ?? {}).sort(([a], [b]) => a.localeCompare(b)), listSearch.filterExpression,search.tags])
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
    const page = await dashboardClient.listDocuments(id, { locale, stage, allLocales, pagination: { mode: 'page', page: 1, limit: collectionBatchLimit, total: true }, view: 'selection',
      ...(listSearch.tags ? { tags: listSearch.tags } : {}), search: listSearch.q, sort: listSearch.sort, filters: listSearch.filters, filterExpression: listSearch.filterExpression, publication: stage === 'draft' ? listSearch.publication : undefined, ...(translation ? { translation } : {}) }, signal)
    if (page.pagination === false || page.pagination.mode !== 'page' || page.pagination.total?.items === undefined || page.pagination.total.items > collectionBatchLimit || page.results.length !== page.pagination.total.items) throw new DashboardMessageError(message('collections.unavailable.retryQueryLimit', { limit: collectionBatchLimit }))
    return page.results.map(item => item.id)
  }
  const collectionLabel = model.labels?.plural ?? model.label
  const createAction = stage === 'draft' && bootstrap.data?.mutationsAllowed === true && dashboardActions(model).create && <Button id="collection-create-trigger" type="button" size="sm" onClick={() => {
    if (router.history.location.href !== router.state.location.publicHref || creating) return
    void navigate({ to: dashboardRoutes.create, params: { model: id }, search, resetScroll: false,
      state: { collectionCreateFrom: router.state.location.pathname, collectionNavigation } })
  }} disabled={model.localization !== 'none' && !locale}><Icon icon={icons.action.create} />{creationTitle(model, t)}</Button>
  const createChild = (parentId: string) => {
    if (stage !== 'draft' || bootstrap.data?.mutationsAllowed !== true || !dashboardActions(model).create || model.localization !== 'none' && !locale || creating) return
    void navigate({ to: dashboardRoutes.create, params: { model: id }, search: { ...search, parent: parentId }, resetScroll: false,
      state: { collectionCreateFrom: router.state.location.pathname, collectionNavigation } })
  }
  const listError = query.isError && (result
    ? <InlineError error={message('collections.unavailable.refreshFailed')} retrying={query.isFetching} retry={() => void query.refetch()} detail={query.error} />
    : <ErrorPanel title={t('collections.unavailable.loadFailed')} error={query.error} retrying={query.isFetching} retry={() => void query.refetch()} />)
  return <>
    <InjectionZone name="collection.before" context={{ model: model.id, stage, locale, view: 'collection' }} />
    <InjectionZone name="collection.header" context={{ model: model.id, stage, locale, view: 'collection' }} />
    {model.localization !== 'none' && !locale
      ? <>{showHeading ? <Page.Header><div className="min-w-0"><Page.Title>{collectionLabel}</Page.Title><Page.Description>{model.description}</Page.Description></div><Page.Controls>{createAction}</Page.Controls></Page.Header> : undefined}
      <Page.Main className="grow"><DataView>
        <DataView.Content>
        <Text role="status" size="small" className="px-6 py-10 text-center text-ui-fg-subtle">{t('localization.chooseModelLocale')}</Text>
      </DataView.Content>
      </DataView></Page.Main></>
      : !result
      ? <ViewRegion name={query.isError ? "error" : "loading"}><>{showHeading ? <Page.Header><div className="min-w-0"><Page.Title>{collectionLabel}</Page.Title><Page.Description>{model.description}</Page.Description></div><Page.Controls>{createAction}</Page.Controls></Page.Header> : undefined}
      <Page.Main className="grow"><DataView>
        <DataView.Content>
        {query.isError ? <>
          {listError}
          {(search.q || search.filters || search.filterExpression?.length || search.publication || search.translation || search.sort) && <div className="px-6 py-3">
            <Button type="button" size="sm" variant="secondary" onClick={() => setSearch({ q: undefined, filters: undefined, filterExpression: undefined, publication: undefined, translation: undefined, sort: undefined })}>
              <Icon icon={icons.action.filter} />{t('collections.filters.reset')}
            </Button>
          </div>}
        </> : <CollectionSkeleton />}
      </DataView.Content>
      </DataView></Page.Main></></ViewRegion>
      : <CollectionTable key={tableScope}
        showHeading={showHeading} selectionKey={selectionKey} persistSelection={Boolean(storageScope && writable)} allLocales={allLocales} model={model}
        locale={locale} stage={stage} writable={writable} mutationsAllowed={bootstrap.data?.mutationsAllowed === true} result={result} page={search.page ?? 1} sort={listSearch.sort ?? defaultCollectionSort(model)}
        query={search.q ?? ''} filters={listSearch.filters ?? {}} refreshing={query.isPlaceholderData} updating={query.isFetching} listError={listError} staleRows={!query.data}
        searchState={{ ...listSearch, translation }} navigation={collectionNavigation} locales={model.effectiveLocales ?? bootstrap.data?.locales ?? []}
        localeMetadata={bootstrap.data?.localeMetadata} resolveMatching={resolveMatching}
        setPageSize={size => { if (!Number.isInteger(size) || size < 1 || size > 100) return; setLimit(size); setSearch({ page: 1 }) }} refetchList={async () => { await query.refetch() }} refresh={refresh} openDocument={openDocument} storageScope={storageScope} savedViewKey={savedViewKey}
        workspaceIdentity={bootstrap.data?.workspaceIdentity} actorIdentity={bootstrap.data?.recoveryIdentity}
        selectedView={search.savedView ?? ''} createAction={createAction} creating={creating}
        onOrganize={() => {
          if (organizing || router.history.location.href !== router.state.location.publicHref) return
          void navigate({ to: dashboardRoutes.organize, params: { model: id }, search, resetScroll: false,
            state: { collectionOrganizeFrom: location.pathname, collectionNavigation } })
        }}
        transferEnabled={!search.tags && !search.q?.trim() && bootstrap.data?.dashboardModules?.includes('content-transfer') === true}
        transferImport={bootstrap.data?.administrator === true || bootstrap.data?.permissions?.includes('transfer:import') === true}
        transferExport={bootstrap.data?.administrator === true || bootstrap.data?.permissions?.includes('transfer:export') === true}
        transferWhere={collectionWhere(model, listSearch)} transferPublication={listSearch.publication} transferTranslation={translation}
        createChild={createChild}
        onViewChange={view => {
          if (routeOutlet) void navigate({ search: { ...search, view }, resetScroll: false })
          else setTableSearch(previous => ({ ...previous, view }))
        }}
        onPage={page => setSearch({ page })} onSearch={q => setSearch({ q: q || undefined })}
        onSort={sort => setSearch({ sort })} onQueryChange={setSearch}>
        {routeOutlet && <TagFilterButton value={search.tags} onChange={tags => setSearch({ tags, view: undefined })} />}
      </CollectionTable>}

    <InjectionZone name="collection.after" context={{ model: model.id, stage, locale, view: 'collection' }} />
    {routeOutlet && <Outlet />}
  </>
}

const selectionStorageKey = 'tbd-collection-selection'
function readSelection(identity: string): Record<string, boolean> {
  try {
    const record = JSON.parse(sessionStorage.getItem(selectionStorageKey) ?? '{}')[identity]
    if (record && typeof record.at === 'number' && Date.now() - record.at < 30 * 60_000 && Array.isArray(record.ids)) {
      return Object.fromEntries(record.ids.slice(0, collectionBatchLimit).filter(isDocumentId).map((id: string) => [id, true]))
    }
  } catch { /* The browser may have disabled session storage. */ }
  return {}
}

const CollectionCells = createContext<{
  field(document: DashboardDocument, field: DashboardField | undefined, title: boolean): UI
  translations(document: DashboardDocument): UI
  status(document: DashboardDocument): UI
  order(document: DashboardDocument): UI
  actions(document: DashboardDocument): ComponentProps<typeof ContextActions>['actions']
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
  const { asUsage } = useModelContributions('media')
  const client = useDashboardClient()
  const usage = asUsage(value)
  const source = usage?.poster ?? usage
  return <DataTable.Thumbnail src={source ? client.assetThumbnailURL(source.model, source.assetId) : undefined}
    alt={standalone ? usage?.alt ?? '' : ''} />
}
function TranslationCell({ document }: { document: DashboardDocument }) { return useContext(CollectionCells)?.translations(document) }
function PublicationCell({ document }: { document: DashboardDocument }) { return useContext(CollectionCells)?.status(document) }
function OrderCell({ document }: { document: DashboardDocument }) { return useContext(CollectionCells)?.order(document) }
function RowActionsCell({ document, title }: { document: DashboardDocument; title: string }) {
  const { t } = useTranslation('dashboard')
  const actions = useContext(CollectionCells)?.actions(document)
  return <div className="flex justify-end"><DropdownMenu>
    <DropdownMenu.Trigger asChild>
      <IconButton type="button" size="small" variant="ghost" aria-label={t('collections.actions.row', { document: title })}>
        <Icon icon={icons.control.menu} />
      </IconButton>
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      {actions?.map(action => <DropdownMenu.Item key={action.label} className={action.danger ? 'text-ui-fg-error' : undefined} onSelect={action.run}>
        <Icon icon={action.icon} />{action.label}
      </DropdownMenu.Item>)}
    </DropdownMenu.Content>
  </DropdownMenu></div>
}

function CollectionTable({ children, setPageSize, refetchList, showHeading, allLocales, model, locale, stage, writable, mutationsAllowed, result, page, sort, query, filters, refreshing, updating, listError, staleRows, storageScope, savedViewKey, selectedView, workspaceIdentity, actorIdentity, onPage, onSearch, onSort, createAction, createChild, creating, onOrganize, onViewChange, transferEnabled, transferImport, transferExport, transferWhere, transferPublication, transferTranslation,
  selectionKey, persistSelection, searchState, navigation, locales, localeMetadata, resolveMatching, refresh, openDocument, onQueryChange }: {
  setPageSize(size: number): void
  refetchList(): Promise<void>
  children?: ReactNode
  showHeading: boolean; model: DashboardModel; locale?: string | undefined; allLocales: boolean; stage: 'draft' | 'published'; writable: boolean; mutationsAllowed: boolean
  result: DashboardFindResult; page: number; sort: string; query: string; filters: Readonly<Record<string, string>>
  refreshing: boolean; updating: boolean; listError: UI; staleRows: boolean; storageScope?: string | undefined; savedViewKey?: string | undefined; selectedView: string; workspaceIdentity?: string | undefined; actorIdentity?: string | undefined; createAction: UI; creating: boolean
  createChild(id: string): void
  onOrganize(): void
  transferEnabled: boolean; transferImport: boolean; transferExport: boolean
  transferWhere?: Record<string, unknown> | undefined; transferPublication?: 'draft' | 'published' | 'modified' | undefined; transferTranslation?: TranslationFilter | undefined
  onPage(page: number): void; onSearch(query: string): void; onSort(sort: string): void
  onViewChange(view: SearchState['view']): void
  selectionKey: string; persistSelection: boolean; searchState: SearchState; navigation: CollectionNavigation; locales: readonly string[]
  localeMetadata: DashboardBootstrap['localeMetadata']
  resolveMatching(signal: AbortSignal): Promise<string[]>; refresh(ids: readonly string[]): Promise<void>; openDocument(id: string): void; onQueryChange(patch: Partial<SearchState>): void
}): UI {
  const { HierarchyTree, HierarchyScope, useCollectionHierarchy, HierarchySettings } = useModelContributions('taxonomy')
  const ContentTransferDrawer = useOptionalModelContributions('content-transfer')?.ContentTransferDrawer
  const { t, i18n } = useTranslation('dashboard')
  const pagination = result.pagination !== false && result.pagination.mode === 'page' ? result.pagination : undefined
  const totalDocs = pagination?.total?.items ?? result.results.length
  const totalPages = pagination?.total?.pages ?? (totalDocs ? Math.ceil(totalDocs / (pagination?.limit ?? 20)) : 0)
  const resultPage = pagination?.page ?? page
  const pageLimit = pagination?.limit ?? 20
  const collectionLayout = useDashboardLayout(collectionToolbarLayout, workspaceIdentity, actorIdentity,
  entry => t(entry.id === 'views' ? 'collections.views.title' : entry.id === 'columns' ? 'collections.columns.configure' : 'collections.perspectives.title'))
  const client = useDashboardClient()
  const queryClient = useQueryClient()
  const hierarchyView = !searchState.tags && model.hierarchy === true && searchState.view === 'tree'
  const [treeSearch, setTreeSearch] = useState('')
  const [hierarchySettings, setHierarchySettings] = useState(false)
  const bootstrap = useBootstrap().data
  const treeLocale = model.hierarchy && model.localization === 'none'
    ? resolveLocaleScope(bootstrap, model, searchState.locale).selection : allLocales ? allLocaleOption : locale
  const { query: hierarchyQuery } = useCollectionHierarchy(model.id, treeLocale, stage, model.hierarchy === true)
  const hierarchy = hierarchyQuery.data
  const needsHierarchyLocale = treeLocale === allLocaleOption && hierarchy?.mode === 'per-locale'
  const adminSettings = bootstrap?.administrator === true
  const actions = dashboardActions(model)
  const [tagRow, setTagRow] = useState<string>()
  const canTag = bootstrap?.permissions?.includes('tags:read') && bootstrap.permissions.includes('tags:assignments-read')
  const contentSelection = writable || stage === 'draft' && mutationsAllowed && model.publishing && model.access?.update !== false &&
    (actions.publish || actions.unpublish || actions.delete && supportsTrash(model))
  const selectable = contentSelection || Boolean(canTag && bootstrap?.permissions?.includes('tags:bulk'))
  const canImport = transferImport && mutationsAllowed && stage === 'draft' && (writable || actions.create && model.publishing)
  const canArrange = stage === 'draft' && mutationsAllowed && model.lifecycle?.actions?.update !== false && (model.access?.organize === true || model.access?.update !== false)
  const canManageHierarchy = model.hierarchy && canArrange && adminSettings
  const canOrganize = (model.hierarchy || model.orderable) && canArrange && (adminSettings || model.access?.organize === true)
  const hierarchyScope = hierarchy && <HierarchyScope mode={hierarchy.mode} locale={treeLocale === allLocaleOption ? undefined : treeLocale} metadata={localeMetadata} />
  const remembered = useMemo(() => persistSelection ? readSelection(selectionKey) : {}, [selectionKey, persistSelection])
  const [selectionState, setSelectionState] = useState(() => ({ key: selectionKey, ids: remembered }))
  const selection = selectionState.key === selectionKey ? selectionState.ids : remembered
  const setSelection = (update: Record<string, boolean> | ((ids: Record<string, boolean>) => Record<string, boolean>)) => {
    setSelectionState(previous => ({ key: selectionKey,
      ids: typeof update === 'function' ? update(previous.key === selectionKey ? previous.ids : remembered) : update }))
  }
  const [requestPending, setRequestPending] = useState(false)
  const matchingRequest = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => matchingRequest.current?.abort(), [selectionKey, creating])
  const [editing, setEditing] = useState(false)
  const [cellLocale, setCellLocale] = useState('')
  const spreadsheetTitle = useRef<HTMLParagraphElement>(null)
  const actionsTrigger = useRef<HTMLButtonElement>(null)
  const restoreFocus = () => actionsTrigger.current?.focus()
  const sheet = useSpreadsheet({ model, client, open: editing && writable, onClose: () => setEditing(false), refresh })
  const [operation, setOperation] = useState<{ mode: 'bulk' | 'replace'; initialKind?: 'trash'; scope: 'selection' | 'matching'; ids: readonly string[] }>()
  const [transfer, setTransfer] = useState<{ open: boolean; mode: 'import' | 'export' }>({ open: false, mode: 'export' })
  const [contextRowId, setContextRowId] = useState<string>()
  const [notice, setNotice] = useState<unknown>()
  const [dragged, setDragged] = useState<string>()
  const orderPending = useRef(false)
  const selectedIds = Object.keys(selection).filter(id => selection[id])
  useEffect(() => {
    if (!persistSelection) return
    try {
      const now = Date.now()
      const current = JSON.parse(sessionStorage.getItem(selectionStorageKey) ?? '{}') as Record<string, { at: number; ids: string[] }>
      const recent = Object.entries(current).filter(([identity, value]) => identity !== selectionKey && value && now - value.at < 30 * 60_000)
        .sort(([, a], [, b]) => b.at - a.at).slice(0, 9)
      sessionStorage.setItem(selectionStorageKey, JSON.stringify(Object.fromEntries([...recent, [selectionKey, { at: now, ids: Object.keys(selection).filter(id => selection[id]) }]])))
    } catch { /* Selection remains available in the active table. */ }
  }, [selectionKey, selection, persistSelection])
  const changeSelection = (next: Record<string, boolean>) => {
    if (Object.values(next).filter(Boolean).length > collectionBatchLimit) { setNotice(message('collections.unavailable.selectionLimit', { limit: collectionBatchLimit })); return }
    if (refreshing || staleRows || listError || matchingRequest.current || creating || editing || operation) return
    setNotice(undefined); setSelection(Object.fromEntries(Object.keys(next).filter(id => next[id]).map(id => [id, true])))
  }
  const openMatchingReplace = async () => {
    if (matchingRequest.current || requestPending || refreshing) return
    const request = new AbortController()
    matchingRequest.current = request
    setRequestPending(true); setNotice(undefined)
    try {
      const ids = await resolveMatching(request.signal)
      if (request.signal.aborted) return
      if (!ids.length) { setNotice(message('collections.unavailable.noMatches')); return }
      setOperation({ mode: 'replace', ids, scope: 'matching' })
    } catch (error) {
      if (!request.signal.aborted) setNotice(error instanceof Error ? error : message('collections.unavailable.resolveFailed'))
    } finally { matchingRequest.current = null; setRequestPending(false) }
  }
  const finish = (records: readonly CollectionChangeRecord[], change: CollectionChange) => {
    const resolved = new Set(records.filter(record => record.outcome === 'committed' || ['completed', 'unchanged', 'unknown'].includes(record.status)).map(record => record.id))
    if (resolved.size) setSelection(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !resolved.has(id))))
    const affected = records.filter(record => record.outcome === 'committed' || ['completed', 'unknown', 'conflict'].includes(record.status)).map(record => record.id)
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
  const manual = Boolean(!model.orderable && model.manualOrderField && sort === model.manualOrderField)
  const orderScope = manual && writable && !staleRows && !listError && !query && !Object.keys(filters).length && !searchState.filterExpression?.length && !searchState.translation && !searchState.publication
    && (model.localization === 'none' || allLocales) && resultPage === 1 && totalDocs === result.results.length && !refreshing
  const ranks = orderScope && model.manualOrderField ? result.results.map(row => row[model.manualOrderField!]) : []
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
    const available = model.fields.filter(field => !field.sensitive && !field.encrypted && !field.admin?.condition)
    const scalar = available.filter(field =>
      ['text', 'textarea', 'identifier', 'number', 'checkbox', 'select', 'date', 'datetime'].includes(field.type))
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
  const columnIds = useMemo(() => [...new Set([titleField, ...fields.map(field => field.name), ...(canTag ? [tagColumnId] : []),
    ...(model.localization !== 'none' ? ['translations'] : []), ...(model.publishing && !allLocales ? ['publication-status'] : []), ...(model.timestamps?.updatedAt === false ? [] : ['updatedAt'])])],
    [allLocales, canTag, fields, model.localization, model.publishing, model.timestamps, titleField])
  const defaultColumnVisibility = useMemo(() => {
    const visibility: Record<string, boolean> = { [titleField]: true }
    for (const [index, field] of fields.entries()) {
      const configured = configuredColumns.get(field.name)
      const defaultVisible = field.type === 'assetUsage' ? field.name === 'cover' : !model.admin?.columns && index < 3
      visibility[field.name] = configured?.visible ?? defaultVisible
    }
    if (model.localization !== 'none') visibility.translations = true
    if (model.publishing && !allLocales) visibility['publication-status'] = true
    if (canTag) visibility[tagColumnId] = false
    if (model.timestamps?.updatedAt !== false) visibility.updatedAt = true
    return visibility
  }, [allLocales, canTag, configuredColumns, fields, model.admin?.columns, model.localization, model.publishing, model.timestamps, titleField])
  const preferences = useWorkspacePreferences(storageScope)
  const storedColumns = preferences.collectionColumnPreference(model.id, columnIds, defaultColumnVisibility, collectionFieldRenames(model.fields))
  const [columnOverride, setColumnOverride] = useState<typeof storedColumns>()
  const columnPreference = columnOverride ?? storedColumns
  const orderedColumnIds = [...new Set([...columnPreference.order.filter(id => columnIds.includes(id)), ...columnIds])]
  const tableColumnOrder = [...(selectable ? ['select'] : []), ...orderedColumnIds.filter(id => id !== 'updatedAt'),
    ...(canOrder ? ['manual-order'] : []), ...(columnIds.includes('updatedAt') ? ['updatedAt'] : []), rowActionsColumnId]
  const updateColumnPreference = (next: typeof storedColumns) => {
    const visibility = { ...defaultColumnVisibility, ...next.visibility, [titleField]: true }
    const order = [...new Set([...next.order.filter(id => columnIds.includes(id)), ...columnIds])]
    setColumnOverride({ visibility, order })
    preferences.setCollectionColumnPreference(model.id, { visibility, order })
  }
  const tagCell = useTagColumn({ model:model.id,locale,documentIds:result.results.map(doc => doc.id) }, Boolean(canTag && columnPreference.visibility[tagColumnId]))
  const rowData = useMemo(() => [...result.results], [result.results])
  const extensions = useDashboardExtensions()
  const cells = {
    field: (document: DashboardDocument, field: DashboardField | undefined, title: boolean, spreadsheet = false) => {
      if (spreadsheet && writable && field) {
        const targetLocale = allLocales ? cellLocale || undefined : locale
        const translationMissing = field.localized && targetLocale !== undefined &&
          result.lifecycle?.[document.id]?.locales.some(item => item.locale === targetLocale && item.working) === false
        return <SpreadsheetCell model={model} field={field} document={document} locale={targetLocale}
          referenceLocale={locale} sheet={sheet} allowEdit={!refreshing && !staleRows && !listError} translationMissing={translationMissing} />
      }
      const renderer = field && !spreadsheet
        ? extensions.flatMap(extension => extension.columns ?? []).find(column => column.model === model.id && column.field === field.name)
        : undefined
      if (renderer && field) return <renderer.component model={model.id} field={field.name} value={document[field.name]} documentId={document.id} />
      if (spreadsheet || !title) return formatCell(title ? getDocumentTitle(model, document) ?? document.id : field ? document[field.name] : undefined, t, i18n.language, field, !spreadsheet && field?.type === 'number')
      return <TruncatedText text={getDocumentTitle(model, document) ?? document.id} className="block max-w-64" />
    },
    translations: (document: DashboardDocument) => <><TranslationCount model={model} id={document.id} count={result.translations[document.id] ?? 0} locale={locale} stage={stage} />
      {result.coverage?.[document.id] && <span className="ml-1 text-xs">{t('editor.document.coverageShort', { ...result.coverage[document.id] })}</span>}</>,
    status: (document: DashboardDocument) => {
      const status = stage === 'published' ? document.localeId || model.localization === 'none' ? 'published' : 'missing' : result.lifecycle?.[document.id]?.status
      return status ? <DocumentStatus status={status} compact /> : '—'
    },
    order: (document: DashboardDocument) => {
      const index = result.results.findIndex(item => item.id === document.id)
      const source = dragged ? result.results.findIndex(item => item.id === dragged) : -1
      const canDrop = canOrder && source >= 0 && Math.abs(source - index) === 1
      const before = index > 0 ? result.results[index - 1] : undefined
      const after = index >= 0 ? result.results[index + 1] : undefined
      const title = getDocumentTitle(model, document) ?? document.id
      return <div data-table-row-control className="flex items-center gap-1" onDragOver={event => {
        if (canDrop) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' }
      }} onDrop={event => {
        const moved = result.results[source]
        if (!canDrop || !moved || event.dataTransfer.getData('text/plain') !== moved.id) return
        event.preventDefault(); setDragged(undefined); void move(moved, document)
      }}>
        <span draggable={canOrder && !requestPending} title={t('collections.ordering.dragAdjacent')} aria-hidden="true"
          className={`px-1 text-ui-fg-subtle ${requestPending ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'}`} onDragStart={event => {
            event.dataTransfer.setData('text/plain', document.id); event.dataTransfer.effectAllowed = 'move'; setDragged(document.id)
          }} onDragEnd={() => setDragged(undefined)}><Icon icon={icons.control.drag} /></span>
        <Tooltip content={t('collections.ordering.moveUp')}><IconButton size="small" variant="ghost" aria-label={t('collections.ordering.moveDocumentUp', { document: title })}
          disabled={requestPending || !before} onClick={() => void move(document, before)}><Icon icon={icons.control.moveUp} /></IconButton></Tooltip>
        <Tooltip content={t('collections.ordering.moveDown')}><IconButton size="small" variant="ghost" aria-label={t('collections.ordering.moveDocumentDown', { document: title })}
          disabled={requestPending || !after} onClick={() => void move(document, after)}><Icon icon={icons.control.moveDown} /></IconButton></Tooltip></div>
    },
    actions: actionsForRow,
  }
  const columns = useMemo(() => {
    const helper = createDataTableColumnHelper<DashboardDocument>()
    const title = model.fields.find(field => field.name === titleField)
    const titleConfig = configuredColumns.get(titleField)
    const titleLabel = titleConfig?.label ?? (model.titleField ? title?.label ?? humanize(titleField) : t('collections.table.document'))
    const width = (value: 'compact' | 'standard' | 'wide' | undefined) => value === 'compact' ? 96 : value === 'wide' ? 288 : 160
    const primary = helper.accessor(titleField, { header: titleLabel, size: width(titleConfig?.width), minSize: width(titleConfig?.width),
      enableHiding: false,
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
    const tags = canTag ? [helper.display({ id:tagColumnId,header:t('nativeTags.title'),cell:context => tagCell(context.row.original.id) })] : []
    const translated = model.localization !== 'none' ? [helper.display({ id: 'translations', header: t('collections.table.translations'), cell: context => <TranslationCell document={context.row.original} /> })] : []
    const status = model.publishing && !allLocales ? [helper.display({ id: 'publication-status', header: t('collections.table.status'), cell: context => <PublicationCell document={context.row.original} /> })] : []
    const updated = helper.accessor('updatedAt', { header: t('collections.table.updated'), enableSorting: true, cell: context => {
      const stamp = context.getValue()
      return stamp && formatDate(stamp, i18n.language)
    } })
    const ordering = canOrder ? [helper.display({ id: 'manual-order', header: t('collections.table.order'), cell: context => <OrderCell document={context.row.original} /> })] : []
    const actions = helper.display({ id: rowActionsColumnId, header: '', size: 52,
      cell: ({ row }) => <RowActionsCell document={row.original} title={getDocumentTitle(model, row.original) ?? row.original.id} /> })
    return [...(selectable ? [helper.select()] : []), primary, ...configuredFieldColumns, ...tags, ...translated, ...status, ...ordering, ...(model.timestamps?.updatedAt === false ? [] : [updated]), actions]
  }, [allLocales, canTag, tagCell, configuredColumns, fields, model, titleField, writable, selectable, canOrder, t, i18n.language])
  const sorting = { id: sort.replace(/^-/, ''), desc: sort.startsWith('-') }
  const publicationId = '$publication'
  const translationId = '$translation'
  const radio = (id: string, label: string, options: { value: string; label: string }[]): DataTableFilter => ({ id, label, type: 'radio', operators: ['eq'], options,
    validateCondition: condition => options.some(option => option.value === condition.value) })
  const filterable: DataTableFilter[] = []
  if (model.publishing && stage === 'draft') filterable.push(radio(publicationId, allLocales ? t('collections.filters.publicationForLocale', { locale: localeName(locale ?? '', localeMetadata) }) : t('collections.filters.publication'), [
    { value: 'draft', label: t('collections.filters.draftOnly') }, { value: 'published', label: t('collections.filters.publishedUnchanged') }, { value: 'modified', label: t('collections.filters.modifiedSincePublication') },
  ]))
  if (model.localization !== 'none') filterable.push(radio(translationId, allLocales ? t('collections.filters.translationForLocale', { locale: localeName(locale ?? '', localeMetadata) }) : t('collections.filters.translation'), [
    ...(stage === 'draft' && model.coverageSource ? groupedLocales(locales, localeMetadata)
      .filter(code => code !== model.coverageSource).flatMap(code => coverageStates.map(state => ({
        value: 'coverage:' + state + ':' + code,
        label: t('collections.filters.coverageLabel', { language: localeName(code, localeMetadata), state: t(`collections.filters.coverage.${state}`) }),
      }))) : []),
    { value: 'missing', label: t('collections.filters.missing') }, { value: 'exists', label: t('collections.filters.exists') },
    ...(model.publishing ? [{ value: 'published', label: t('collections.filters.published') }, { value: 'unpublished', label: t('collections.filters.unpublished') }] : []),
  ]))
  for (const field of model.fields) {
    if (!canFilterCollectionField(field)) continue
    const label = field.label ?? humanize(field.name)
    const definition = { id: field.name, label, operators: filterOperators(field),
      validateCondition: (condition: FilterCondition) => collectionFilterWhere(field, condition) !== undefined }
    if (field.type === 'checkbox') filterable.push({ ...definition, type: 'radio', options: [] })
    else if (field.type === 'select' && field.options?.length) filterable.push({ ...definition, type: 'select', options: [...field.options] })
    else if (isNumericCollectionField(field)) filterable.push({ ...definition, type: 'number', placeholder: t('collections.filters.enterNumber') })
    else if (field.type === 'date') filterable.push({ ...definition, type: 'date' })
    else if (field.type === 'datetime') filterable.push({ ...definition, type: 'datetime', placeholder: t('collections.filters.enterDateTime') })
    else if (field.type === 'relationship' && field.relationTo) {
      const target = field.relationTo
      filterable.push({ ...definition, type: 'relationship', renderValue: props => <RelationshipFilterValue
        {...props} client={client} model={target} stage={stage} locale={locale} fieldLabel={label} /> })
    } else filterable.push({ ...definition, type: 'string', placeholder: t('collections.filters.enterText') })
  }
  // Existing deep links can contain a field filter whose editor is no longer available.
  for (const id of Object.keys(filters)) {
    if (!filterable.some(filter => filter.id === id)) {
      const field = model.fields.find(item => item.name === id)
      filterable.push({ id, label: field?.label ?? humanize(id), type: 'string', appliedOnly: true,
        operator: field?.type === 'text' || field?.type === 'textarea' || field?.type === 'identifier' ? 'contains' : 'eq' })
    }
  }
  const legacy: FilterCondition[] = []
  const nativeFilters: DataTableFilteringState = {}
  if (searchState.publication) legacy.push({ field: publicationId, operator: 'eq', value: searchState.publication })
  if (searchState.translation) legacy.push({ field: translationId, operator: 'eq', value: searchState.translation })
  for (const [id, value] of Object.entries(filters)) {
    const field = model.fields.find(item => item.name === id)
    const condition = field && canFilterCollectionField(field) ? legacyFilterCondition(field, value) : undefined
    if (condition) legacy.push(condition)
    else nativeFilters[id] = value
  }
  const expression = prependFilterConditions(legacy, searchState.filterExpression ?? [])
  const editableFields = useMemo(() => model.fields.filter(field => field.name !== model.manualOrderField && collectionEditable(field)), [model])
  const registry = useContext(WorkspaceMenuActions)
  const workspaceActions = registry?.actions ?? []
  const canEditCells = writable && editableFields.length > 0
  const canReplace = writable && model.fields.some(field => field.name !== model.manualOrderField && replaceableText(field))
  const showTrash = stage === 'draft' && supportsTrash(model) && model.access?.trash !== false
  const pageBusy = refreshing || staleRows || Boolean(listError) || requestPending || creating || editing || Boolean(operation)
  const actionBlocked = hierarchyView || pageBusy
  const contextRow = rowData.find(row => row.id === contextRowId)
  function rowIdAt(target: EventTarget | null) {
    return target instanceof Element
      ? target.closest<HTMLTableRowElement>('tbody tr[data-table-row-id]')?.dataset.tableRowId
      : undefined
  }
  function actionsForRow(document: DashboardDocument): ComponentProps<typeof ContextActions>['actions'] {
    return [
      { label: t('collections.bulk.openDocument'), icon: icons.action.openExternal, run: () => openDocument(document.id) },
      ...(canTag && !actionBlocked ? [{ label:t('nativeTags.title'), icon:icons.action.edit, run:() => setTagRow(document.id) }] : []),
      ...(canReplace && document.recordCapabilities?.update !== false && !actionBlocked ? [{ label: t('collections.findReplace.title'), icon: icons.action.findReplace, run: () =>
        setOperation({ mode: 'replace', ids: [document.id], scope: 'selection' }) }] : []),
      ...(contentSelection && actions.delete && showTrash && document.recordCapabilities?.delete !== false && !actionBlocked ? [{ label: t('collections.bulk.moveToTrash'), icon: icons.action.delete, danger: true, run: () =>
        setOperation({ mode: 'bulk', initialKind: 'trash', ids: [document.id], scope: 'selection' }) }] : []),
    ]
  }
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
      enabled: canEditCells && !actionBlocked && result.results.length > 0, requires: 'write', run: () => setEditing(true) },
    { id: 'collection-replace-matching', label: 'collections.actions.findReplace', icon: icons.action.findReplace,
      enabled: canReplace && !actionBlocked && totalDocs > 0, requires: 'write', run: openMatchingReplace },
    { id: 'collection-bulk-edit', commandBarShortcut: 'B', label: 'collections.bulk.title', icon: icons.action.edit,
      enabled: contentSelection && !actionBlocked && selectedIds.length > 0, requires: 'write',
      run: () => setOperation({ mode: 'bulk', ids: selectedIds, scope: 'selection' }) },
    { id: 'collection-replace-selection', commandBarShortcut: 'R', label: 'collections.findReplace.selectedAction', icon: icons.action.findReplace,
      enabled: canReplace && !actionBlocked && selectedIds.length > 0, requires: 'write',
      run: () => setOperation({ mode: 'replace', ids: selectedIds, scope: 'selection' }) },
    { id: 'collection-deselect', commandBarShortcut: 'D', label: 'collections.selection.deselect', icon: icons.action.remove,
      enabled: selectable && !actionBlocked && selectedIds.length > 0, run: () => changeSelection({}) },
  ])
  const selectionCommands = [bulkAction, replaceSelection, deselect].flatMap(action => {
    if (!action || action.disabled || !action.commandBarShortcut) return []
    return [{ label: action === replaceSelection ? t('collections.findReplace.title') : action.label,
      shortcut: action.commandBarShortcut, icon: action.icon, action: command(action.run) }]
  })
  const instance = useDataTable<DashboardDocument>({
    perspectives: { id: `content.collection.${model.id}` },
    commands: selectionCommands,
    autoResetPageIndex: false,
    ...(selectable ? { rowSelection: { state: selection, onRowSelectionChange: changeSelection,
      enableRowSelection: !actionBlocked } } : {}),
    data: rowData, columns, getRowId: row => row.id, rowCount: totalDocs,
    onRowClick: (_event, row) => openDocument(row.id),
    columnVisibility: { state: columnPreference.visibility, onColumnVisibilityChange: visibility => updateColumnPreference({
      visibility: { ...defaultColumnVisibility, ...visibility, [titleField]: true }, order: columnPreference.order,
    }) },
    columnOrder: { state: tableColumnOrder, onColumnOrderChange: order => updateColumnPreference({
      visibility: columnPreference.visibility, order: order.filter(id => columnIds.includes(id)),
    }) },
    ...(model.searchable !== false ? { search: { state: query, onSearchChange: onSearch, debounce: 300 } } : {}),
    sorting: { state: sorting, onSortingChange: next => onSort(next ? next.desc ? `-${next.id}` : next.id : defaultCollectionSort(model)) },
    pagination: { state: { pageIndex: page - 1, pageSize: pageLimit }, onPaginationChange: next => onPage(next.pageIndex + 1) },
    filtering: { state: nativeFilters, expression, onFilteringChange: (next, conditions) => {
      const fields = Object.fromEntries(Object.entries(next).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      setNotice(undefined)
      onQueryChange({ filters: Object.keys(fields).length ? fields : undefined,
        filterExpression: conditions.length ? conditions : undefined, translation: undefined, publication: undefined })
    } },
    onPerspectiveColumnsChange: columns => updateColumnPreference({ visibility: { ...columns.visibility }, order: [...columns.order] }),
    onPerspectiveQueryChange: (next, ordering, conditions) => {
      const fields = Object.fromEntries(Object.entries(next).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      onQueryChange({ filters: Object.keys(fields).length ? fields : undefined, filterExpression: conditions.length ? conditions : undefined,
        sort: ordering ? ordering.desc ? `-${ordering.id}` : ordering.id : defaultCollectionSort(model), translation: undefined, publication: undefined, savedView: undefined })
    },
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
    data: rowData, columns: spreadsheetColumns, getRowId: row => row.id, rowCount: totalDocs,
    sorting: { state: sorting, onSortingChange: next => { if (sheet.commit()) onSort(next ? next.desc ? `-${next.id}` : next.id : defaultCollectionSort(model)) } },
    pagination: { state: { pageIndex: (staleRows ? resultPage : page) - 1, pageSize: pageLimit },
      onPaginationChange: next => { if (sheet.commit()) onPage(next.pageIndex + 1) } },
  })
  const paginationLabels = {
    of: t('collections.table.pagination.of'),
    results: t('collections.table.pagination.results', { count: totalDocs }),
    pages: t('collections.table.pagination.pages', { count: Math.max(1, totalPages) }),
    prev: t('collections.table.pagination.previous'),
    next: t('collections.table.pagination.next'),
  }
  const savedViews = storageScope ? <SavedViews key={JSON.stringify([storageScope, model.id])} storageScope={storageScope} modelId={model.id}
    fields={model.fields} columns={columnIds} publicationAvailable={model.publishing && stage === 'draft'}
    translationAvailable={model.localization !== 'none'} publicationTranslationAvailable={model.publishing} selected={selectedView}
    legacyKey={savedViewKey} value={{ ...searchState, columnVisibility: columnPreference.visibility, columnOrder: columnPreference.order }}
    onApply={(view, savedView) => {
      if (view.columnVisibility || view.columnOrder) {
        updateColumnPreference({ visibility: { ...defaultColumnVisibility, ...view.columnVisibility, [titleField]: true },
          order: [...(view.columnOrder ?? columnPreference.order)] })
      } else if (!savedView) updateColumnPreference({ visibility: defaultColumnVisibility, order: columnIds })
      onQueryChange({ q: view.q, filters: view.filters, filterExpression: view.filterExpression, sort: view.sort, translation: view.translation,
        publication: model.publishing ? view.publication : undefined, savedView })
    }} /> : null
  const viewSwitcher = !searchState.tags && model.hierarchy && <ToggleGroup size="sm" variant="outline" spacing={0}
    value={[hierarchyView ? 'tree' : 'table']} aria-label={t('hierarchy.viewMode')} onValueChange={([view]) => {
      if (view === 'tree' || view === 'table') onViewChange(view === 'tree' ? view : undefined)
    }}>
    <ToggleGroupItem type="button" value="table"><Icon icon={icons.editor.table} />{t('hierarchy.table')}</ToggleGroupItem>
    <ToggleGroupItem type="button" value="tree"><Icon icon={icons.content.tree} />{t('hierarchy.tree')}</ToggleGroupItem>
  </ToggleGroup>
  const organizeLabel = t('hierarchy.organizeAction')
  const organizeAction = canOrganize && <Button id="collection-organize-trigger" type="button" size="sm" variant="secondary" onClick={onOrganize}
    disabled={Boolean(model.hierarchy && (!hierarchy || needsHierarchyLocale))}><Icon icon={icons.action.configure} />{organizeLabel}</Button>
  const toolbarControls = new Map<string, ReactNode>([
    ['views', <span key="views">{savedViews}</span>],
    ['perspectives', <DataTable.Perspectives key="perspectives" />],
  ])
  const orderedToolbarControls = collectionLayout.resolved.zones.main?.map(entry => toolbarControls.get(entry.id))
  const visibleSorts = new Set(instance.getAllColumns().filter(column => column.getIsVisible() && column.getCanSort()).map(column => column.id))
  const otherSorts = [
    { id: 'id', label: t('collections.table.documentId') },
    ...(model.timestamps?.createdAt === false ? [] : [{ id: 'createdAt', label: t('collections.table.created') }]),
    ...(model.timestamps?.updatedAt === false ? [] : [{ id: 'updatedAt', label: t('collections.table.updated') }]),
    ...collectionSortFields(model.fields),
  ].filter(field => !visibleSorts.has(field.id))
  const sortingByOtherField = otherSorts.some(field => field.id === sorting.id)
  const customizeLayout = !hierarchyView && collectionLayout.available
  const hasCollectionActions = customizeLayout || model.hierarchy || model.orderable || showTrash || workspaceActions.length > 0 ||
    !hierarchyView && (canEditCells || canReplace || writable && model.manualOrderField && !model.orderable || otherSorts.length > 0) || transferEnabled
  const titleActions = hasCollectionActions && <DropdownMenu>
    <DropdownMenu.Trigger asChild>
      <IconButton ref={actionsTrigger} type="button" size="small" variant="ghost" aria-label={t('collections.actions.collection')}>
        <Icon icon={icons.control.menu} />
      </IconButton>
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="start" className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5" onCloseAutoFocus={event => { if (editing) event.preventDefault() }}>
      <WorkspaceMenuItems actions={[...workspaceActions, ...(!hierarchyView && canEditCells ? [editCells!] : []), ...(!hierarchyView && canReplace ? [replaceMatching!] : [])]} disabled={pageBusy} />
      {customizeLayout && <DropdownMenu.Item disabled={!collectionLayout.canEdit || collectionLayout.editing} onSelect={collectionLayout.startEditing}>
        <Icon icon={icons.action.configure} />{t('navigation.layout.customize')}
      </DropdownMenu.Item>}
      {model.hierarchy && adminSettings && <DropdownMenu.Item disabled={!canManageHierarchy || !hierarchy} onSelect={() => setHierarchySettings(true)}>
        <Icon icon={icons.navigation.settings} />{t('hierarchy.settings.title')}
      </DropdownMenu.Item>}
      {transferEnabled && (transferExport || canImport) && <><DropdownMenu.Separator />
        {canImport && <DropdownMenu.Item disabled={actionBlocked} onSelect={() => setTransfer({ open: true, mode: 'import' })}>{t('collections.transfer.importTitle')}</DropdownMenu.Item>}
        {transferExport && <DropdownMenu.Item disabled={actionBlocked} onSelect={() => setTransfer({ open: true, mode: 'export' })}>{t('collections.transfer.exportTitle')}</DropdownMenu.Item>}
      </>}
      {!hierarchyView && writable && model.manualOrderField && !model.orderable && <DropdownMenu.Item disabled={actionBlocked}
        onSelect={() => onSort(manual ? defaultCollectionSort(model) : model.manualOrderField!)}>
        <Icon icon={icons.control.sort} /> {manual ? t('collections.actions.sortUpdated') : t('collections.actions.manualOrder')}
      </DropdownMenu.Item>}
      {showTrash && <DropdownMenu.Item asChild>
        <Link to={dashboardRoutes.trash} search={{ stage: 'draft', model: model.id }} state={{ collectionNavigation: navigation }}>
          <Icon icon={icons.action.delete} /> {t('collections.actions.viewTrash')}
        </Link>
      </DropdownMenu.Item>}
      {!hierarchyView && otherSorts.length > 0 && <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger disabled={creating || editing}><Icon icon={icons.control.sort} />{t('collections.table.sortOtherFields')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className={`p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5 max-h-[var(--available-height)]`}>
          <DropdownMenu.RadioGroup value={sortingByOtherField ? sorting.id : ''} onValueChange={id => instance.setSorting({ id, desc: sorting.desc })}>
            {otherSorts.map(field => <DropdownMenu.RadioItem key={field.id} value={field.id}><Icon icon={icons.control.sort} />{field.label}</DropdownMenu.RadioItem>)}
          </DropdownMenu.RadioGroup>
          {sortingByOtherField && <>
            <DropdownMenu.Separator />
            <DropdownMenu.RadioGroup value={sorting.desc ? 'desc' : 'asc'} onValueChange={value => instance.setSorting({ id: sorting.id, desc: value === 'desc' })}>
              <DropdownMenu.RadioItem value="asc"><Icon icon={icons.control.sortAscending} />{t('collections.table.ascending')}</DropdownMenu.RadioItem>
              <DropdownMenu.RadioItem value="desc"><Icon icon={icons.control.sortDescending} />{t('collections.table.descending')}</DropdownMenu.RadioItem>
            </DropdownMenu.RadioGroup>
          </>}
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>}
    </DropdownMenu.Content>
  </DropdownMenu>
  const beforeTable = <>
    {collectionLayout.editing ? collectionLayout.editor : collectionLayout.available && collectionLayout.layouts.isError &&
      <InlineError error={collectionLayout.layouts.error} retry={() => void collectionLayout.layouts.refetch()} />}
    {!editing && !staleRows && listError}
    {manual && writable && !canOrder && !refreshing && !listError && <Text size="small" className="text-ui-fg-subtle">
      {t(orderScope && !ranksReady ? 'collections.ordering.invalidRanks'
        : model.localization !== 'none' && !allLocales ? 'collections.ordering.unavailableAllLocales' : 'collections.ordering.unavailable')}
    </Text>}
    {notice !== undefined && <Text size="small" role="status" className="text-ui-fg-subtle">{messageText(t, notice)}</Text>}
  </>
  return <ListState.Provider value={{ model, result, page, setPage: onPage, setPageSize, filters, refreshing: updating,
    setFilters: fields => onQueryChange({ filters: fields, page: 1 }), selection: selectedIds,
    setSelection: ids => setSelection(Object.fromEntries(ids.map(id => [id, true]))), refresh: refetchList }}>
    <ViewRegion name="root">
    {tagRow && <ResourceTags model={model.id} documentIds={[tagRow]} locale={locale} initialOpen onClose={() => setTagRow(undefined)} />}
    {!actionBlocked && !!selectedIds.length && <ResourceTags model={model.id} documentIds={selectedIds} locale={locale} />}
    <InjectionZone name="collection.actions" context={{ model: model.id, stage, locale, canWrite: writable, view: 'collection', query, selection: selectedIds }} />
    <DataTable instance={instance}>
      {showHeading ? <ViewRegion name="header"><Page.Header><div className="min-w-0"><div className="flex min-w-0 flex-wrap items-center gap-2"><Page.Title>{model.labels?.plural ?? model.label}</Page.Title>{titleActions}</div><Page.Description>{model.description}</Page.Description></div><Page.Controls>{hierarchyScope || organizeAction || createAction ? <>{hierarchyScope}{organizeAction}{createAction}</> : undefined}</Page.Controls></Page.Header></ViewRegion> : undefined}
      <Page.Main className="grow"><DataView>
        <DataView.Toolbar><ViewRegion name="toolbar">
          <InjectionZone name="collection.toolbar" context={{ model: model.id, stage, locale, canWrite: writable, view: 'collection', query, selection: selectedIds }} />
          {children}
          <CollectionToolbar
          views={hierarchyView ? viewSwitcher : <>{viewSwitcher}{orderedToolbarControls}</>}
          search={hierarchyView && !needsHierarchyLocale ? <SearchInput aria-label={t('hierarchy.search')} value={treeSearch} onChange={event => setTreeSearch(event.target.value)} /> : undefined}
          searchLabel={!hierarchyView && model.titleField ? t('collections.table.searchDocuments') : undefined}
          tableMode={!hierarchyView} showFilters={!hierarchyView} refreshing={!hierarchyView && updating && !editing} /></ViewRegion></DataView.Toolbar>
        <DataView.Content>{hierarchyView ? undefined : beforeTable}
        <ViewRegion name={result.results.length || hierarchyView ? "content" : "empty"}>
          <InjectionZone name="collection.table" context={{ model: model.id, stage, locale, canWrite: writable, view: 'collection', query, selection: selectedIds }} />
          {hierarchyView
          ? hierarchyQuery.isError
            ? <ErrorPanel title={t('collections.unavailable.loadFailed')} error={hierarchyQuery.error} retrying={hierarchyQuery.isFetching} retry={() => void hierarchyQuery.refetch()} />
            : needsHierarchyLocale
              ? <Text size="small" role="status" className="px-6 py-10 text-center text-ui-fg-subtle">{t('hierarchy.chooseLocale')}</Text>
              : hierarchy
                ? <HierarchyTree nodes={hierarchy.nodes} label={model.labels?.plural ?? model.label} onOpen={openDocument} search={treeSearch} {...(canOrganize && dashboardActions(model).create ? { onCreateChild: createChild } : {})} />
                : <CollectionSkeleton label={t('hierarchy.tree')} />
          : staleRows ? !editing && listError : <CollectionCells.Provider value={cells}><ContextActions actions={contextRow ? actionsForRow(contextRow) : []}>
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
        </ContextActions></CollectionCells.Provider>}</ViewRegion>
      </DataView.Content>
        <DataView.Footer>{!hierarchyView && !staleRows && <ViewRegion name="pagination">
          {!actionBlocked && !registry?.paletteOpen && <TableSelectionCommandBar instance={instance} selectedLabel={count => t('collections.selection.selected', { count })} />}
          <DataTable.Pagination translations={paginationLabels} />
        </ViewRegion>}</DataView.Footer>
      </DataView></Page.Main>
    </DataTable>
    {hierarchySettings && hierarchyQuery.data && <HierarchySettings open={hierarchySettings} onOpenChange={setHierarchySettings} snapshot={hierarchyQuery.data} locales={locales} {...(locale ? { locale } : {})}
      onSave={input => client.setHierarchyMode(model.id, { ...input, ...(treeLocale ? { locale: treeLocale } : {}) }).then(snapshot => {
        queryClient.setQueryData(['dashboard', 'hierarchy', model.id, treeLocale, 'draft'], snapshot)
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'hierarchy', model.id] })
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] })
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'document', model.id] })
        return snapshot
      })} />}
    {editing && canEditCells && <FocusModal open onOpenChange={open => { if (!open) void sheet.leave() }}>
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
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border-base px-4 py-3">
              <FocusModal.Description ref={spreadsheetTitle} tabIndex={-1} className="text-sm text-ui-fg-subtle">{model.label}</FocusModal.Description>
              {allLocales && <Select size="small" value={cellLocale} onValueChange={value => { if (sheet.commit()) setCellLocale(value) }}>
                <Select.Trigger aria-label={t('collections.editCells.locale')} className="w-auto"><Select.Value placeholder={t('collections.editCells.chooseLocale')} /></Select.Trigger>
                <Select.Content>{groupedLocales(locales, localeMetadata).map(code => <Select.Item value={code} key={code} textValue={localeName(code, localeMetadata)}>
                  <LocaleLabel locale={code} metadata={localeMetadata} />
                </Select.Item>)}</Select.Content>
              </Select>}
              <Text size="xsmall" role="status" className="text-ui-fg-subtle">
                {sheet.saving ? t('collections.editCells.saving') : sheet.hasErrors ? t('collections.editCells.failed')
                  : sheet.uncommitted ? t('collections.editCells.uncommitted') : t('collections.editCells.saved')}
              </Text>
            </div>
            {listError && <div className="px-4">{listError}</div>}
            {staleRows ? <Text size="small" className="px-4 py-2 text-ui-fg-subtle">{t('collections.editCells.loadingPage')}</Text>
              : updating && <Text size="small" role="status" className="px-4 py-2 text-ui-fg-subtle">{t('collections.table.updating')}</Text>}
            <CollectionCells.Provider value={{ ...cells, field: (document, field, title) => cells.field(document, field, title, true) }}>
              <DataTable.Table appearance="grid" />
            </CollectionCells.Provider>
            <DataTable.Pagination appearance="grid" translations={paginationLabels} />
          </DataTable>
        </FocusModal.Body>
      </FocusModal.Content>
    </FocusModal>}
    {operation && <CollectionOperations model={model} client={client} mode={operation.mode} initialKind={operation.initialKind} ids={operation.ids} scope={operation.scope} locales={locales}
      activeLocale={allLocales ? undefined : locale} localeMetadata={localeMetadata}
      onClose={() => setOperation(undefined)} onResults={finish} openDocument={openDocument} restoreFocus={restoreFocus} />}
    {transferEnabled && ContentTransferDrawer && <ContentTransferDrawer client={client} model={model} stage={stage} allLocales={allLocales} ids={selectedIds} locales={locales} {...(!allLocales && locale ? { locale } : {})} where={transferWhere} publication={transferPublication} translation={transferTranslation} open={transfer.open} mode={transfer.mode} onOpenChange={open => setTransfer(current => ({ ...current, open }))} onImported={() => { void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model.id] }) }} />}
    </ViewRegion>
  </ListState.Provider>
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
  const visible = groupedLocales(locales, bootstrap.data?.localeMetadata).filter(code => `${code} ${localeName(code, bootstrap.data?.localeMetadata)}`.toLowerCase().includes(filter.toLowerCase()))
  return <Popover open={open} onOpenChange={setOpen}><Popover.Trigger asChild><Button type="button" size="sm" variant="secondary" className="font-normal tabular-nums" aria-label={t('collections.translationCount.label', { count, total: locales.length })}>{t('collections.translationCount.fraction', { available: count, configured: locales.length })}</Button></Popover.Trigger><Popover.Content align="start" className="w-[min(310px,calc(100vw-24px))]"><div className="mb-3 grid gap-1 text-sm [&>span]:text-ui-fg-subtle"><strong className="font-normal">{t('collections.translationCount.title')}</strong><span>{t('collections.translationCount.summary', { available: count, configured: locales.length })}</span></div><SearchInput className="mb-2" aria-label={t('collections.translationCount.searchLanguages')} value={filter} onChange={event => setFilter(event.target.value)} />{details.isError ? <InlineError error={details.error} retry={() => void details.refetch()} /> : !details.data ? <div className="grid gap-2"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /></div> : <div className="max-h-[min(380px,55vh)] overflow-auto overscroll-contain">{visible.map(code => { const status = stage === 'published' ? lifecycle.get(code)?.published ? 'published' : 'missing' : lifecycle.get(code)?.status ?? (available.has(code) ? 'draft' : 'missing'); return <Link key={code} to={dashboardRoutes.document} params={{ model: model.id, id }} search={{ locale: code, stage }} className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-ui-bg-subtle data-[current=true]:bg-ui-bg-subtle focus-visible:ring-3 focus-visible:ring-ui-border-interactive/30 [&>span:first-child]:grid [&_small]:text-ui-fg-subtle" data-current={code === locale} onClick={() => setOpen(false)}><span><strong className="font-normal"><LocaleLabel locale={code} metadata={bootstrap.data?.localeMetadata} /></strong><small>{code}</small></span><span className="text-xs text-ui-fg-subtle data-[status=published]:text-ui-tag-green-text data-[status=modified]:text-ui-fg-interactive" data-status={status}>{t(`collections.translationCount.status.${status}`)}</span></Link> })}</div>}</Popover.Content></Popover>
}

function formatCell(value: unknown, t: ReturnType<typeof useTranslation<'dashboard'>>['t'], language: string, field?: DashboardField, numeric = false): UI {
  const label = typeof value === 'boolean' ? t(value ? 'collections.filters.yes' : 'collections.filters.no')
    : typeof value === 'string' && (field?.type === 'date' || field?.type === 'datetime') ? formatDate(value, language)
      : field?.options?.find(option => option.value === value)?.label ?? displayValue(value, t)
  return <TruncatedText text={label} className={numeric ? 'block text-end tabular-nums' : 'block max-w-56'} />
}

export function CollectionView({ model }: { model: string }) {
  return <Page className="grow"><ModelTable model={model} routeOutlet showHeading /></Page>
}
