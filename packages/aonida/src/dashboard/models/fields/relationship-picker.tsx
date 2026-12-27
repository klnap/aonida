import { DataView } from '../../layouts/data-view.js'
import { useModelContributions } from '../../extensions/model-contributions.js'
import { Icon } from '../../components/ui/icon.js'
import { isUnavailableResource } from '../../workspace/workspace-access.js'
import { dashboardErrorMessage, message } from '../../i18n/errors.js'
import { useTranslation } from 'react-i18next'
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { IconButton } from '../../components/ui/button.js'
import { SearchInput } from '../../components/ui/search-input.js'
import { Label } from '../../components/ui/label.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { DropdownMenu } from '../../components/ui/dropdown-menu.js'
import { RadioGroup } from "../../components/ui/radio-group.js"
import { Tooltip } from '../../components/ui/tooltip.js'
import { Heading, Text } from '../../components/ui/typography.js'
import { Skeleton } from '../../components/ui/skeleton.js'
import type { DashboardClient } from '../../api/client.js'
import type { DashboardDocument } from 'aonida/contracts/dashboard'
import { useBootstrap } from '../../api/dashboard-queries.js'
import { resolveLocaleScope } from '../../workspace/locale-scope.js'
import type { ReactNode } from 'react'
import { EditorialFields } from '../components/editorial-navigation.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { ReorderableList } from '../../components/reorderable.js'
import { ListMoveItems, moveListItem, moveListSelection, ReferenceGalleries, useListHistory, useListSelection } from '../../components/list-item-actions.js'
import type { ReferenceGallery } from '../../components/list-item-actions.js'
import { DataTable, createDataTableColumnHelper, useDataTable } from '../../components/data-table.js'
import { Select } from '../../components/ui/select.js'
import type { DashboardModel } from 'aonida/contracts/dashboard'
import { useDashboardClient } from '../../api/dashboard-queries.js'
import { Link } from '@tanstack/react-router'
import { dashboardRoutes } from '../../navigation/dashboard-routes.js'

type RelatedHierarchyRow = { id: string; title: string; document: DashboardDocument }
const relatedHierarchyColumns = createDataTableColumnHelper<RelatedHierarchyRow>()

export function HierarchyRelatedDocuments({ model, id, locale, stage }: { model: DashboardModel; id: string; locale?: string | undefined; stage: 'draft' | 'published' }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const [scope, setScope] = useState<'direct' | 'subtree'>('direct')
  const [page, setPage] = useState(1)
  const relations = model.inverseRelations ?? []
  return <section className="grid gap-3 border-t border-ui-border-base py-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><Heading level="h2" className="text-sm">{t('hierarchy.related.title')}</Heading><Text size="xsmall" className="text-ui-fg-subtle">{t('hierarchy.related.description')}</Text></div>
      <Select value={scope} onValueChange={value => { setScope(value === 'subtree' ? 'subtree' : 'direct'); setPage(1) }}>
        <Select.Trigger className="w-36" aria-label={t('hierarchy.related.scope')}><Select.Value /></Select.Trigger>
        <Select.Content><Select.Item value="direct">{t('hierarchy.related.direct')}</Select.Item><Select.Item value="subtree">{t('hierarchy.related.subtree')}</Select.Item></Select.Content>
      </Select>
    </div>
    {relations.map(relation => <HierarchyRelatedRelation key={relation.name} model={model} relatedModel={relation.model} id={id} locale={locale} stage={stage} scope={scope} page={page} setPage={setPage} relation={relation.name} client={client} />)}
  </section>
}

