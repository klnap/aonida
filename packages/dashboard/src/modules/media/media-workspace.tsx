import { editorialMenuDensity } from '../content/editorial-components.js'
import { MediaGalleryLayout } from './media-gallery-layout.js'
import { formatFileSize } from '../../components/dashboard-format.js'
import { usePageActions, WorkspaceMenuActions } from '../../components/workspace-menu-actions.js'
import { CollectionLayout, CollectionToolbar } from '../content/collection-surface.js'
import { PageHeading } from '../content/editorial-components.js'
import { ErrorPanel, InlineError } from '../../components/dashboard-states.js'
import { isUnavailableResource } from '../../core/workspace/workspace-access.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { IconLayoutGrid as GridLayout } from '@tabler/icons-react'
import { icons } from '../../components/icons.js'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../components/ui/alert-dialog.js'
import { Button } from '../../components/ui/button.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Popover } from "../../components/ui/popover.js"
import { Select } from "../../components/ui/select.js"
import { Text } from '../../components/ui/typography.js'
import { DataTable } from '../../components/data-table.js'
import { TruncatedText } from '../../components/truncated-text.js'
import { Empty, EmptyHeader, EmptyTitle } from '../../components/ui/empty.js'
import { createDataTableColumnHelper } from '../../components/data-table.js'
import { useDataTable } from '../../components/data-table.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import type { DataTableFilter } from '../../components/data-table.js'
import { SelectionCommandBar } from '../content/selection-command-bar.js'
import { mediaKinds } from '@aonida/backend/browser'
import type { MediaCatalogEntry, MediaDeleteResult, MediaIdentity, MediaKind, MediaSort } from '@aonida/backend/browser'
import type { DashboardClient } from '../../core/api/client.js'
import type { DashboardBootstrap } from '@aonida/backend/dashboard-contract'
import { MediaUploadAction } from './media-upload-queue.js'
import { MediaInspector } from './media-inspector.js'
import { MediaThumbnail } from './media-preview.js'
import { mediaCatalogOptions, mediaKey, mediaPageSize as limit, mediaQueryKey, mediaUsageKey } from '../../core/api/media-state.js'
import type { MediaViewState } from '../../core/api/media-state.js'
import { dashboardErrorCode, dashboardErrorReason, isDashboardMessage, message, messageText, operationMessageText } from '../../i18n/errors.js'
import { DashboardRequestError } from '@aonida/backend/dashboard-contract'

export type MediaSelection = ReadonlyMap<string, MediaIdentity & { readonly filename?: string }>
type Props = {
  client: DashboardClient
  bootstrap: DashboardBootstrap
  mode: 'library' | 'single' | 'multiple'
  allowedModels?: readonly string[] | undefined
  allowedKinds?: readonly MediaKind[] | undefined
  maxSelection?: number
  droppedFiles?: readonly File[] | undefined
  onAssetUploaded?: ((asset: MediaIdentity) => void) | undefined
  onUploadBusy?: ((busy: boolean) => void) | undefined
  state: MediaViewState
  onStateChange(state: MediaViewState, replace?: boolean): void
  selection: MediaSelection
  onSelectionChange(next: MediaSelection): void
  onNestedModal?(open: boolean): void
  onOpenAsset?(asset: MediaIdentity): void
}
const sorts = [
  ['-createdAt', 'newest'], ['createdAt', 'oldest'], ['filename', 'filenameAsc'],
  ['-filename', 'filenameDesc'], ['size', 'smallest'], ['-size', 'largest'],
] as const

