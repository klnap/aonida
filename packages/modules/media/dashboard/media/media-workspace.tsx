import { ResourceTags, TagDropHandle, TagFilterButton } from 'aonida/dashboard/components/native-tags.js'
import { dashboardActions } from 'aonida/contracts/dashboard'
import { Icon, AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, IconButton, Checkbox, DropdownMenu, Select, Text, Empty, EmptyHeader, EmptyTitle, Skeleton } from 'aonida/ui'
import type { FilterCondition, FilterExpression } from 'aonida/contracts/dashboard'
import { editorialMenuDensity } from 'aonida/dashboard/models/components/editorial-components.js'
import { MediaGalleryLayout } from './media-gallery-layout.js'
import { formatFileSize } from 'aonida/dashboard/components/dashboard-format.js'
import { usePageActions, WorkspaceMenuActions } from 'aonida/dashboard/components/workspace-menu-actions.js'
import { CollectionLayout, CollectionToolbar } from 'aonida/dashboard/models/components/collection-surface.js'
import { PageHeading } from 'aonida/dashboard/models/components/editorial-components.js'
import { ErrorPanel, InlineError } from 'aonida/dashboard/components/dashboard-states.js'
import { isUnavailableResource } from 'aonida/dashboard/workspace/workspace-access.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { icons } from 'aonida/dashboard/components/icons.js'
import { DataTable } from 'aonida/dashboard/components/data-table.js'
import { TruncatedText } from 'aonida/dashboard/components/truncated-text.js'
import { createDataTableColumnHelper } from 'aonida/dashboard/components/data-table.js'
import { useDataTable } from 'aonida/dashboard/components/data-table.js'
import type { DataTableFilter } from 'aonida/dashboard/components/data-table.js'
import { SelectionCommandBar } from 'aonida/dashboard/models/components/selection-command-bar.js'
import { mediaFilterComparison, mediaFilterOperators, mediaKinds } from '@aonida/modules/browser'
import type { MediaCatalogEntry, MediaDeleteResult, MediaIdentity, MediaKind, MediaSort } from '@aonida/modules/browser'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import type { DashboardBootstrap } from 'aonida/contracts/dashboard'
import { MediaUploadAction } from './media-upload-queue.js'
import { MediaInspector } from './media-inspector.js'
import { MediaThumbnail } from './media-preview.js'
import { mediaCatalogOptions, mediaKey, mediaViewExpression, mediaPageSize as limit, mediaQueryKey, mediaUsageKey } from 'aonida/dashboard/api/media-state.js'
import type { MediaViewState } from 'aonida/dashboard/api/media-state.js'
import { dashboardErrorCode, dashboardErrorReason, isDashboardMessage, message, messageText, operationMessageText } from 'aonida/dashboard/i18n/errors.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'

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
  const { t } = useTranslation('dashboard')
  const { client, bootstrap, mode, allowedModels, allowedKinds, state, onStateChange, selection, onSelectionChange } = props
  const library = mode === 'library'
  const registry = useContext(WorkspaceMenuActions)
  const multiple = mode !== 'single'
  const maxSelection = props.maxSelection ?? Infinity
  const models = bootstrap.models.filter(model => model.upload && (!allowedModels || allowedModels.includes(model.id)))
  const canDeleteAsset = (asset: MediaIdentity) => bootstrap.mutationsAllowed === true &&
    models.some(model => model.id === asset.model && dashboardActions(model).delete)
  const expressionCollection = state.filterExpression?.every(condition => !condition.join)
    ? state.filterExpression.find(condition => condition.field === 'collection' && condition.operator === 'eq')?.value : undefined
  const collection = models.find(model => model.id === (state.collection ?? expressionCollection))?.id
  const uploadModels = models.filter(model => dashboardActions(model).create && (!allowedKinds || model.upload!.mimeTypes.some(mime => {
    if (mime === '*/*') return true
    const major = mime.split('/')[0]
    const kind = major === 'image' || major === 'video' || major === 'audio' ? major : 'file'
    return allowedKinds.includes(kind)
  })))
  const canUpload = bootstrap.mutationsAllowed === true && uploadModels.some(model =>
    (!collection || model.id === collection) && model.upload?.destinations?.length !== 0)
  const canDeleteAny = bootstrap.mutationsAllowed === true && models.some(model => dashboardActions(model).delete)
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
  const cursorMode = !library && bootstrap.cursorAvailable === true
  const modelIds = models.map(model => model.id)
  const scope = JSON.stringify([bootstrap.workspaceIdentity, state, modelIds, allowedKinds])
  const [boundary, setBoundary] = useState<{ scope: string; cursor: { after?: string; before?: string } }>()
  const cursor = cursorMode ? (boundary?.scope === scope ? boundary.cursor : {}) : undefined
  const { invalidRange, options } = mediaCatalogOptions(client, state, modelIds, allowedKinds, cursor)
  const query = useQuery({ ...options, placeholderData: (previous, previousQuery) => {
    if (cursorMode) return undefined
    const old = previousQuery?.queryKey[2]
    if (!options.enabled || !old || old.model.some(model => !options.queryKey[2].model.includes(model))) return undefined
    if (allowedKinds && (!old.kinds || old.kinds.some(kind => !allowedKinds.includes(kind)))) return undefined
    return models.length > 0 ? previous : undefined
  } })
  const catalog = isUnavailableResource(query.error) ? undefined : query.data
  const docs = catalog?.results ?? []
  const info = catalog?.pagination && catalog.pagination.mode === 'page' ? catalog.pagination : undefined
  const cursors = catalog?.pagination && catalog.pagination.mode === 'cursor' ? catalog.pagination.nav.cursors : undefined
  const total = info?.total?.items ?? 0
  const maxPage = Math.max(1, Math.ceil(total / limit))
  const rowsCurrent = Boolean(catalog) && !query.isError && !query.isPlaceholderData && !invalidRange
  useEffect(() => {
    if (info && rowsCurrent && page > maxPage) onStateChange({ ...state, page: maxPage }, true)
  }, [info, maxPage, onStateChange, page, rowsCurrent, state])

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
    { id: 'media-delete-selection', label: 'media.delete', icon: icons.action.delete, destructive: true, commandBarShortcut: 'D', requires: 'write',
      enabled: library && bootstrap.mutationsAllowed === true && [...selection.values()].every(canDeleteAsset) && rowsCurrent && selection.size > 0 && !pendingDeletion.length && !deleting && !inspectorOwnsKeyboard,
      run: () => setPendingDeletion([...selection.values()]) },
    { id: 'media-clear-selection', label: 'media.clearSelection', icon: icons.action.remove, commandBarShortcut: 'Escape',
      enabled: library && selection.size > 0 && !pendingDeletion.length && !deleting && !inspectorOwnsKeyboard,
      run: () => onSelectionChange(new Map()) },
  ], library)
  async function remove() {
    if (!library || bootstrap.mutationsAllowed !== true || pendingDeletion.some(asset => !canDeleteAsset(asset)) || !rowsCurrent || deletionInFlight.current || pendingDeletion.length === 0) return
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
  const expression = mediaViewExpression(state, models.find(model => model.id === state.collection)?.id, selectedKind)
  const filter = (id: string, label: string) => ({
    id, label, operators: mediaFilterOperators(id), validateCondition: (condition: FilterCondition) => mediaFilterComparison(condition) !== undefined,
  })
  const definitions: DataTableFilter[] = [
    ...(models.length > 1 || expression.some(condition => condition.field === 'collection') ? [{
      ...filter('collection', t('media.collection')), type: 'select',
      options: models.map(model => ({ value: model.id, label: model.label })),
    } satisfies DataTableFilter] : []),
    ...(kinds.length > 1 || expression.some(condition => condition.field === 'kind') ? [{
      ...filter('kind', t('media.mediaType')), type: 'select',
      options: kinds.map(kind => ({ value: kind, label: t(`media.kindNames.${kind}`) })),
    } satisfies DataTableFilter] : []),
    { ...filter('createdAt', t('media.created')), type: 'date' },
    { ...filter('size', t('media.sizeBytes')), type: 'number', min: 0, max: Number.MAX_SAFE_INTEGER, step: 1 },
  ]
  const hasFilters = expression.length > 0
  const instance = useMediaTable({
    docs, client, models, state, selection, activate, toggle, selectable, library, rowsCurrent, definitions, expression,
    canDelete: canDeleteAsset,
    onDelete: asset => { if (canDeleteAsset(asset)) setPendingDeletion([asset]) },
    onSort: sort => update('sort', sort),
    onSearch: value => update('q', value.trim() || undefined),
    onFilters: (_next, filterExpression) => {
      const { collection, kind, from, to, minBytes, maxBytes, page, filterExpression: _old, ...rest } = state
      onStateChange({ ...rest, ...(filterExpression.length ? { filterExpression } : {}) })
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
    return <article key={mediaKey(asset)} className="group relative h-full min-w-0 overflow-hidden rounded-md bg-ui-bg-subtle data-[selected=true]:ring-2 data-[selected=true]:ring-ui-border-interactive" data-selected={selection.has(mediaKey(asset))}>
      <button type="button" className={justified ? 'block h-full w-full focus-visible:ring-3 focus-visible:ring-ui-border-interactive/30' : 'block aspect-square w-full focus-visible:ring-3 focus-visible:ring-ui-border-interactive/30'} disabled={!rowsCurrent}
        aria-label={t('media.preview', { filename: asset.filename })} title={asset.filename} onClick={() => activate(asset)}>
        <MediaThumbnail asset={asset} client={client} fill />
      </button>
      <div className="absolute start-2 top-2 rounded-sm bg-ui-bg-base p-0.5">
        <Checkbox aria-label={t('media.selectAsset', { filename: asset.filename })} disabled={!selectable(asset)} checked={selection.has(mediaKey(asset))} onCheckedChange={value => toggle(asset, value === true)} />
      </div>
      {library && rowsCurrent && <div className="absolute start-2 bottom-2 rounded-sm bg-ui-bg-base p-0.5">
        <TagDropHandle resources={selection.has(mediaKey(asset))
          ? [...selection.values()].map(item => ({ model: item.model, id: item.id }))
          : [{ model: asset.model, id: asset.id }]} preview={<div className="size-12 overflow-hidden rounded"><MediaThumbnail asset={asset} client={client} fill /></div>} />
      </div>}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-ui-bg-base px-2 py-1 text-xs text-ui-fg-base opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[visible=true]:opacity-100" data-visible={!asset.file || asset.kind === 'audio' || asset.kind === 'file'}>
        <span className="block truncate">{asset.filename}</span>
      </div>
      {library && rowsCurrent && <div className="absolute end-1 top-1 rounded-sm bg-ui-bg-base"><MediaRowActions asset={asset} activate={activate} onDelete={canDeleteAsset(asset) ? () => setPendingDeletion([asset]) : undefined} /></div>}
    </article>
  }
  const assetsContent = <div className="min-w-0">
        {query.isError && catalog && <InlineError error={message('media.refreshFailed')} detail={query.error}
          retrying={query.isFetching} retry={() => void query.refetch()} />}
        {query.isFetching && catalog && !query.isError && (!query.isPlaceholderData || docs.length > 0) && <Text size="small" role="status" className="text-ui-fg-subtle">{t('media.updating')}</Text>}
        {invalidRange ? <Text size="small" role="alert" className="text-ui-fg-error">{t('media.invalidRange')}</Text> :
          query.isError && !catalog ? <ErrorPanel title={t('media.loadFailed')} error={query.error} retrying={query.isFetching} retry={() => void query.refetch()} /> :
          !models.length ? <Empty className="min-h-28 gap-2 rounded-lg border border-ui-border-base bg-ui-bg-subtle/30 p-6 text-ui-fg-subtle"><EmptyHeader><EmptyTitle className="text-sm tracking-normal">{t('media.noCollections')}</EmptyTitle></EmptyHeader></Empty> :
          query.isPending || (query.isPlaceholderData && !docs.length) ? <div role="status" aria-label={t('media.loading')} className={table
            ? 'grid gap-2 divide-y divide-ui-border-base'
            : 'grid grid-cols-[repeat(auto-fill,minmax(min(126px,100%),1fr))] gap-2.5 md:grid-cols-[repeat(auto-fill,minmax(min(150px,100%),1fr))]'}>
            {Array.from({ length: 8 }, (_, i) => <Skeleton className={table ? 'h-10 w-full' : 'aspect-square w-full'} key={i} />)}
          </div> :
          !docs.length ? query.isError ? null : <Empty className="min-h-28 gap-2 rounded-lg border border-ui-border-base bg-ui-bg-subtle/30 p-6 text-ui-fg-subtle"><EmptyHeader><EmptyTitle className="text-sm tracking-normal">{state.q || hasFilters ? t('media.noMatches') : t('media.noAssets')}</EmptyTitle></EmptyHeader></Empty> :
          <>
            {multiple && <div className="flex min-h-8 items-center gap-3 text-sm [&>label]:inline-flex [&>label]:items-center [&>label]:gap-1.5">
              <label><Checkbox aria-label={t('media.selectPage')} disabled={!rowsCurrent} checked={allSelected} indeterminate={!allSelected && eligible.some(asset => selection.has(mediaKey(asset)))} onCheckedChange={value => togglePage(value === true)} /> {t('media.selectPage')}</label>
            </div>}
            {table ? <DataTable.Table /> :
              state.view === 'grid' ? <div className="grid grid-cols-[repeat(auto-fill,minmax(min(126px,100%),1fr))] gap-2 md:grid-cols-[repeat(auto-fill,minmax(min(150px,100%),1fr))]">{docs.map(asset => tile(asset))}</div> :
              <MediaGalleryLayout assets={docs}>{asset => tile(asset, true)}</MediaGalleryLayout>}
          </>}
        {catalog && !invalidRange && (cursors ? <div className="flex items-center justify-end gap-2 py-2.5">
          <IconButton type="button" size="small" variant="default" aria-label={t('media.previousPage')} disabled={!cursors.prev || !rowsCurrent}
            onClick={() => cursors.prev && setBoundary({ scope, cursor: { before: cursors.prev } })}><Icon icon={icons.control.left} /></IconButton>
          <IconButton type="button" size="small" variant="default" aria-label={t('media.nextPage')} disabled={!cursors.next || !rowsCurrent}
            onClick={() => cursors.next && setBoundary({ scope, cursor: { after: cursors.next } })}><Icon icon={icons.control.right} /></IconButton>
        </div> : table ? <DataTable.PaginationFooter
          results={docs.length ? t('media.assetRange', { from: info?.range.from, to: info?.range.to, count: total }) : t('media.assetCount', { count: total })}
          pages={t('media.page', { page: info?.page ?? page, total: maxPage })} prev={t('collections.table.pagination.previous')} next={t('collections.table.pagination.next')}
          canPrevious={page > 1 && rowsCurrent} canNext={page < maxPage && rowsCurrent} onPrevious={() => update('page', page - 1)} onNext={() => update('page', page + 1)} />
          : <div className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm text-ui-fg-subtle [&>div]:flex [&>div]:items-center [&>div]:gap-2">
          <span>{docs.length ? t('media.assetRange', { from: info?.range.from, to: info?.range.to, count: total }) : t('media.assetCount', { count: total })}</span>
          <div>
            <IconButton type="button" size="small" variant="default" aria-label={t('media.previousPage')} disabled={page <= 1 || !rowsCurrent} onClick={() => update('page', page - 1)}><Icon icon={icons.control.left} /></IconButton>
            <span>{t('media.page', { page: info?.page ?? page, total: maxPage })}</span>
            <IconButton type="button" size="small" variant="default" aria-label={t('media.nextPage')} disabled={page >= maxPage || !rowsCurrent} onClick={() => update('page', page + 1)}><Icon icon={icons.control.right} /></IconButton>
          </div>
        </div>)}
      </div>
  const inspector = activeResolved && inspectorPlacement && <MediaInspector key={mediaKey(activeResolved)} asset={activeResolved} client={client} bootstrap={bootstrap} placement={inspectorPlacement}
        onClose={() => setInspection(undefined)} registerModal={open => { setNestedModal(open); props.onNestedModal?.(open) }}
        showRecord={library} onDelete={library && canDeleteAsset(activeResolved) ? () => setPendingDeletion([activeResolved]) : undefined} />
  const toolbar = <CollectionToolbar searchLabel={t('media.search')} tableMode={table}
    views={<>
      {library && table && <DataTable.Perspectives />}
      {!table && <Select size="small" value={state.sort ?? '-createdAt'}
        items={Object.fromEntries(sorts.map(([value, name]) => [value, t(`media.sortOptions.${name}`)]))}
        onValueChange={value => update('sort', value as MediaSort)}>
        <Select.Trigger aria-label={t('media.sort')} className="w-auto max-w-48"><Select.Value /></Select.Trigger>
        <Select.Content>{sorts.map(([value, name]) => <Select.Item key={value} value={value}>{t(`media.sortOptions.${name}`)}</Select.Item>)}</Select.Content>
      </Select>}
      <div className="flex items-center gap-1" role="group" aria-label={t('media.view')}>
        <IconButton type="button" size="small" variant={!state.view || state.view === 'justified' ? 'default' : 'ghost'} aria-label={t('media.justifiedView')} aria-pressed={!state.view || state.view === 'justified'} onClick={() => update('view', undefined)}><Icon icon={icons.control.justifiedView} /></IconButton>
        <IconButton type="button" size="small" variant={state.view === 'grid' ? 'default' : 'ghost'} aria-label={t('media.gridView')} aria-pressed={state.view === 'grid'} onClick={() => update('view', 'grid')}><Icon icon={icons.control.gridView} /></IconButton>
        <IconButton type="button" size="small" variant={table ? 'default' : 'ghost'} aria-label={t('media.listView')} aria-pressed={table} onClick={() => update('view', 'list')}><Icon icon={icons.control.listView} /></IconButton>
      </div>
      <MediaUploadAction client={client} models={uploadModels} enabled={canUpload}
        collection={collection}
        kinds={allowedKinds} droppedFiles={props.droppedFiles} onOpenChange={setUploadOpen}
        onAssetUploaded={props.onAssetUploaded} onBusyChange={props.onUploadBusy} />
    </>} />
  const feedback = <>
    {mutationError !== undefined && <Text size="small" role="alert" className="wrap-anywhere text-ui-fg-error">{messageText(t, mutationError)}</Text>}
    {!!results.length && <div className="rounded-lg border border-ui-border-base p-2.5 text-sm" role="status">
      <strong className="font-normal">{t('media.deleteResults')}</strong>
      <ul>{results.map(item => <li key={mediaKey(item)}>
        {item.filename ?? item.id} · {item.status === 'pending' ? t('media.pendingCleanup') : t(`media.uploadStatus.${item.status}`)}
        {(item.status === 'blocked' || item.status === 'failed') && <> · {deleteResultMessage(item)}</>}
        {item.status === 'blocked' && <Button type="button" size="sm" variant="ghost" onClick={() => {
          const entry = docs.find(asset => mediaKey(asset) === mediaKey(item))
          const selected = selection.get(mediaKey(item))
          if (entry) inspect(entry)
          else if (selected) inspect({ ...selected, filename: selected.filename ?? selected.id, file: null, kind: null, createdAt: '' })
        }}><Icon icon={icons.action.preview} />{t('media.viewUsage')}</Button>}
      </li>)}</ul>
      <Button type="button" size="sm" variant="ghost" onClick={() => setResults([])}><Icon icon={icons.control.close} />{t('media.dismiss')}</Button>
    </div>}
  </>
  return <section className="grid min-w-0 content-start gap-3" aria-label={t('media.workspace')}>
    {library && <div className="flex flex-wrap gap-2">
      <TagFilterButton value={state.tags} onChange={tags => update('tags', tags)} />
      {selection.size > 0 && (new Set([...selection.values()].map(item => item.model)).size === 1
        ? <ResourceTags model={[...selection.values()][0]!.model} documentIds={[...selection.values()].map(item => item.id)} />
        : <span>{t('nativeTags.limit')}</span>)}
    </div>}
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
      commands={(canDeleteAny ? [deleteSelection!, clearSelection!] : [clearSelection!]).map(command => ({
        label: command.label, icon: command.icon, destructive: command.destructive, shortcut: command.commandBarShortcut, disabled: command.disabled, action: command.run,
      }))} />
    {mode === 'multiple' && !!selection.size && <p role="status">{outside ? t('media.selectedOffPage', { count: selection.size, offPage: outside }) : t('media.selected', { count: selection.size })}{' '}
      <Button type="button" size="sm" variant="ghost" onClick={() => onSelectionChange(new Map())}><Icon icon={icons.action.remove} />{t('media.clearSelection')}</Button></p>}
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
          <AlertDialogCancel type="button" disabled={deleting}><Icon icon={icons.control.close} />{t('media.cancel')}</AlertDialogCancel>
          <AlertDialogAction type="button" className="text-ui-fg-error" loading={deleting} disabled={!rowsCurrent} onClick={() => void remove()}>
            <Icon icon={icons.action.delete} />{t('media.deleteAvailable')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
}

function MediaRowActions({ asset, activate, onDelete }: { asset: MediaCatalogEntry; activate(asset: MediaCatalogEntry): void; onDelete?: (() => void) | undefined }) {
  const { t } = useTranslation('dashboard')
  return <DropdownMenu>
    <DropdownMenu.Trigger asChild><IconButton type="button" size="small" variant="ghost" aria-label={t('media.actionsFor', { filename: asset.filename })}><Icon icon={icons.control.menu} /></IconButton></DropdownMenu.Trigger>
    <DropdownMenu.Content className={editorialMenuDensity}>
      <DropdownMenu.Item onSelect={() => activate(asset)}><Icon icon={icons.action.openExternal} />{t('media.openRecord')}</DropdownMenu.Item>
      {onDelete && <>
        <DropdownMenu.Separator />
        <DropdownMenu.Item className="text-ui-fg-error" onSelect={onDelete}><Icon icon={icons.action.delete} />{t('media.deleteAsset')}</DropdownMenu.Item>
      </>}
    </DropdownMenu.Content>
  </DropdownMenu>
}

function useMediaTable({ docs, client, models, state, selection, activate, toggle, selectable, library, rowsCurrent, canDelete, onDelete, onSort, onSearch, definitions, expression, onFilters }: {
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
  canDelete(asset: MediaIdentity): boolean
  onDelete?: ((asset: MediaCatalogEntry) => void) | undefined
  onSort(sort: MediaViewState['sort']): void
  onSearch(value: string): void
  definitions: DataTableFilter[]
  expression: FilterExpression
  onFilters(value: Record<string, unknown>, expression: FilterExpression): void
}) {
  const { t, i18n } = useTranslation('dashboard')
  const helper = createDataTableColumnHelper<MediaCatalogEntry>()
  const columns = [
    helper.display({ id: 'selection', enableHiding: false, header: '', size: 48, cell: ({ row }) => <Checkbox aria-label={t('media.selectAsset', { filename: row.original.filename })}
      disabled={!selectable(row.original)} checked={selection.has(mediaKey(row.original))} onCheckedChange={value => toggle(row.original, value === true)} /> }),
    helper.display({ id: 'thumb', header: '', cell: ({ row }) => <MediaThumbnail asset={row.original} client={client} compact /> }),
    helper.accessor('filename', { header: t('media.filename'), enableSorting: true, cell: ({ row }) =>
      <div className="flex min-w-0 items-center gap-1"><TruncatedText text={row.original.filename} className="block max-w-56 text-start hover:text-ui-fg-base hover:underline focus-visible:ring-3 focus-visible:ring-ui-border-interactive/30"
        render={props => <button {...props} type="button" data-table-row-link disabled={!rowsCurrent} onClick={() => activate(row.original)} />} />
        {library && rowsCurrent && <TagDropHandle resources={selection.has(mediaKey(row.original))
          ? [...selection.values()].map(item => ({ model: item.model, id: item.id }))
          : [{ model: row.original.model, id: row.original.id }]} preview={<div className="size-12 overflow-hidden rounded"><MediaThumbnail asset={row.original} client={client} fill /></div>} />}
      </div> }),
    helper.accessor('kind', { header: t('media.type'), cell: ({ getValue }) => { const kind = getValue(); return kind ? t(`media.kindNames.${kind}`) : t('media.unavailableValue') } }),
    helper.accessor('model', { header: t('media.collection'), cell: ({ getValue }) => models.find(model => model.id === getValue())?.label ?? getValue() }),
    helper.display({ id: 'dimensions', header: t('media.dimensions'), cell: ({ row }) => row.original.file?.width && row.original.file.height ? t('media.pixelDimensions', { width: row.original.file.width, height: row.original.file.height }) : t('common.actions.blank') }),
    helper.accessor(row => row.file?.size, { id: 'size', header: t('media.size'), enableSorting: true, cell: ({ getValue }) => <span className="block text-end tabular-nums">{getValue() === undefined ? t('common.actions.blank') : formatFileSize(getValue()!, i18n.language)}</span> }),
    helper.accessor('createdAt', { header: t('media.created'), enableSorting: true, cell: ({ getValue }) => new Intl.DateTimeFormat(i18n.language).format(new Date(getValue())) }),
    ...(library ? [helper.display({ id: 'actions', enableHiding: false, header: '', size: 52, cell: ({ row }) => rowsCurrent && <MediaRowActions asset={row.original} activate={activate} onDelete={onDelete && canDelete(row.original) ? () => onDelete(row.original) : undefined} /> })] : []),
  ]
  const sort = state.sort ?? '-createdAt'
  return useDataTable({
    perspectives: { id: 'dashboard.media.catalog' },
    data: [...docs], columns, getRowId: mediaKey,
    isRowSelected: asset => selection.has(mediaKey(asset)),
    search: { state: state.q ?? '', onSearchChange: onSearch, debounce: 260 },
    filtering: { state: {}, expression, onFilteringChange: onFilters },
    filters: definitions,
    sorting: { state: { id: sort.replace(/^-/, ''), desc: sort.startsWith('-') },
      onSortingChange: next => onSort(next ? `${next.desc ? '-' : ''}${next.id}` as MediaSort : undefined) },
  })
}