function HierarchyRelatedRelation({ model, relatedModel, id, locale, stage, scope, page, setPage, relation, client }: { model: DashboardModel; relatedModel: string; id: string; locale?: string | undefined; stage: 'draft' | 'published'; scope: 'direct' | 'subtree'; page: number; setPage(page: number): void; relation: string; client: DashboardClient }) {
  const { t } = useTranslation('dashboard')
  const result = useQuery({
    queryKey: ['dashboard', 'hierarchy-related', model.id, id, locale, stage, scope, relation, page],
    queryFn: ({ signal }) => client.relatedHierarchyDocuments(model.id, id, { locale, stage, scope, relation,
      pagination: { mode: 'page', page, limit: 10, total: true } }, signal),
  })
  const pageInfo = result.data?.pagination !== false ? result.data?.pagination : undefined
  const titleField = useBootstrap().data?.models.find(candidate => candidate.id === relatedModel)?.titleField
  const rows = (result.data?.results ?? []).map(document => {
    const configured = titleField && document[titleField]
    const title = typeof configured === 'string' && configured.trim() ? configured : typeof document.title === 'string' ? document.title : typeof document.name === 'string' ? document.name : document.id
    return { id: document.id, title, document }
  })
  const table = useDataTable<RelatedHierarchyRow>({
    data: rows, getRowId: row => row.id, rowCount: pageInfo && pageInfo.mode === 'page' ? pageInfo.total?.items ?? rows.length : rows.length,
    pagination: { state: { pageIndex: pageInfo && pageInfo.mode === 'page' ? pageInfo.page - 1 : page - 1, pageSize: pageInfo?.limit ?? 10 }, onPaginationChange: next => setPage(next.pageIndex + 1) },
    columns: [relatedHierarchyColumns.accessor('title', { header: relation, cell: ({ row }) => <Link to={dashboardRoutes.document} params={{ model: relatedModel, id: row.original.id }} search={{ locale, stage }} className="underline-offset-4 hover:text-ui-fg-base hover:underline">{row.original.title}</Link> })],
  })
  return <div className="grid gap-2">
    <Text size="xsmall" className="text-ui-fg-subtle">{relation}</Text>
    {result.isPending ? <Skeleton className="h-12 w-full" /> : result.isError ? <Text role="alert" size="small" className="text-ui-fg-error">{dashboardErrorMessage(t, result.error)}</Text>
      : <DataTable instance={table}><DataView><DataView.Content>
        <DataTable.Table emptyState={{ empty: { heading: t('hierarchy.related.empty') }, filtered: { heading: t('hierarchy.related.empty') } }} />
        {pageInfo && pageInfo.mode === 'page' && (pageInfo.total?.pages ?? 1) > 1 && <DataTable.Pagination translations={{ of: t('collections.table.pagination.of'), results: t('hierarchy.related.document'), pages: t('collections.table.pagination.pages'), prev: t('common.actions.previous'), next: t('common.actions.next') }} />}
      </DataView.Content></DataView></DataTable>}
  </div>
}

export type RelatedDocumentRequest = {
  model: string
  locale?: string | undefined
  opener: HTMLElement
} & ({ kind: 'peek' | 'edit'; id: string; updated?(document: DashboardDocument): void } | { kind: 'create'; select(document: DashboardDocument): void })

export const RelatedDocuments = createContext<{
  canCreate(model: string): boolean
  canEdit(model: string, id: string): boolean
  canPeek?(model: string, id: string): boolean
  open(request: RelatedDocumentRequest): void
} | null>(null)