export function MediaWorkspace(props: Props) {
  const { t, i18n } = useTranslation('dashboard')
  const { client, bootstrap, mode, allowedModels, allowedKinds, state, onStateChange, selection, onSelectionChange } = props
  const library = mode === 'library'
  const registry = useContext(WorkspaceMenuActions)
  const writable = bootstrap.mutationsAllowed === true
  const multiple = mode !== 'single'
  const maxSelection = props.maxSelection ?? Infinity
  const models = bootstrap.models.filter(model => model.upload && (!allowedModels || allowedModels.includes(model.id)))
  const collection = models.find(model => model.id === state.collection)?.id
  const uploadModels = models.filter(model => !allowedKinds || model.upload!.mimeTypes.some(mime => {
    if (mime === '*/*') return true
    const major = mime.split('/')[0]
    const kind = major === 'image' || major === 'video' || major === 'audio' ? major : 'file'
    return allowedKinds.includes(kind)
  }))
  const [pendingFilters, setPendingFilters] = useState<readonly string[]>([])
  const [uploadOpen, setUploadOpen] = useState(Boolean(props.droppedFiles?.length))
  const [nestedModal, setNestedModal] = useState(false)
  const [inspection, setInspection] = useState<{ asset: MediaCatalogEntry; placement: 'drawer' | 'panel' }>()
  const active = inspection?.asset
  const inspectorPlacement = inspection?.placement
  const [pendingDeletion, setPendingDeletion] = useState<readonly MediaIdentity[]>([])
  const [deleting, setDeleting] = useState(false)
  const deletionInFlight = useRef(false)
  const [results, setResults] = useState<readonly (MediaDeleteResult & { filename?: string })[]>([])
  const [mutationError, setMutationError] = useState<unknown>()
  const queryClient = useQueryClient()
  const page = state.page ?? 1
  const kinds = mediaKinds.filter(kind => !allowedKinds || allowedKinds.includes(kind))
  const selectedKind = state.kind && kinds.includes(state.kind) ? state.kind : undefined
  const { invalidRange, options } = mediaCatalogOptions(client, state, models.map(model => model.id), allowedKinds)
  const query = useQuery({ ...options, placeholderData: (previous, previousQuery) => {
    const old = previousQuery?.queryKey[2]
    if (!old || old.models.some(model => !models.some(candidate => candidate.id === model))) return undefined
    if (allowedKinds && (!old.kinds || old.kinds.some(kind => !allowedKinds.includes(kind)))) return undefined
    return models.length > 0 ? previous : undefined
  } })
  const catalog = isUnavailableResource(query.error) ? undefined : query.data
  const docs = catalog?.docs ?? []
  const total = catalog?.total ?? 0
  const maxPage = Math.max(1, Math.ceil(total / limit))
  const rowsCurrent = Boolean(catalog) && !query.isError && !query.isPlaceholderData && !invalidRange
  useEffect(() => {
    if (rowsCurrent && page > maxPage) onStateChange({ ...state, page: maxPage }, true)
  }, [maxPage, onStateChange, page, rowsCurrent, state])

  function update<K extends keyof MediaViewState>(key: K, value?: MediaViewState[K]) {
    const next = { ...state }
    if (key !== 'view' && key !== 'page') delete next.page
    if (value === undefined || value === '') delete next[key]
    else Object.assign(next, { [key]: value })
    onStateChange(next)
  }
  const selectable = (asset: MediaCatalogEntry) => rowsCurrent && (library || !!asset.file)
  function toggle(asset: MediaCatalogEntry, checked = !selection.has(mediaKey(asset))) {
    if (!selectable(asset)) return
    const next = multiple ? new Map(selection) : new Map()
    if (checked && next.size >= maxSelection && !next.has(mediaKey(asset))) {
      setMutationError(message('media.gallery.selectionLimit', { count: maxSelection }))
      return
    }
    if (checked) next.set(mediaKey(asset), asset)
    else next.delete(mediaKey(asset))
    onSelectionChange(next)
  }
  function togglePage(checked: boolean) {
    const next = new Map(selection)
    for (const asset of docs) if (selectable(asset)) {
      if (checked) {
        if (next.size < maxSelection || next.has(mediaKey(asset))) next.set(mediaKey(asset), asset)
      } else next.delete(mediaKey(asset))
    }
    if (checked && docs.some(asset => selectable(asset) && !next.has(mediaKey(asset)))) setMutationError(message('media.gallery.selectionLimit', { count: maxSelection }))
    onSelectionChange(next)
  }
  function inspect(asset: MediaCatalogEntry) {
    const breakpoint = library ? '(width < 80rem)' : '(max-width: 840px)'
    // Keep the inspector and any open edit mounted while the viewport changes.
    setInspection({ asset, placement: window.matchMedia(breakpoint).matches ? 'drawer' : 'panel' })
  }
  function activate(asset: MediaCatalogEntry) {
    if (!rowsCurrent) return
    if (library && props.onOpenAsset) props.onOpenAsset(asset)
    else {
      inspect(asset)
      if (!library) toggle(asset, true)
    }
  }
  const inspectorOwnsKeyboard = uploadOpen || nestedModal || inspectorPlacement === 'drawer'
  const [deleteSelection, clearSelection] = usePageActions([
    { id: 'media-delete-selection', label: 'media.delete', icon: icons.action.delete, commandBarShortcut: 'D', requires: 'write',
      enabled: library && writable && rowsCurrent && selection.size > 0 && !pendingDeletion.length && !deleting && !inspectorOwnsKeyboard,
      run: () => setPendingDeletion([...selection.values()]) },
    { id: 'media-clear-selection', label: 'media.clearSelection', commandBarShortcut: 'Escape',
      enabled: library && selection.size > 0 && !pendingDeletion.length && !deleting && !inspectorOwnsKeyboard,
      run: () => onSelectionChange(new Map()) },
  ], library)
  async function remove() {
    if (!library || !writable || !rowsCurrent || deletionInFlight.current || pendingDeletion.length === 0) return
    deletionInFlight.current = true
    setDeleting(true)
    setMutationError(undefined)
    try {
      const nextResults = await client.deleteAssets(pendingDeletion.map(({ model, id }) => ({ model, id })))
      setResults(nextResults.map(item => {
        const name = selection.get(mediaKey(item))?.filename ?? docs.find(asset => mediaKey(asset) === mediaKey(item))?.filename ?? (active && mediaKey(active) === mediaKey(item) ? active.filename : undefined)
        return { ...item, ...(name ? { filename: name } : {}) }
      }))
      const removed = new Set(nextResults.filter(result => result.status === 'deleted' || result.status === 'pending').map(mediaKey))
      onSelectionChange(new Map([...selection].filter(([key]) => !removed.has(key))))
      if (active && removed.has(mediaKey(active))) setInspection(undefined)
      await refresh()
      for (const model of new Set(removed.size ? nextResults.map(result => result.model) : [])) {
        void queryClient.invalidateQueries({ queryKey: ['dashboard', 'collection', model] })
      }
      void queryClient.invalidateQueries({ queryKey: mediaUsageKey })
    } catch (error) {
      if (error instanceof DashboardRequestError && (error.status === 0 || error.status === 408 || error.status >= 500 || error.code === 'INVALID_RESPONSE')) {
        setMutationError(message('media.deleteResultMessages.outcomeUnknown'))
        void refresh()
      } else setMutationError(error instanceof DashboardRequestError || isDashboardMessage(error) ? error : message('media.deleteFailed'))
    } finally { deletionInFlight.current = false; setDeleting(false); setPendingDeletion([]) }
  }
  const refresh = () => queryClient.invalidateQueries({ queryKey: mediaQueryKey })
  const outside = [...selection.keys()].filter(key => !docs.some(doc => mediaKey(doc) === key)).length
  const activeResolved = active && !isUnavailableResource(query.error) && models.some(model => model.id === active.model)
    ? docs.find(item => mediaKey(item) === mediaKey(active)) ?? active : undefined
  const eligible = docs.filter(selectable)
  const allSelected = eligible.length > 0 && eligible.every(asset => selection.has(mediaKey(asset)))
  const table = state.view === 'list'
  const definitions: readonly MediaFilterDefinition[] = [
    ...(models.length > 1 ? [{ id: 'collection', label: t('media.collection'), options: models.map(model => ({ value: model.id, label: model.label })) } satisfies MediaFilterDefinition] : []),
    ...(kinds.length > 1 ? [{ id: 'kind', label: t('media.mediaType'), options: kinds.map(kind => ({ value: kind, label: t(`media.kindNames.${kind}`) })) } satisfies MediaFilterDefinition] : []),
    { id: 'from', label: t('media.fromDate'), input: 'date' },
    { id: 'to', label: t('media.toDate'), input: 'date' },
    { id: 'minBytes', label: t('media.minBytes'), input: 'number' },
    { id: 'maxBytes', label: t('media.maxBytes'), input: 'number' },
  ]
  const filterValues: Record<string, string | number | null> = {}
  for (const { id } of definitions) {
    const value = id === 'collection' ? collection : id === 'kind' ? selectedKind : state[id]
    if (value !== undefined) filterValues[id] = value
    else if (pendingFilters.includes(id)) filterValues[id] = null
  }
  const hasFilters = Object.values(filterValues).some(value => value != null)
  const instance = useMediaTable({
    docs, client, models, state, selection, activate, toggle, selectable, library, rowsCurrent, definitions, filterValues,
    onDelete: writable ? asset => setPendingDeletion([asset]) : undefined,
    onSort: sort => update('sort', sort),
    onSearch: value => update('q', value.trim() || undefined),
    onFilters: next => {
      setPendingFilters(Object.keys(next).filter(key => next[key] === null))
      const { collection, kind, from, to, minBytes, maxBytes, page: _page, ...rest } = state
      const model = models.find(candidate => candidate.id === next.collection)?.id
      const mediaKind = kinds.find(candidate => candidate === next.kind)
      const nextState: MediaViewState = {
        ...rest, ...(model ? { collection: model } : {}), ...(mediaKind ? { kind: mediaKind } : {}),
        ...(typeof next.from === 'string' ? { from: next.from } : {}), ...(typeof next.to === 'string' ? { to: next.to } : {}),
        ...(typeof next.minBytes === 'number' ? { minBytes: next.minBytes } : {}), ...(typeof next.maxBytes === 'number' ? { maxBytes: next.maxBytes } : {}),
      }
      if (collection === nextState.collection && kind === nextState.kind && from === nextState.from && to === nextState.to &&
          minBytes === nextState.minBytes && maxBytes === nextState.maxBytes) return
      onStateChange(nextState)
    },
  })
  const deleteResultMessages = {
    assetReferenced: t('media.deleteResultMessages.assetReferenced'),
    outcomeUnknown: t('media.deleteResultMessages.outcomeUnknown'),
    operationFailed: t('media.deleteResultMessages.operationFailed'),
  }
  const deleteResultMessage = (item: MediaDeleteResult) => {
    const fallback = item.reason ? deleteResultMessages[item.reason] : item.status === 'blocked'
      ? deleteResultMessages.assetReferenced : t('media.deleteFailed')
    const coded = dashboardErrorReason(t, item.errorReason, item.params) ?? (item.errorCode ? dashboardErrorCode(t, item.errorCode) : undefined) ?? fallback
    return operationMessageText(t, item.presentation, coded)
  }
  function tile(asset: MediaCatalogEntry, justified = false) {
    return <article key={mediaKey(asset)} className="group relative h-full min-w-0 overflow-hidden rounded-md bg-muted data-[selected=true]:ring-2 data-[selected=true]:ring-ring" data-selected={selection.has(mediaKey(asset))}>
      <button type="button" className={justified ? 'block h-full w-full focus-visible:ring-3 focus-visible:ring-ring/30' : 'block aspect-square w-full focus-visible:ring-3 focus-visible:ring-ring/30'} disabled={!rowsCurrent}
        aria-label={t('media.preview', { filename: asset.filename })} title={asset.filename} onClick={() => activate(asset)}>
        <MediaThumbnail asset={asset} client={client} fill />
      </button>
      <div className="absolute start-2 top-2 rounded-sm bg-background p-0.5">
        <Checkbox aria-label={t('media.selectAsset', { filename: asset.filename })} disabled={!selectable(asset)} checked={selection.has(mediaKey(asset))} onCheckedChange={value => toggle(asset, value === true)} />
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-background px-2 py-1 text-xs text-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[visible=true]:opacity-100" data-visible={!asset.file || asset.kind === 'audio' || asset.kind === 'file'}>
        <span className="block truncate">{asset.filename}</span>
      </div>
      {library && rowsCurrent && <div className="absolute end-1 top-1 rounded-sm bg-background"><MediaRowActions asset={asset} activate={activate} onDelete={writable ? () => setPendingDeletion([asset]) : undefined} /></div>}
    </article>
  }
  const assetsContent = <div className="min-w-0">
        {query.isError && catalog && <InlineError error={message('media.refreshFailed')} detail={query.error}
          retrying={query.isFetching} retry={() => void query.refetch()} />}
        {query.isFetching && catalog && !query.isError && (!query.isPlaceholderData || docs.length > 0) && <Text size="small" role="status" className="text-muted-foreground">{t('media.updating')}</Text>}
        {invalidRange ? <Text size="small" role="alert" className="text-destructive">{t('media.invalidRange')}</Text> :
          query.isError && !catalog ? <ErrorPanel title={t('media.loadFailed')} error={query.error} retrying={query.isFetching} retry={() => void query.refetch()} /> :
          !models.length ? <Empty className="min-h-28 gap-2 rounded-lg border border-border bg-muted/30 p-6 text-muted-foreground"><EmptyHeader><EmptyTitle className="text-sm font-medium tracking-normal">{t('media.noCollections')}</EmptyTitle></EmptyHeader></Empty> :
          query.isPending || (query.isPlaceholderData && !docs.length) ? <div role="status" aria-label={t('media.loading')} className={table
            ? 'grid gap-2 divide-y divide-border'
            : 'grid grid-cols-[repeat(auto-fill,minmax(min(126px,100%),1fr))] gap-2.5 md:grid-cols-[repeat(auto-fill,minmax(min(150px,100%),1fr))]'}>
            {Array.from({ length: 8 }, (_, i) => <Skeleton className={table ? 'h-10 w-full' : 'aspect-square w-full'} key={i} />)}
          </div> :
          !docs.length ? query.isError ? null : <Empty className="min-h-28 gap-2 rounded-lg border border-border bg-muted/30 p-6 text-muted-foreground"><EmptyHeader><EmptyTitle className="text-sm font-medium tracking-normal">{state.q || hasFilters ? t('media.noMatches') : t('media.noAssets')}</EmptyTitle></EmptyHeader></Empty> :
          <>
            {multiple && <div className="flex min-h-8 items-center gap-3 text-sm [&>label]:inline-flex [&>label]:items-center [&>label]:gap-1.5">
              <label><Checkbox aria-label={t('media.selectPage')} disabled={!rowsCurrent} checked={allSelected} indeterminate={!allSelected && eligible.some(asset => selection.has(mediaKey(asset)))} onCheckedChange={value => togglePage(value === true)} /> {t('media.selectPage')}</label>
            </div>}
            {table ? <DataTable.Table /> :
              state.view === 'grid' ? <div className="grid grid-cols-[repeat(auto-fill,minmax(min(126px,100%),1fr))] gap-2 md:grid-cols-[repeat(auto-fill,minmax(min(150px,100%),1fr))]">{docs.map(asset => tile(asset))}</div> :
              <MediaGalleryLayout assets={docs}>{asset => tile(asset, true)}</MediaGalleryLayout>}
          </>}
        {catalog && !invalidRange && (table ? <DataTable.PaginationFooter
          results={docs.length ? t('media.assetRange', { from: (catalog.page - 1) * limit + 1, to: (catalog.page - 1) * limit + docs.length, count: total }) : t('media.assetCount', { count: total })}
          pages={t('media.page', { page: catalog.page, total: maxPage })} prev={t('collections.table.pagination.previous')} next={t('collections.table.pagination.next')}
          canPrevious={page > 1 && rowsCurrent} canNext={page < maxPage && rowsCurrent} onPrevious={() => update('page', page - 1)} onNext={() => update('page', page + 1)} />
          : <div className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm text-muted-foreground [&>div]:flex [&>div]:items-center [&>div]:gap-2">
          <span>{docs.length ? t('media.assetRange', { from: (catalog.page - 1) * limit + 1, to: (catalog.page - 1) * limit + docs.length, count: total }) : t('media.assetCount', { count: total })}</span>
          <div>
            <IconButton type="button" size="icon-sm" variant="default" aria-label={t('media.previousPage')} disabled={page <= 1 || !rowsCurrent} onClick={() => update('page', page - 1)}><icons.control.left /></IconButton>
            <span>{t('media.page', { page: catalog.page, total: maxPage })}</span>
            <IconButton type="button" size="icon-sm" variant="default" aria-label={t('media.nextPage')} disabled={page >= maxPage || !rowsCurrent} onClick={() => update('page', page + 1)}><icons.control.right /></IconButton>
          </div>
        </div>)}
      </div>
  const inspector = activeResolved && inspectorPlacement && <MediaInspector key={mediaKey(activeResolved)} asset={activeResolved} client={client} bootstrap={bootstrap} placement={inspectorPlacement}
        onClose={() => setInspection(undefined)} registerModal={open => { setNestedModal(open); props.onNestedModal?.(open) }}
        showRecord={library} onDelete={library && writable ? () => setPendingDeletion([activeResolved]) : undefined} />
  const toolbar = <CollectionToolbar instance={instance} searchLabel={t('media.search')} tableMode={table}
    filterRow={<div role="region" tabIndex={0} aria-label={t('media.activeFilters')}
      className="mt-2 flex max-w-full flex-nowrap gap-2 overflow-x-auto overscroll-x-contain py-1 focus-visible:ring-3 focus-visible:ring-ring/30">
      {definitions.map(definition => Object.hasOwn(filterValues, definition.id) && <MediaFilter key={definition.id}
        definition={definition} value={filterValues[definition.id]}
        onChange={value => instance.addFilter({ id: definition.id, value })}
        onRemove={() => instance.removeFilter(definition.id)} />)}
    </div>}
    views={<>
      {!table && <Select size="small" value={state.sort ?? '-createdAt'}
        items={Object.fromEntries(sorts.map(([value, name]) => [value, t(`media.sortOptions.${name}`)]))}
        onValueChange={value => update('sort', value as MediaSort)}>
        <Select.Trigger aria-label={t('media.sort')} className="w-auto max-w-48"><Select.Value /></Select.Trigger>
        <Select.Content>{sorts.map(([value, name]) => <Select.Item key={value} value={value}>{t(`media.sortOptions.${name}`)}</Select.Item>)}</Select.Content>
      </Select>}
      <div className="flex items-center gap-1" role="group" aria-label={t('media.view')}>
        <IconButton type="button" size="icon-sm" variant={!state.view || state.view === 'justified' ? 'default' : 'ghost'} aria-label={t('media.justifiedView')} aria-pressed={!state.view || state.view === 'justified'} onClick={() => update('view', undefined)}><icons.control.justifiedView /></IconButton>
        <IconButton type="button" size="icon-sm" variant={state.view === 'grid' ? 'default' : 'ghost'} aria-label={t('media.gridView')} aria-pressed={state.view === 'grid'} onClick={() => update('view', 'grid')}><GridLayout /></IconButton>
        <IconButton type="button" size="icon-sm" variant={table ? 'default' : 'ghost'} aria-label={t('media.listView')} aria-pressed={table} onClick={() => update('view', 'list')}><icons.control.listView /></IconButton>
      </div>
      <MediaUploadAction client={client} models={uploadModels} enabled={writable}
        collection={uploadModels.some(model => model.id === collection) ? collection : undefined}
        kinds={allowedKinds} droppedFiles={props.droppedFiles} onOpenChange={setUploadOpen}
        onAssetUploaded={props.onAssetUploaded} onBusyChange={props.onUploadBusy} />
    </>} />
  const feedback = <>
    {mutationError !== undefined && <Text size="small" role="alert" className="wrap-anywhere text-destructive">{messageText(t, mutationError)}</Text>}
    {!!results.length && <div className="rounded-lg border border-border p-2.5 text-sm" role="status">
      <strong>{t('media.deleteResults')}</strong>
      <ul>{results.map(item => <li key={mediaKey(item)}>
        {item.filename ?? item.id} · {item.status === 'pending' ? t('media.pendingCleanup') : t(`media.uploadStatus.${item.status}`)}
        {(item.status === 'blocked' || item.status === 'failed') && <> · {deleteResultMessage(item)}</>}
        {item.status === 'blocked' && <Button type="button" size="sm" variant="ghost" onClick={() => {
          const entry = docs.find(asset => mediaKey(asset) === mediaKey(item))
          const selected = selection.get(mediaKey(item))
          if (entry) inspect(entry)
          else if (selected) inspect({ ...selected, filename: selected.filename ?? selected.id, file: null, kind: null, createdAt: '' })
        }}>{t('media.viewUsage')}</Button>}
      </li>)}</ul>
      <Button type="button" size="sm" variant="ghost" onClick={() => setResults([])}>{t('media.dismiss')}</Button>
    </div>}
  </>
  return <section className="grid min-w-0 content-start gap-3" aria-label={t('media.workspace')}>
    <DataTable instance={instance} className="min-w-0">
      {library ? <CollectionLayout heading={<PageHeading title={t('media.title')} subtitle={t('media.description')} />}
        toolbar={toolbar} beforeTable={feedback} tableSurface={table}>{assetsContent}</CollectionLayout>
        : table ? <DataTable.Surface>
          {toolbar}
          {feedback}
          {assetsContent}
        </DataTable.Surface> : <div className="grid min-w-0 gap-3">
          {toolbar}
          {feedback}
          {assetsContent}
        </div>}
    </DataTable>
    {inspector}
    <SelectionCommandBar open={library && !!selection.size && !pendingDeletion.length && !registry?.paletteOpen && !inspectorOwnsKeyboard}
      selectedLabel={outside ? t('media.selectedOffPage', { count: selection.size, offPage: outside }) : t('media.selected', { count: selection.size })}
      commands={(writable ? [deleteSelection!, clearSelection!] : [clearSelection!]).map(command => ({
        label: command.label, shortcut: command.commandBarShortcut, disabled: command.disabled, action: command.run,
      }))} />
    {mode === 'multiple' && !!selection.size && <p role="status">{outside ? t('media.selectedOffPage', { count: selection.size, offPage: outside }) : t('media.selected', { count: selection.size })}{' '}
      <Button type="button" size="sm" variant="ghost" onClick={() => onSelectionChange(new Map())}>{t('media.clearSelection')}</Button></p>}
    <AlertDialog open={pendingDeletion.length > 0} onOpenChange={open => { if (!open && !deleting) setPendingDeletion([]) }}>
      <AlertDialogContent onKeyDown={event => {
        if (event.key === 'Escape' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
          event.preventDefault()
          event.preventBaseUIHandler()
        }
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('media.deleteConfirm', { count: pendingDeletion.length })}</AlertDialogTitle>
          <AlertDialogDescription>{t('media.deleteDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel type="button" disabled={deleting}>{t('media.cancel')}</AlertDialogCancel>
          <AlertDialogAction type="button" variant="destructive" loading={deleting} disabled={!rowsCurrent} onClick={() => void remove()}>
            {t('media.deleteAvailable')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
}

function MediaRowActions({ asset, activate, onDelete }: { asset: MediaCatalogEntry; activate(asset: MediaCatalogEntry): void; onDelete?: (() => void) | undefined }) {
  const { t } = useTranslation('dashboard')
  return <DropdownMenu>
    <DropdownMenu.Trigger asChild><IconButton type="button" size="icon-sm" variant="ghost" aria-label={t('media.actionsFor', { filename: asset.filename })}><icons.control.menu aria-hidden="true" /></IconButton></DropdownMenu.Trigger>
    <DropdownMenu.Content className={editorialMenuDensity}>
      <DropdownMenu.Item onSelect={() => activate(asset)}><icons.action.openExternal className="me-2 shrink-0" aria-hidden="true" />{t('media.openRecord')}</DropdownMenu.Item>
      {onDelete && <>
        <DropdownMenu.Separator />
        <DropdownMenu.Item className="text-destructive" onSelect={onDelete}><icons.action.delete className="me-2 shrink-0" aria-hidden="true" />{t('media.deleteAsset')}</DropdownMenu.Item>
      </>}
    </DropdownMenu.Content>
  </DropdownMenu>
}

function useMediaTable({ docs, client, models, state, selection, activate, toggle, selectable, library, rowsCurrent, onDelete, onSort, onSearch, definitions, filterValues, onFilters }: {
  docs: readonly MediaCatalogEntry[]
  client: DashboardClient
  models: DashboardBootstrap['models']
  state: MediaViewState
  selection: MediaSelection
  activate(asset: MediaCatalogEntry): void
  toggle(asset: MediaCatalogEntry, checked: boolean): void
  selectable(asset: MediaCatalogEntry): boolean
  library: boolean
  rowsCurrent: boolean
  onDelete?: ((asset: MediaCatalogEntry) => void) | undefined
  onSort(sort: MediaViewState['sort']): void
  onSearch(value: string): void
  definitions: readonly MediaFilterDefinition[]
  filterValues: Record<string, unknown>
  onFilters(value: Record<string, unknown>): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const helper = createDataTableColumnHelper<MediaCatalogEntry>()
  const columns = [
    helper.display({ id: 'selection', header: '', size: 48, cell: ({ row }) => <Checkbox aria-label={t('media.selectAsset', { filename: row.original.filename })}
      disabled={!selectable(row.original)} checked={selection.has(mediaKey(row.original))} onCheckedChange={value => toggle(row.original, value === true)} /> }),
    helper.display({ id: 'thumb', header: '', cell: ({ row }) => <MediaThumbnail asset={row.original} client={client} compact /> }),
    helper.accessor('filename', { header: t('media.filename'), enableSorting: true, cell: ({ row }) =>
      <TruncatedText text={row.original.filename} className="block max-w-56 text-start hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/30"
        render={props => <button {...props} type="button" data-table-row-link disabled={!rowsCurrent} onClick={() => activate(row.original)} />} /> }),
    helper.accessor('kind', { header: t('media.type'), cell: ({ getValue }) => { const kind = getValue(); return kind ? t(`media.kindNames.${kind}`) : t('media.unavailableValue') } }),
    helper.accessor('model', { header: t('media.collection'), cell: ({ getValue }) => models.find(model => model.id === getValue())?.label ?? getValue() }),
    helper.display({ id: 'dimensions', header: t('media.dimensions'), cell: ({ row }) => row.original.file?.width && row.original.file.height ? t('media.pixelDimensions', { width: row.original.file.width, height: row.original.file.height }) : t('common.actions.blank') }),
    helper.accessor(row => row.file?.size, { id: 'size', header: t('media.size'), enableSorting: true, cell: ({ getValue }) => <span className="block text-end tabular-nums">{getValue() === undefined ? t('common.actions.blank') : formatFileSize(getValue()!, i18n.language)}</span> }),
    helper.accessor('createdAt', { header: t('media.created'), enableSorting: true, cell: ({ getValue }) => new Intl.DateTimeFormat(i18n.language).format(new Date(getValue())) }),
    ...(library ? [helper.display({ id: 'actions', header: '', size: 52, cell: ({ row }) => rowsCurrent && <MediaRowActions asset={row.original} activate={activate} onDelete={onDelete ? () => onDelete(row.original) : undefined} /> })] : []),
  ]
  const sort = state.sort ?? '-createdAt'
  return useDataTable({
    data: [...docs], columns, getRowId: mediaKey,
    isRowSelected: asset => selection.has(mediaKey(asset)),
    search: { state: state.q ?? '', onSearchChange: onSearch, debounce: 260 },
    filtering: { state: filterValues, onFilteringChange: onFilters },
    filters: definitions.map((filter): DataTableFilter => {
      if ('options' in filter) return { id: filter.id, label: filter.label, type: 'radio', options: filter.options }
      if (filter.input === 'date') return { id: filter.id, label: filter.label, type: 'date', options: [] }
      return { id: filter.id, label: filter.label, type: 'number', includeOperators: false }
    }),
    sorting: { state: { id: sort.replace(/^-/, ''), desc: sort.startsWith('-') },
      onSortingChange: next => onSort(next ? `${next.desc ? '-' : ''}${next.id}` as MediaSort : undefined) },
  })
}


type MediaFilterDefinition =
  | { id: 'collection' | 'kind'; label: string; options: { label: string; value: string }[] }
  | { id: 'from' | 'to'; label: string; input: 'date' }
  | { id: 'minBytes' | 'maxBytes'; label: string; input: 'number' }

function MediaFilter({ definition, value, onChange, onRemove }: {
  definition: MediaFilterDefinition
  value: unknown
  onChange(value: string | number): void
  onRemove(): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const [open, setOpen] = useState(value == null)
  const label = definition.label
  const input = 'input' in definition ? definition.input : undefined
  const options = 'options' in definition ? definition.options : undefined
  const display = options?.find(option => option.value === value)?.label ??
    (typeof value === 'number' ? formatFileSize(value, i18n.language)
      : typeof value === 'string' && input === 'date'
        ? new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value + 'T00:00:00Z'))
        : t('media.filterValue'))
  return <div className="flex shrink-0 items-stretch overflow-hidden rounded-md bg-background shadow-xs">
    <Popover open={open} onOpenChange={next => {
      setOpen(next)
      if (!next && value == null) onRemove()
    }}>
      <Popover.Trigger asChild><Button type="button" size="sm" variant="ghost" className="h-7 rounded-none focus-visible:z-10">
        <span className="text-muted-foreground">{label}</span>{display}
      </Button></Popover.Trigger>
      <Popover.Content align="start" className="w-56">
        {options ? <Select size="small" value={typeof value === 'string' ? value : ''} onValueChange={next => { onChange(next); setOpen(false) }}>
          <Select.Trigger aria-label={label}><Select.Value placeholder={t('media.filterValue')} /></Select.Trigger>
          <Select.Content>{options.map(option => <Select.Item key={option.value} value={option.value}>{option.label}</Select.Item>)}</Select.Content>
        </Select> : <form className="grid gap-2" onSubmit={event => {
          event.preventDefault()
          const field = event.currentTarget.elements.namedItem('value')
          if (!(field instanceof HTMLInputElement) || !field.value) return
          if (input === 'date') onChange(field.value)
          else if (Number.isSafeInteger(field.valueAsNumber) && field.valueAsNumber >= 0) onChange(field.valueAsNumber)
          else return
          setOpen(false)
        }}>
          <Input name="value" aria-label={label} type={input ?? 'text'} min={input === 'number' ? 0 : undefined}
            max={input === 'number' ? Number.MAX_SAFE_INTEGER : '9999-12-31'} step={input === 'number' ? 1 : undefined}
            defaultValue={typeof value === 'string' || typeof value === 'number' ? value : ''} required />
          <Button type="submit" size="sm" variant="secondary">{t('common.actions.apply')}</Button>
        </form>}
      </Popover.Content>
    </Popover>
    <IconButton type="button" size="icon-sm" variant="ghost" className="size-7 rounded-none border-s border-border focus-visible:z-10"
      aria-label={t('media.removeFilter', { label })} onClick={onRemove}><icons.control.close aria-hidden /></IconButton>
  </div>
}