export function RelationshipPicker({ client, model, label, locale, stage: perspective, multiple, disabled, value, onChange, onCreate, inputId, describedBy, invalid, linkOnly, ordered, getCurrent, renderSurface, fieldName, transferScope, canWrite, assignment, filters, canBrowse = true }: {
  client: DashboardClient
  model: string
  label: string
  stage?: 'draft' | 'published'
  locale?: string | undefined
  multiple?: boolean | undefined
  disabled?: boolean | undefined
  value: unknown
  onChange(value: string | string[] | null): void
  onCreate?: ((id: string) => void) | undefined
  inputId?: string | undefined
  describedBy?: string | undefined
  invalid?: boolean | undefined
  linkOnly?: boolean
  ordered?: boolean | undefined
  getCurrent?: (() => unknown) | undefined
  renderSurface?: ((content: ReactNode, wide: boolean) => ReactNode) | undefined
  fieldName?: string
  transferScope?: string | undefined
  canWrite?(): boolean
  assignment?: 'non-overlapping' | undefined
  filters?: Readonly<Record<string, string>> | undefined
  canBrowse?: boolean | undefined
}) {
  const { GalleryItem, AssetPicker } = useModelContributions('media')
  const { TreePicker } = useModelContributions('taxonomy')
  const { t } = useTranslation('dashboard')
  const id = useId()
  const searchInput = useRef<HTMLInputElement>(null)
  const related = useContext(RelatedDocuments)
  const bootstrap = useBootstrap().data
  const target = bootstrap?.models.find(candidate => candidate.id === model)
  const sortable = Boolean(ordered && multiple && !linkOnly)
  const gallery = sortable && Boolean(target?.upload)
  const editorial = useContext(EditorialFields)
  const toast = useDashboardToast()
  const epoch = editorial?.historyEpoch() ?? 0
  const writable = useRef(!disabled)
  writable.current = !disabled
  const list = useRef<HTMLDivElement>(null)
  const addMediaTrigger = useRef<HTMLButtonElement>(null)
  const { selected: picked, toggle: togglePick, remove: unpick, clear: clearSelection } = useListSelection()
  const [mediaPicker, setMediaPicker] = useState<{ epoch: number; files?: readonly File[] }>()
  type ReferenceEdit = { before: string[]; after: string[]; partner?: { path: string; before: string[]; after: string[] } }
  const history = useListHistory<ReferenceEdit>(epoch)
  const stage = perspective === 'published' && target?.publishing ? 'published' : 'draft'
  const targetLocale = target ? resolveLocaleScope(bootstrap, target, locale).activeLocale : locale
  const selected = multiple
    ? Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
    : typeof value === 'string' ? [value] : []
  const scopeKey = JSON.stringify([model, targetLocale, filters, stage])
  const [query, setQuery] = useState<{ search: string; scope?: string; pagination?: import('@aonida/sdk/contracts').PaginationInput }>({ search: '' })
  const pagination = query.scope === scopeKey ? query.pagination : undefined
  const [settled, setSettled] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query.search), 220)
    return () => clearTimeout(timer)
  }, [query.search])
  const [pickedLabels, setPickedLabels] = useState<Record<string, string>>({})
  const results = useQuery({
    queryKey: ['dashboard', 'collection', model, 'relationship', targetLocale, query.search, pagination, filters, stage],
    enabled: query.search === settled && canBrowse && !disabled && !gallery && Boolean(target) && target?.hierarchy !== true,
    staleTime: 20_000, gcTime: 30_000,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) => client.listDocuments(model, { locale: targetLocale, stage,
      ...(pagination !== undefined ? { pagination } : {}), view: 'relationship', search: query.search, ...(filters ? { filters } : {}) }, signal),
  })
  const info = results.data?.pagination
  function navigateResults(direction: 'prev' | 'next') {
    if (!info || !info.nav.has[direction]) return
    const pagination = info.mode === 'page' ? { page: info.nav.pages[direction]!, limit: info.limit, total: true }
      : { mode: 'cursor' as const, limit: info.limit, ...(direction === 'prev' ? { before: info.nav.cursors.prev! } : { after: info.nav.cursors.next! }) }
    setQuery({ search: query.search, scope: scopeKey, pagination })
  }
  const resolvedReferences = useQuery({
    queryKey: ['dashboard', 'relationship-references', model, selected, targetLocale, stage],
    enabled: selected.length > 0 && Boolean(target) && !target?.upload,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const references = []
      // The endpoint deliberately bounds each request. Preserve large existing
      // many-reference fields without sending an unbounded identifier payload.
      for (let offset = 0; offset < selected.length; offset += 20) {
        const batch = selected.slice(offset, offset + 20)
        const result = await client.resolveSearchReferences({
          ids: batch.map(id => ({ model, id })),
          stage,
          ...(targetLocale ? { locale: targetLocale } : {}),
        }, signal)
        references.push(...result.references)
      }
      return references
    },
  })
  const eligibility = useQuery({
    queryKey: ['dashboard', 'relationship-eligibility', model, selected, targetLocale, stage, filters],
    enabled: Boolean(filters && target && selected.length && canBrowse),
    queryFn: async ({ signal }) => {
      for (const id of selected) {
        const { document } = await client.getDocument(model, id, targetLocale, signal, stage)
        if (!document || !Object.entries(filters ?? {}).every(([key, value]) =>
          document[key] != null && String(document[key]) === value)) return false
      }
      return true
    },
  })
  const outsideFilter = selected.length > 0 && (!canBrowse || !!filters && eligibility.data === false)
  const hierarchy = useQuery({
    queryKey: ['dashboard', 'hierarchy', model, targetLocale, stage],
    enabled: !disabled && target?.hierarchy === true,
    staleTime: 20_000,
    queryFn: ({ signal }) => client.hierarchy(model, { locale: targetLocale, stage }, signal),
  })
  const available = Boolean(target) && !isUnavailableResource(results.error)
  const docs = available ? results.data?.results ?? [] : []
  const name = (record: DashboardDocument) => {
    const title = (target?.titleField ? record[target.titleField] : undefined) ?? record.title ?? record.name ?? record.label
    return typeof title === 'string' && title.trim() ? title : record.id
  }
  const rememberLabel = (record: DashboardDocument) => setPickedLabels(previous => ({ ...previous, [record.id]: name(record) }))
  const currentIds = () => {
    const current = getCurrent ? getCurrent() : value
    return Array.isArray(current) ? current.filter((entry): entry is string => typeof entry === 'string') : []
  }
  const same = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((entry, index) => entry === right[index])
  const galleries = useContext(ReferenceGalleries)
  const galleryField = useRef<ReferenceGallery | undefined>(undefined)
  galleryField.current = gallery && transferScope !== undefined ? {
    label, model, scope: transferScope, ids: currentIds, replace: onChange,
    available: () => writable.current && canWrite?.() !== false && Boolean(list.current),
    focus: () => requestAnimationFrame(() => addMediaTrigger.current?.focus({ preventScroll: true })),
  } : undefined
  useEffect(() => {
    if (!galleries || !fieldName || !gallery || transferScope === undefined) return
    const entry = () => galleryField.current
    galleries.current.set(fieldName, entry)
    return () => { if (galleries.current.get(fieldName) === entry) galleries.current.delete(fieldName) }
  }, [galleries, fieldName, gallery, transferScope])
  const transferTarget = (path: string, recordId: string) => {
    const source = galleryField.current
    const target = galleries?.current.get(path)?.()
    return source?.available() && target?.available() && fieldName !== path &&
      source.model === target.model && source.scope === target.scope && source.ids().includes(recordId) &&
      !target.ids().includes(recordId) ? target : undefined
  }
  const transfer = (path: string, recordId: string) => {
    const target = transferTarget(path, recordId)
    if (!target) { toast.error(message('media.gallery.moveUnavailable')); return }
    const before = currentIds()
    const after = before.filter(id => id !== recordId)
    const targetBefore = target.ids()
    const targetAfter = [...targetBefore, recordId]
    // Both changes belong to the same parent form and save scope.
    history.remember({ before, after, partner: { path, before: targetBefore, after: targetAfter } })
    onChange(after)
    target.replace(targetAfter)
    unpick([recordId])
    if (list.current?.closest('[role="dialog"]')) galleryField.current?.focus()
    else target.focus()
  }
  const change = (next: string[]) => {
    if (!writable.current || canWrite?.() === false || new Set(next).size !== next.length) return
    const before = currentIds()
    if (same(before, next)) return
    if (sortable) history.remember({ before, after: next })
    onChange(multiple ? next : next[0] ?? null)
  }
  const reorder = (next: string[]) => {
    const before = currentIds()
    if (next.length === before.length && next.every(record => before.includes(record))) change(next)
  }
  const travel = (direction: 'undo' | 'redo') => {
    if (!writable.current || canWrite?.() === false) return
    history.travel(direction, edit => {
      const partner = edit.partner && galleries?.current.get(edit.partner.path)?.()
      if (!same(currentIds(), direction === 'undo' ? edit.after : edit.before) || edit.partner && (
        !partner?.available() || !same(partner.ids(), direction === 'undo' ? edit.partner.after : edit.partner.before)
      )) {
        toast.info(message('editor.fields.array.historyReset'))
        return false
      }
      onChange(direction === 'undo' ? edit.before : edit.after)
      if (partner && edit.partner) partner.replace(direction === 'undo' ? edit.partner.before : edit.partner.after)
      clearSelection()
      return true
    })
  }
  const removeRecords = (records: readonly string[]) => {
    const before = currentIds()
    const position = Math.max(0, before.indexOf(records[0] ?? ''))
    change(before.filter(id => !records.includes(id)))
    unpick(records)
    requestAnimationFrame(() => {
      const actions = list.current?.querySelectorAll<HTMLButtonElement>('[data-list-item-action]')
      const next = actions?.[Math.min(position, actions.length - 1)] ?? addMediaTrigger.current ?? searchInput.current
      next?.focus({ preventScroll: true })
    })
  }
  const remove = (recordId: string) => {
    if (!writable.current) return
    if (multiple) {
      // Toggling a search result keeps focus in the picker.
      change(currentIds().filter(id => id !== recordId))
      unpick([recordId])
    } else onChange(null)
  }
  const select = (record: DashboardDocument) => {
    if (!writable.current) return
    rememberLabel(record)
    if (multiple) change([...new Set([...currentIds(), record.id])])
    else onChange(record.id)
  }
  const chosen = selected.filter(recordId => picked.has(recordId))
  const selectionTools = !disabled && chosen.length > 0 && <div role="group" aria-label={t('editor.fields.array.selectedActions')} className="flex flex-wrap items-center gap-1">
    <Text size="small">{t('editor.fields.array.selected', { count: chosen.length })}</Text>
    <Button size="sm" variant="ghost" type="button" disabled={same(selected, moveListSelection(selected, picked, -1))} onClick={() => reorder(moveListSelection(selected, picked, -1))}><Icon icon={icons.control.moveUp} />{t('editor.fields.array.moveUp')}</Button>
    <Button size="sm" variant="ghost" type="button" disabled={same(selected, moveListSelection(selected, picked, 1))} onClick={() => reorder(moveListSelection(selected, picked, 1))}><Icon icon={icons.control.moveDown} />{t('editor.fields.array.moveDown')}</Button>
    <Button size="sm" variant="ghost" type="button" onClick={() => removeRecords(chosen)}>{gallery ? <Icon icon={icons.action.remove} /> : <Icon icon={icons.action.unlink} />}{t(gallery ? 'media.gallery.removeSelected' : 'editor.relationships.removeSelectedRecords')}</Button>
    <Button size="sm" variant="ghost" type="button" onClick={clearSelection}><Icon icon={icons.action.remove} />{t('editor.fields.array.clearSelection')}</Button>
  </div>
  const historyTools = !disabled && sortable && (history.canUndo || history.canRedo) &&
    <DropdownMenu>
      <DropdownMenu.Trigger asChild><Button type="button" size="sm" variant="ghost"><Icon icon={icons.control.menu} />{t('editor.fields.array.actions')}</Button></DropdownMenu.Trigger>
      <DropdownMenu.Content className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
        <DropdownMenu.Item disabled={!history.canUndo} onSelect={() => travel('undo')}><Icon icon={icons.editor.undo} />{t('editor.fields.array.undo')}</DropdownMenu.Item>
        <DropdownMenu.Item disabled={!history.canRedo} onSelect={() => travel('redo')}><Icon icon={icons.editor.redo} />{t('editor.fields.array.redo')}</DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu>
  const titleOf = (recordId: string) => {
    const match = docs.find(record => record.id === recordId)
    const node = hierarchy.data?.nodes.find(item => item.id === recordId)
    const resolved = resolvedReferences.data?.find(reference => reference.model === model && reference.id === recordId)
    if (resolvedReferences.isError || resolved?.available === false) return t('editor.relationships.targetUnavailable')
    if (resolved?.available) return resolved.title ?? recordId
    if (selected.includes(recordId) && resolvedReferences.isPending && !target?.upload) return t('editor.relationships.checkingReference')
    return available ? pickedLabels[recordId] ?? node?.title ?? (match ? name(match) : recordId) : t('editor.relationships.targetUnavailable')
  }
  const present = (content: ReactNode) => renderSurface ? renderSurface(content, gallery) : content
  const rows = docs.map((record, index) => {
    const controlId = `${id}-${index}`
    const checked = selected.includes(record.id)
    return <div key={record.id} className="flex min-h-9 items-center gap-2 px-3 py-1.5 has-[[data-checked]]:bg-ui-bg-subtle">
      {multiple
        ? <Checkbox id={controlId} checked={checked} onCheckedChange={next => next === true ? select(record) : remove(record.id)} />
        : <RadioGroup.Item id={controlId} value={record.id} />}
      <Label htmlFor={controlId} className="min-w-0 flex-1 cursor-pointer truncate" title={name(record)}>{name(record)}</Label>
    </div>
  })

  if (gallery) return present(<div ref={list} id={inputId} role="group" aria-label={label} aria-describedby={describedBy} aria-invalid={invalid} className="grid gap-3"
    onDragOver={event => {
      if (event.currentTarget.contains(event.target as Node) && event.dataTransfer.types.includes('Files')) event.preventDefault()
    }}
    onDrop={event => {
      if (!event.currentTarget.contains(event.target as Node) || !event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      const files = Array.from(event.dataTransfer.files)
      if (disabled || mediaPicker || !files.length) return
      if (files.length > 100) { toast.error(message('media.uploadLimit')); return }
      addMediaTrigger.current?.focus()
      setMediaPicker({ epoch, files })
    }}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Text size="small" className="text-ui-fg-subtle">{t('editor.fields.array.itemCount', { count: selected.length })}</Text>
      {!disabled && <div className="flex gap-2">
        {historyTools}
        <Button ref={addMediaTrigger} size="sm" variant="secondary" type="button" onClick={() => setMediaPicker({ epoch })}><Icon icon={icons.action.create} />{t('media.gallery.add')}</Button>
      </div>}
    </div>
    {selectionTools}
    {selected.length ? <ReorderableList grid label={t('editor.fields.array.reorderList', { field: label })} showHandles={!disabled}
      items={selected.map(id => ({ id, label: titleOf(id) }))} onReorder={reorder} renderItem={(recordId, _index, grip) => <GalleryItem
        client={client} collection={model} usage={{ model, assetId: recordId }} fallbackLabel={titleOf(recordId)} grip={grip}
        index={selected.indexOf(recordId)} total={selected.length} disabled={disabled ?? false} busy={false} selected={picked.has(recordId)}
        canRemove onSelect={checked => togglePick(recordId, checked)} onMove={to => reorder(moveListItem(currentIds(), currentIds().indexOf(recordId), to))}
        onRemove={() => removeRecords([recordId])}
        destinations={() => [...(galleries?.current.keys() ?? [])].flatMap(path => {
          const target = transferTarget(path, recordId)
          return target ? [{ path, label: target.label }] : []
        })} onTransfer={path => transfer(path, recordId)}
        onReplace={(_original, usage) => {
          const ids = currentIds()
          if (!ids.includes(recordId) || usage.model !== model || ids.includes(usage.assetId)) {
            toast.error(message('media.gallery.referenceAlreadyAttached'))
            return
          }
          change(ids.map(id => id === recordId ? usage.assetId : id))
        }} />} /> : <Text size="small" className="text-ui-fg-subtle">{t('media.gallery.empty')}</Text>}
    {mediaPicker && !disabled && <AssetPicker client={client} mode="multiple" collections={[model]} droppedFiles={mediaPicker.files}
      onClose={() => setMediaPicker(undefined)} onSelect={choices => {
        if (mediaPicker.epoch === (editorial?.historyEpoch() ?? 0)) change([...new Set([...currentIds(), ...choices.map(choice => choice.document.id)])])
        setMediaPicker(undefined)
      }} />}
  </div>)

  return present(<div ref={list} className="grid min-w-0 gap-2" role="group" aria-label={label}
    id={disabled ? inputId : undefined} aria-describedby={disabled ? describedBy : undefined} aria-invalid={disabled ? invalid : undefined}>
    {outsideFilter && <Text role="alert" size="small" className="text-ui-fg-error">{t('editor.relationships.outsideFilter')}</Text>}
    {sortable && selectionTools}
    {sortable && selected.length > 0 && <ReorderableList label={t('editor.fields.array.reorderList', { field: label })} showHandles={!disabled && available}
      items={selected.map(id => ({ id, label: titleOf(id) }))} onReorder={reorder} renderItem={(recordId, _index, grip) => {
        const title = titleOf(recordId)
        const position = selected.indexOf(recordId)
        const canPeek = available && related && (related.canPeek?.(model, recordId) ?? true)
        return <div className="flex items-center gap-2 rounded-md border border-ui-border-base bg-ui-bg-base p-1.5">
          {grip}
          {!disabled && <Checkbox checked={picked.has(recordId)} aria-label={t('editor.fields.array.selectItem', { item: title })}
            onCheckedChange={checked => togglePick(recordId, checked === true)} />}
          {!disabled && available && related?.canEdit(model, recordId)
            ? <Button type="button" size="sm" variant="ghost" className="min-w-0 justify-start" title={title}
                aria-label={t('editor.relationships.editSelected', { document: title })}
                onClick={event => related.open({ kind: 'edit', model, id: recordId, locale: targetLocale, opener: event.currentTarget, updated: rememberLabel })}>
                <span className="truncate">{title}</span>
              </Button>
            : <Text as="span" size="small" className="min-w-0 truncate px-1" title={title}>{title}</Text>}
          {(!disabled || canPeek) && <DropdownMenu>
            <DropdownMenu.Trigger asChild><IconButton type="button" size="small" variant="ghost" className="ms-auto" data-list-item-action
              aria-label={t('editor.fields.array.itemActions', { item: title })}><Icon icon={icons.control.menu} /></IconButton></DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5">
              {canPeek && <DropdownMenu.Item onSelect={() => {
                const opener = list.current?.querySelectorAll<HTMLElement>('[data-list-item-action]')[position]
                if (opener) requestAnimationFrame(() => related?.open({ kind: 'peek', model, id: recordId, locale: targetLocale, opener }))
              }}><Icon icon={icons.action.preview} />{t('common.actions.peek')}</DropdownMenu.Item>}
              {!disabled && selected.length > 1 && <>
                {canPeek && <DropdownMenu.Separator />}
                <DropdownMenu.Group>
                  <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('editor.fields.array.organization')}</DropdownMenu.Label>
                  <ListMoveItems index={position} total={selected.length} onMove={to => reorder(moveListItem(currentIds(), currentIds().indexOf(recordId), to))} />
                </DropdownMenu.Group>
              </>}
              {!disabled && <>
                {(selected.length > 1 || canPeek) && <DropdownMenu.Separator />}
                <DropdownMenu.Item onSelect={() => removeRecords([recordId])}><Icon icon={icons.action.unlink} />{t('editor.relationships.remove')}</DropdownMenu.Item>
              </>}
            </DropdownMenu.Content>
          </DropdownMenu>}
        </div>
      }} />}
    {!sortable && selected.length > 0 && <ul className="flex flex-wrap gap-1.5 [&>li]:flex [&>li]:min-w-0 [&>li]:max-w-full [&>li]:items-center [&>li]:rounded-md [&>li]:border [&>li]:border-ui-border-base [&>li]:bg-ui-bg-subtle" aria-label={t('editor.relationships.selectedForField', { field: label })}>{selected.map(recordId => {
      const title = titleOf(recordId)
      return <li key={recordId}>
        {!disabled && available && !linkOnly && related?.canEdit(model, recordId)
          ? <Button type="button" size="sm" variant="ghost" className="min-w-0" title={title} aria-label={t('editor.relationships.editSelected', { document: title })} aria-haspopup="dialog"
              onClick={event => related.open({ kind: 'edit', model, id: recordId, locale: targetLocale, opener: event.currentTarget, updated: rememberLabel })}>
              <span className="truncate">{title}</span>
            </Button>
          : <Text as="span" size="small" className="truncate px-2" title={title}>{title}</Text>}
        {!disabled && <Tooltip content={t('editor.relationships.remove')}>
          <IconButton type="button" variant="ghost" size="small" className="shrink-0" aria-label={t('editor.relationships.removeSelected', { document: title })}
            onClick={() => remove(recordId)}><Icon icon={icons.control.close} /></IconButton>
        </Tooltip>}
      </li>
    })}</ul>}
    {historyTools}
    {disabled ? !selected.length && <Text size="small" className="text-ui-fg-subtle">{t('editor.relationships.empty')}</Text> : <>
      <div className="flex flex-wrap items-center gap-2"><SearchInput ref={searchInput} id={inputId} aria-describedby={describedBy} aria-invalid={invalid} className="min-w-0 flex-[1_1_10rem]" disabled={target?.searchable === false} value={query.search} maxLength={120} aria-label={t('editor.relationships.searchField', { field: label })} onChange={event => setQuery({ search: event.target.value })} />
      {!linkOnly && related?.canCreate(model) && <Button type="button" size="sm" variant="secondary" onClick={event =>
        related.open({ kind: 'create', model, locale: targetLocale, opener: searchInput.current ?? event.currentTarget, select: record => {
          rememberLabel(record)
          if (onCreate && !sortable) onCreate(record.id)
          else select(record)
        } })}><Icon icon={icons.action.create} />{t('editor.relationships.createAndSelect')}</Button>}</div>
      {!target ? <Text size="small" className="text-ui-fg-subtle">{t('editor.relationships.noAvailable')}</Text> : target.hierarchy && hierarchy.data
        ? <TreePicker nodes={hierarchy.data.nodes} label={label} value={selected} multiple={Boolean(multiple)} nonOverlapping={assignment === 'non-overlapping'}
          onChange={ids => change([...ids])} />
        : hierarchy.isError ? <div role="alert" className="mt-1 text-xs text-ui-fg-error">{dashboardErrorMessage(t, hierarchy.error)}</div>
        : results.isPending || target.hierarchy && hierarchy.isPending ? <div role="status" aria-label={t('editor.relationships.loading')}><Skeleton className="h-9 w-full" /></div>
        : results.isError ? <div role="alert" className="mt-1 text-xs text-ui-fg-error">{dashboardErrorMessage(t, results.error)}<Button type="button" variant="ghost" size="sm" loading={results.isFetching} onClick={() => void results.refetch()}><Icon icon={icons.action.refresh} />{t('common.actions.retry')}</Button></div>
        : !rows.length ? <Text size="small" className="text-ui-fg-subtle" role="status">{query.search ? t('editor.relationships.noMatches') : t('editor.relationships.noAvailable')}</Text>
        : multiple ? <div className="grid max-h-56 divide-y divide-ui-border-base overflow-auto rounded-md border border-ui-border-base bg-ui-bg-base" role="group" aria-label={label}>{rows}</div>
        : <RadioGroup className="grid max-h-56 divide-y divide-ui-border-base overflow-auto rounded-md border border-ui-border-base bg-ui-bg-base" aria-label={label} value={selected[0] ?? ''} onValueChange={recordId => {
          const record = docs.find(item => item.id === recordId)
          if (record) select(record)
        }}>{rows}</RadioGroup>}
      {info && (info.nav.has.prev || info.nav.has.next) && <div className="flex flex-wrap items-center justify-between gap-2 text-ui-fg-subtle">
        <Button type="button" variant="secondary" size="sm" disabled={!info.nav.has.prev} onClick={() => navigateResults('prev')}><Icon icon={icons.control.left} />{t('common.actions.previous')}</Button>
        {info.mode === 'page' && <Text size="xsmall">{t('editor.relationships.pagination', { page: info.page, total: info.total?.pages ?? 1 })}</Text>}
        <Button type="button" variant="secondary" size="sm" disabled={!info.nav.has.next} onClick={() => navigateResults('next')}><Icon icon={icons.control.right} />{t('common.actions.next')}</Button>
      </div>}
    </>}
  </div>)
}
