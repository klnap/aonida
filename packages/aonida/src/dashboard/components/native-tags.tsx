import { TagIllustration, Plus, ChevronDownMini, ChevronRightMini, EllipsisHorizontal } from '../../icons.js'
import { useSidebar } from './ui/sidebar.js'
import { Tabs } from './ui/tabs.js'
import { DropdownMenu } from './ui/dropdown-menu.js'
import { ColorPicker } from './ui/color-picker.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'
import type { Tag, TagCommand, TagFilter } from 'aonida/contracts/dashboard'
import { useBootstrap, useDashboardClient } from '../api/dashboard-queries.js'
import { message } from '../i18n/errors.js'
import { defaultModelLocale } from '../workspace/locale-scope.js'
import { dashboardRoutes } from '../navigation/dashboard-routes.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { Button } from './ui/button.js'
import { Input } from './ui/input.js'
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from './ui/dialog.js'
import { useDashboardToast } from './dashboard-toast.js'
import { DropHandle, DropZone, useDropIntent } from './drop-surface.js'
import type { DropRequest, DropTarget } from './drop-operation.js'

const tagKey = ['dashboard','native-tags'] as const
const newAssignmentRequestId = () => `${Date.now()}:${crypto.randomUUID()}`
const control = 'w-full rounded-md border border-ui-border-base bg-ui-bg-base p-2 text-sm'
type Scope = { model: string; documentIds: string[]; locale?: string | undefined }

function useTagAccess() {
  const data = useBootstrap().data
  const can = (action: string) => Boolean(data?.permissions?.includes('tags:' + action))
  return { read: can('read'), assignments: can('read') && can('assignments-read'), write: (action: string) => data?.mutationsAllowed && can(action) }
}

function tagPaths(tags: readonly Tag[]) {
  const byId = new Map(tags.map(tag => [tag.id, tag]))
  const path = (tag: Tag) => {
    let name = tag.name
    let parent = tag.parentId
    for (let depth = 1; parent && depth < 16; depth++) {
      const item = byId.get(parent)
      if (!item) break
      name = item.name + ' / ' + name
      parent = item.parentId
    }
    return name
  }
  return [...byId.values()].map(tag => ({ ...tag, path: path(tag) })).sort((a,b) => a.path.localeCompare(b.path))
}

function useCatalog(enabled: boolean) {
  const client = useDashboardClient()
  return useQuery({
    queryKey: [...tagKey, 'catalog'], enabled, staleTime: 0,
    queryFn: async () => {
      const tags: Tag[] = []
      let page: number | null = 1
      while (page !== null) {
        const batch: import('@aonida/sdk/contracts').Paginated<Tag, { page: number }> = await client.tags({ action: 'list', pagination: { page } })
        tags.push(...batch.results)
        page = batch.pagination.nav.pages.next
      }
      return tagPaths(tags)
    },
  })
}
type Item = Tag & { path: string }

class StaleTag extends Error {}

function useChange(snapshot?: Tag) {
  const client = useDashboardClient()
  const cache = useQueryClient()
  return useMutation({
    mutationFn: async (command: TagCommand) => {
      // Updates replace all metadata. Recheck the snapshot before submitting the form.
      if (command.action === 'update' && snapshot) {
        const [current] = (await client.tags({action:'read',id:snapshot.id})).tags
        if (!current || current.updatedAt !== snapshot.updatedAt || current.color !== snapshot.color ||
          current.name !== snapshot.name || current.description !== snapshot.description) throw new StaleTag()
      }
      return client.tags(command)
    },
    onError: async (_,command) => {
      if (command.action === 'update' || command.action === 'move')
        await cache.invalidateQueries({queryKey:[...tagKey,'catalog']})
    },
    onSuccess: async (result, command) => {
      if ('documentIds' in command) {
        const assignmentKey = [...tagKey,'assigned',command.model,command.locale,command.documentIds]
        await cache.cancelQueries({ queryKey:assignmentKey, exact:true })
        cache.setQueryData(assignmentKey,result)
      }
      if (command.action === 'update' || command.action === 'create') {
        await cache.invalidateQueries({ queryKey: [...tagKey, 'catalog'] })
        return
      }
      const scope = 'model' in command ? [...tagKey, 'assigned', command.model] : tagKey
      await cache.invalidateQueries({ queryKey: scope, predicate: query => !('documentIds' in command) ||
        query.queryKey[4] !== command.locale || JSON.stringify(query.queryKey[5]) !== JSON.stringify(command.documentIds) })
      await cache.invalidateQueries({ predicate: ({ queryKey: key }) => key[0] === 'dashboard' &&
        (key[1] === 'collection' && Boolean(key[13]) || key[1] === 'media' && Boolean((key[2] as { tags?: unknown })?.tags)) })
    },
  })
}

function useSingleTagAssignment(locale?: string) {
  const client = useDashboardClient()
  const cache = useQueryClient()
  const toast = useDashboardToast()
  const access = useTagAccess()
  const latestAccess = useRef(access)
  const requests = useRef(new Map<string, string>())
  latestAccess.current = access

  async function refreshAssignments(model: string) {
    await cache.invalidateQueries({ queryKey: [...tagKey, 'assigned', model] })
    await cache.invalidateQueries({ predicate: ({ queryKey: key }) => key[0] === 'dashboard' &&
      (key[1] === 'collection' && Boolean(key[13]) || key[1] === 'media' && Boolean((key[2] as { tags?: unknown })?.tags)) })
  }

  return async function assign(model: string, documentIds: readonly string[], tagId: string, { signal, tracked = true }: { signal?: AbortSignal; tracked?: boolean } = {}) {
    const key = JSON.stringify([model, locale, [...documentIds].sort(), tagId])
    const requestId = tracked ? requests.current.get(key) ?? newAssignmentRequestId() : undefined
    if (requestId) requests.current.set(key, requestId)
    const command = { action: 'assign' as const, model, ...(locale ? { locale } : {}), documentIds, ids: [tagId], ...(requestId ? { requestId } : {}) }
    signal?.throwIfAborted()
    const result = await client.tags(command).catch(async (error: unknown) => {
      if (!requestId || !(error instanceof DashboardRequestError && (error.outcome === 'unknown' || error.outcome === 'committed'))) {
        requests.current.delete(key)
        throw error
      }
      signal?.throwIfAborted()
      return client.tags(command).catch(async (retryError: unknown) => {
        await refreshAssignments(model)
        throw retryError
      })
    })
    requests.current.delete(key)
    await refreshAssignments(model)
    const receipt = result.undo
    const canUndo = receipt && Date.parse(receipt.expiresAt) > Date.now() &&
      latestAccess.current.write('assign') && latestAccess.current.write('remove') &&
      (documentIds.length === 1 || latestAccess.current.write('bulk'))
    const contextAction = canUndo ? {
      label: message('common.actions.undo'), success: message('nativeTags.undone'), error: message('nativeTags.undoUnavailable'),
      run: async () => {
        const current = latestAccess.current
        if (Date.parse(receipt.expiresAt) <= Date.now() || !current.write('assign') || !current.write('remove') || documentIds.length > 1 && !current.write('bulk')) return false
        await client.tags({ action: 'undo', receipt: receipt.receipt })
        await refreshAssignments(model)
      },
    } : undefined
    const summary = message('nativeTags.assignmentSummary', { added: result.added ?? 0, unchanged: result.unchanged ?? documentIds.length })
    if (result.added) toast.success(summary, contextAction ? { contextAction } : undefined)
    else toast.info(summary)
    return result
  }
}

export function TagDropHandle({ resources, preview, locale }: {
  resources: readonly { readonly model: string; readonly id: string }[]
  preview?: React.ReactNode
  locale?: string | undefined
}) {
  const { t } = useTranslation('dashboard')
  const access = useTagAccess()
  const assign = useSingleTagAssignment(locale)
  const items = [...new Map(resources.map(resource => [JSON.stringify(resource), resource])).values()]
  const source = {
    items: items.map(item => ({ kind: item.model, id: item.id })), intents: ['assign'] as const,
    label: t('nativeTags.selection', { count: items.length }),
    ...(items.length === 1 && preview ? { preview } : {}),
    restoreFocus: () => document.querySelector<HTMLElement>('[data-dashboard-shell] main')?.focus({ preventScroll: true }),
    commit: async (request: DropRequest, signal: AbortSignal) => {
      const selectedModel = request.items[0]?.kind
      if (!selectedModel || request.items.length > 100 || request.items.some(item => item.kind !== selectedModel)) throw new Error('Invalid tag assignment selection.')
      await assign(selectedModel, request.items.map(item => item.id), request.target.id, { signal })
    },
  }
  return access.assignments && access.write('assign')
    ? <DropHandle source={source} /> : null
}

function TagAssignmentDropZone({ tag, expand, children }: { tag: Item; expand?: (() => void) | undefined; children: React.ReactNode }) {
  const { t } = useTranslation('dashboard')
  const access = useTagAccess()
  const target: DropTarget = {
    identity: { kind: 'tag', id: tag.id }, intent: 'assign', label: tag.path,
    accepts: (request: DropRequest) => {
      if (!access.assignments || !access.write('assign')) return t('nativeTags.denied')
      if (request.items.length > 100 || request.items.length > 1 && !access.write('bulk')) return t('nativeTags.limit')
      if (!request.items.length || request.items.some(item => item.kind !== request.items[0]?.kind)) return t('nativeTags.limit')
      return true
    },
    ...(expand ? { expand } : {}),
  }
  return <DropZone target={target}>
    {children}
  </DropZone>
}

function Feedback({ change }: { change: Pick<ReturnType<typeof useChange>, 'error' | 'data' | 'isSuccess' | 'isError'> }) {
  const { t } = useTranslation('dashboard')
  if (change.error instanceof StaleTag) return <p role="alert">{t('nativeTags.stale')}</p>
  if (change.isSuccess && change.data && 'added' in change.data && change.data.added !== undefined && change.data.unchanged !== undefined)
    return <p role="status">{t('nativeTags.assignmentSummary', { added:change.data.added, unchanged:change.data.unchanged })}</p>
  const code = change.error instanceof DashboardRequestError ? change.error.code : undefined
  return change.isError ? <p role="alert" className="text-ui-fg-error">{code === 'UNIQUE_CONFLICT' ? t('nativeTags.conflict') :
    code === 'INVALID_OPERATION' ? t('nativeTags.invalid') : code === 'RECORD_ACCESS_DENIED' ? t('nativeTags.denied') : t('nativeTags.error')}</p>
    : change.isSuccess ? <p role="status">{t('nativeTags.changed')}</p> : null
}

function Swatch({ tag }: { tag: Tag }) {
  return <span aria-hidden className="inline-block size-2.5 shrink-0 rounded-full border border-ui-border-strong" style={{ backgroundColor:tag.color }} />
}

function Choices({ tags, ids, set, assigned = [] }: { tags: Item[]; ids: readonly string[]; set(ids: string[]): void; assigned?: string[] }) {
  const { t } = useTranslation('dashboard')
  const [search, setSearch] = useState('')
  const visible = tags.filter(tag => tag.path.toLowerCase().includes(search.toLowerCase()))
  return <>
    <Input aria-label={t('nativeTags.search')} placeholder={t('nativeTags.search')} value={search} onChange={event => setSearch(event.target.value)} />
    <div className="grid max-h-56 gap-1 overflow-y-auto">
      {!visible.length && <p>{t('nativeTags.noResults')}</p>}
      {visible.map(tag => <label key={tag.id} className="flex items-center gap-2 rounded-md p-1 hover:bg-ui-bg-subtle">
        <input type="checkbox" checked={ids.includes(tag.id)} disabled={ids.length >= 50 && !ids.includes(tag.id)}
          onChange={event => set(event.target.checked ? [...ids,tag.id] : ids.filter(id => id !== tag.id))} />
        <Swatch tag={tag} /><span className="truncate" title={tag.path}>{tag.path}</span>{assigned.includes(tag.id) && <span aria-label={t('nativeTags.selected')}>✓</span>}
      </label>)}
    </div>
  </>
}

export function TagFilterButton({ value, onChange }: { value?: TagFilter | undefined; onChange(value?: TagFilter): void }) {
  const { t } = useTranslation('dashboard')
  const [open, setOpen] = useState(false)
  const access = useTagAccess()
  const catalog = useCatalog(open && access.assignments)
  const [filter, set] = useState<TagFilter>({})
  if (!access.assignments) return null
  return <div className="flex items-center gap-2">
    <Button size="sm" variant={value ? 'default' : 'secondary'} onClick={() => { set(value ?? {}); setOpen(true) }}>{t('nativeTags.filter')}</Button>
    {value && <Button size="sm" variant="ghost" onClick={() => onChange()}>{t('nativeTags.clear')}</Button>}
    <Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogHeader><DialogTitle>{t('nativeTags.filter')}</DialogTitle></DialogHeader>
      <DialogBody><div className="grid gap-3">
        <label><input type="checkbox" checked={!!filter.untagged} onChange={event => set({ untagged:event.target.checked })} /> {t('nativeTags.untagged')}</label>
        {!filter.untagged && <>
          {catalog.data ? <Choices tags={catalog.data} ids={filter.ids ?? []} set={ids => set({ ...filter,ids })} /> : t(catalog.error ? 'nativeTags.failed' : 'nativeTags.loading')}
          <label><input type="checkbox" checked={filter.match === 'all'} onChange={event => set({ ...filter,match:event.target.checked ? 'all' : 'any' })} /> {t('nativeTags.all')}</label>
          <label><input type="checkbox" checked={!!filter.includeDescendants} onChange={event => set({ ...filter,includeDescendants:event.target.checked })} /> {t('nativeTags.descendants')}</label>
        </>}
        <Button disabled={!filter.untagged && !filter.ids?.length} onClick={() => { onChange(filter); setOpen(false) }}>{t('nativeTags.apply')}</Button>
      </div></DialogBody>
    </DialogContent></Dialog>
  </div>
}

export function ResourceTags({ model, documentIds, locale, initialOpen, onClose }: Scope & { initialOpen?: boolean; onClose?(): void }) {
  const { t } = useTranslation('dashboard')
  const [open,setOpen] = useState(Boolean(initialOpen))
  const access = useTagAccess()
  if (!access.assignments || !documentIds.length || documentIds.length > 1 && !access.write('bulk')) return null
  const title = documentIds.length === 1 ? t('nativeTags.single') : t('nativeTags.selection', { count:documentIds.length })
  return <div>
    {!initialOpen && <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>{title}</Button>}
    <Dialog open={open} onOpenChange={next => { setOpen(next); if (!next) onClose?.() }}>
      <DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <DialogBody>{open && (documentIds.length > 100 ? t('nativeTags.limit') :
          <Assignments model={model} documentIds={documentIds} locale={locale} />)}</DialogBody>
      </DialogContent>
    </Dialog>
  </div>
}

export function useTagColumn({ model,documentIds,locale }: Scope, visible: boolean) {
  const client = useDashboardClient()
  const query = useQuery({ queryKey:[...tagKey,'assigned',model,locale,documentIds], enabled:visible && !!documentIds.length,
    queryFn:() => client.tags({ action:'assigned',model,documentIds,...(locale ? { locale } : {}) }) })
  const { t } = useTranslation('dashboard')
  return useMemo(() => {
    const labels = new Map(tagPaths(query.data?.tags ?? []).map(tag => [tag.id,tag]))
    return (id: string) => {
      if (query.error) return t('nativeTags.failed')
      if (!query.data) return t('nativeTags.loading')
      const tags = (query.data.assignments[id] ?? []).flatMap(key => labels.get(key) ?? [])
      return <span className="block max-w-48 truncate" title={tags.map(tag => tag.path).join(', ')}>
        {tags.map(tag => <span className="me-2" key={tag.id}><Swatch tag={tag}/> {tag.name}</span>)}
      </span>
    }
  },[query.data,query.error,t])
}

function Assignments({ model, documentIds, locale }: Scope) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const catalog = useCatalog(true)
  const change = useChange()
  const assign = useSingleTagAssignment(locale)
  const access = useTagAccess()
  const [creating, setCreating] = useState(false)
  const [ids,set] = useState<string[]>([])
  const scope = { model,documentIds,...(locale ? { locale } : {}) }
  const query = useQuery({ queryKey:[...tagKey,'assigned',model,locale,documentIds], queryFn:() => client.tags({ action:'assigned',...scope }) })
  const singleAssignment = useMutation({
    mutationFn: (id: string) => assign(model, documentIds, id, { tracked: query.data?.tracksAssignments === true }),
    onSuccess: () => set([]),
  })
  const pending = change.isPending || singleAssignment.isPending
  if (query.error || catalog.error) return <p role="alert">{t('nativeTags.failed')}</p>
  if (!query.data || !catalog.data) return <p role="status">{t('nativeTags.loading')}</p>
  const assigned = [...new Set(Object.values(query.data.assignments).flat())]
  const run = (action:'assign'|'remove', selected = ids) => {
    singleAssignment.reset()
    change.reset()
    if (action === 'assign' && selected.length === 1) singleAssignment.mutate(selected[0]!)
    else change.mutate({ action, ...scope, ids: selected }, { onSuccess: () => set([]) })
  }
  return <div className="grid gap-3">
    <strong>{assigned.length ? t('nativeTags.selected') : t('nativeTags.noSelection')}</strong>
    <div className="flex flex-wrap gap-1">{catalog.data.filter(tag => assigned.includes(tag.id)).map(tag =>
      <Button key={tag.id} variant="secondary" size="sm" title={tag.path} disabled={pending || !access.write('remove')} onClick={() => run('remove',[tag.id])}>
        <Swatch tag={tag}/><span className="max-w-48 truncate">{tag.path}</span>{access.write('remove') && ' ×'}
      </Button>)}</div>
    <Choices tags={catalog.data} ids={ids} set={set} assigned={assigned} />
    <div className="flex flex-wrap gap-2">
      {access.write('assign') && <Button disabled={!ids.length || pending} onClick={() => run('assign')}>{t('nativeTags.assign')}</Button>}
      {access.write('remove') && <Button variant="secondary" disabled={!ids.length || pending} onClick={() => run('remove')}>{t('nativeTags.remove')}</Button>}
    </div>
    {access.write('create') && <div>
      <Button variant="secondary" aria-expanded={creating} onClick={() => setCreating(!creating)}>{t('nativeTags.create')}</Button>
      {creating && <Manage tag={undefined} tags={catalog.data} close={() => setCreating(false)} />}
    </div>}
    <Feedback change={singleAssignment.isIdle ? change : singleAssignment} />
  </div>
}

type NavigationProps = {
  children: React.ReactNode
  expanded: Readonly<Record<string,boolean>>
  onToggle(id:string, open:boolean):void
}

export function TagNavigation({children,expanded,onToggle}: NavigationProps) {
  const { t } = useTranslation('dashboard')
  const access = useTagAccess()
  const sidebar = useSidebar()
  const dropActive = useDropIntent('assign')
  if (!access.read || (!sidebar.isMobile && sidebar.state === "collapsed")) return children
  return <Tabs className="min-w-0 flex-col" value={dropActive || expanded['tags:panel'] ? 'tags' : 'browse'} onValueChange={value => onToggle('tags:panel',value === 'tags')}>
    <Tabs.List aria-label={t('navigation.primary')} className="h-8 w-full">
      <Tabs.Trigger value="browse">{t('nativeTags.primary')}</Tabs.Trigger>
      <Tabs.Trigger value="tags">{t('nativeTags.title')}</Tabs.Trigger>
    </Tabs.List>
    <Tabs.Content value="browse"><div className="grid gap-1.5">{children}</div></Tabs.Content>
    <Tabs.Content value="tags"><TagTree expanded={expanded} onToggle={onToggle} /></Tabs.Content>
  </Tabs>
}

export function TagDropDock(props: Omit<NavigationProps, 'children'>) {
  const sidebar = useSidebar()
  const assigning = useDropIntent('assign')
  const sidebarVisible = sidebar.isMobile ? sidebar.openMobile : sidebar.state !== 'collapsed'
  return assigning && !sidebarVisible ? <ActiveTagDropDock {...props} /> : null
}

function ActiveTagDropDock({ expanded }: Omit<NavigationProps, 'children'>) {
  const [branches, setBranches] = useState(expanded)
  const { t } = useTranslation('dashboard')
  const access = useTagAccess()
  if (!access.assignments) return null
  return <aside aria-label={t('nativeTags.title')}
    className="fixed inset-x-3 bottom-16 z-[55] max-h-[50dvh] max-w-80 overflow-y-auto rounded-lg border bg-ui-bg-base p-3 shadow-lg">
    <TagTree expanded={branches} onToggle={(key, open) => setBranches(previous => ({ ...previous, [key]: open }))} assignmentOnly />
  </aside>
}

function preview(color:string) {
  // The illustration has two solid blue fills underneath its gradient layers.
  return <TagIllustration aria-hidden className="size-5 shrink-0 [&_g>path:first-child]:fill-current [&>path]:stroke-ui-fg-base [&>path]:stroke-opacity-40" style={{color}} />
}

function TagTree({ expanded, onToggle, assignmentOnly = false }: Omit<NavigationProps, 'children'> & { assignmentOnly?: boolean }) {
  const { t } = useTranslation('dashboard')
  const access = useTagAccess()
  const client = useDashboardClient()
  const cache = useQueryClient()
  const toast = useDashboardToast()
  const [selected,select] = useState<string>()
  const rows = useRef(new Map<string, HTMLLIElement>())
  const returnTo = useRef<HTMLButtonElement | null>(null)
  const [panel,show] = useState<{tag?:Item; mode:string}>()
  const [search,find] = useState('')
  const [dropExpanded, setDropExpanded] = useState<readonly string[]>([])
  const dropActive = useDropIntent('assign')
  useEffect(() => {
    if (!dropActive) setDropExpanded([])
  }, [dropActive])
  const catalog = useCatalog(true)
  const groups = useMemo(() => {
    const children = new Map<string | null, Item[]>()
    for (const tag of catalog.data ?? []) {
      const group = children.get(tag.parentId) ?? []
      group.push(tag)
      children.set(tag.parentId,group)
    }
    return children
  },[catalog.data])
  const actions = [
    ['create','create',t('nativeTags.child')], ['update','update',t('nativeTags.rename')],
    ['update','color',t('nativeTags.changeColor')], ['update','description',t('nativeTags.editDescription')],
    ['move','move',t('nativeTags.move')], ['merge','target',t('nativeTags.into')], ['delete','delete',t('nativeTags.delete')],
  ] as const
  function moveDecision(itemId: string, parentId: string | null): true | string {
    const moving = catalog.data?.find(item => item.id === itemId)
    if (!moving) return t('nativeTags.stale')
    if (!access.write('move')) return t('nativeTags.denied')
    if (itemId === parentId) return t('nativeTags.invalid')
    let parent = parentId
    while (parent) {
      if (parent === itemId) return t('nativeTags.invalid')
      parent = catalog.data?.find(item => item.id === parent)?.parentId ?? null
    }
    if (moving.parentId === parentId) return t('nativeTags.invalid')
    if (catalog.data?.some(item => item.id !== itemId && item.parentId === parentId && item.name.normalize() === moving.name.normalize()))
      return t('nativeTags.conflict')
    return true
  }
  async function commitMove(request: DropRequest, signal: AbortSignal) {
    const moving = catalog.data?.find(item => item.id === request.items[0]?.id)
    if (request.items.length !== 1 || request.items[0]?.kind !== 'tag' || request.intent !== 'reparent' || !moving)
      throw new Error('Tag move request is stale.')
    const parentId = request.target.id === 'root' ? null : request.target.id
    if (moveDecision(moving.id, parentId) !== true) throw new Error('Tag move is not allowed.')
    signal.throwIfAborted()
    try {
      await client.tags({ action:'move', id:moving.id, parentId, expectedParentId:moving.parentId })
    } catch (error) {
      await cache.invalidateQueries({ queryKey:tagKey })
      const code = error instanceof DashboardRequestError ? error.code : undefined
      toast.error(code === 'CONCURRENCY_CONFLICT' ? message('nativeTags.stale') :
        code === 'UNIQUE_CONFLICT' ? message('nativeTags.conflict') :
        code === 'RECORD_ACCESS_DENIED' ? message('nativeTags.denied') :
        code === 'INVALID_OPERATION' ? message('nativeTags.invalid') : message('nativeTags.error'))
      throw error
    }
    await cache.invalidateQueries({ queryKey:tagKey })
    await cache.invalidateQueries({ predicate:({ queryKey:key }) => key[0] === 'dashboard' &&
      (key[1] === 'collection' && Boolean(key[13]) || key[1] === 'media' && Boolean((key[2] as { tags?: unknown })?.tags)) })
    select(moving.id)
    let parent = parentId
    while (parent) {
      onToggle('tags:branch:'+parent,true)
      parent = catalog.data?.find(item => item.id === parent)?.parentId ?? null
    }
    requestAnimationFrame(() => {
      rows.current.get(moving.id)?.querySelector<HTMLButtonElement>('[data-drop-handle]')?.focus({ preventScroll: true })
    })
  }
  function moveTarget(id: string, label: string): DropTarget {
    const parentId = id === 'root' ? null : id
    return {
      identity:{ kind:'tag-parent',id }, intent:'reparent',label,
      accepts: request => request.items.length === 1 && request.items[0]?.kind === 'tag'
        ? moveDecision(request.items[0].id,parentId) : t('nativeTags.invalid'),
      ...(id !== 'root' && groups.has(id) && { expand:() => onToggle('tags:branch:'+id,true) }),
    }
  }
  function row(tag:Item) {
    const key = 'tags:branch:'+tag.id
    const branch = !search && groups.has(tag.id)
    const open = !!expanded[key] || dropExpanded.includes(key)
    const Chevron = open ? ChevronDownMini : ChevronRightMini
    const menu = assignmentOnly ? [] : actions.filter(([permission,mode]) => access.write(permission) && !(mode === 'target' && groups.has(tag.id)))
    return <li key={tag.id} ref={node => {
      if (node) rows.current.set(tag.id, node)
      else rows.current.delete(tag.id)
    }}>
      <TagAssignmentDropZone tag={tag} expand={branch ? () => setDropExpanded(previous => previous.includes(key) ? previous : [...previous, key]) : undefined}>
      <DropZone target={moveTarget(tag.id,tag.path)}><div className="flex items-center rounded-md hover:bg-ui-bg-base-hover data-[active=true]:bg-ui-bg-base-pressed" data-active={selected === tag.id}>
        {branch ? <Button variant="ghost" size="sm" className="w-6 px-0" aria-label={t('nativeTags.toggle',{name:tag.name})}
          aria-expanded={open} onClick={() => onToggle(key,!open)}><Chevron /></Button> : !search && <span className="w-6 shrink-0" />}
        <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start px-1 aria-pressed:font-semibold" aria-pressed={selected === tag.id}
          onClick={event => {returnTo.current = event.currentTarget; select(tag.id); show({tag,mode:'browse'})}}>{preview(tag.color)}<span className="truncate" title={tag.path}>{search ? tag.path : tag.name}</span></Button>
        {!assignmentOnly && access.write('move') && <DropHandle source={{ items:[{kind:'tag',id:tag.id}], intents:['reparent'], revision:tag.updatedAt, label:t('hierarchy.drag',{title:tag.path}), commit:commitMove }} />}
        {!!menu.length && <DropdownMenu>
          <DropdownMenu.Trigger asChild><Button onFocus={event => { returnTo.current = event.currentTarget }} size="sm" variant="ghost" className="w-7 px-0" aria-label={t('nativeTags.actions',{name:tag.name})}><EllipsisHorizontal /></Button></DropdownMenu.Trigger>
          <DropdownMenu.Content align="start">
            {menu.map(([,mode,label]) => <DropdownMenu.Item key={mode} onSelect={() => show({tag,mode})}>{label}</DropdownMenu.Item>)}
          </DropdownMenu.Content>
        </DropdownMenu>}
      </div></DropZone>
      </TagAssignmentDropZone>
      {branch && open && <ul className="ps-3">{groups.get(tag.id)?.map(row)}</ul>}
    </li>
  }
  const visible = search ? catalog.data?.filter(tag => tag.path.toLowerCase().includes(search.toLowerCase())) : groups.get(null)
  return <section className="grid min-w-0 grid-cols-1 gap-1 overflow-x-auto">
    <Input aria-label={t('nativeTags.search')} placeholder={t('nativeTags.search')} value={search} onChange={event => find(event.target.value)} />
    <div className="flex items-center justify-between text-xs font-medium text-ui-fg-subtle">{t('nativeTags.title')}
      {!assignmentOnly && access.write('create') && <Button variant="ghost" size="sm" aria-label={t('nativeTags.create')} onClick={event => {returnTo.current=event.currentTarget; show({mode:'create'})}}><Plus /></Button>}
    </div>
    {!assignmentOnly && access.write('move') && <DropZone target={moveTarget('root',t('nativeTags.root'))}>
      <div className="rounded border border-dashed px-2 py-1 text-xs text-ui-fg-subtle">{t('nativeTags.root')}</div>
    </DropZone>}
    {catalog.error ? <p role="alert">{t('nativeTags.failed')}</p> : !catalog.data ? <p role="status">{t('nativeTags.loading')}</p>
      : !visible?.length ? <p>{t(search ? 'nativeTags.noResults':'nativeTags.empty')}</p> : <ul>{visible.map(row)}</ul>}
    <Dialog open={!!panel} onOpenChange={open => { if (!open) show(undefined) }}>
      <DialogContent finalFocus={() => returnTo.current}><DialogHeader><DialogTitle>{panel?.tag?.path ?? t('nativeTags.create')}</DialogTitle></DialogHeader>
        <DialogBody>{catalog.data && panel && <Manage initial={panel.mode} tag={panel.tag} tags={catalog.data} close={() => show(undefined)} />}</DialogBody>
      </DialogContent>
    </Dialog>
  </section>
}

export function SearchTagDialog({ id, close }: { id: string; close(): void }) {
  const { t } = useTranslation('dashboard')
  const access = useTagAccess()
  const catalog = useCatalog(access.read)
  const tag = catalog.data?.find(item => item.id === id)
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent>
      <DialogHeader><DialogTitle>{tag?.path ?? t('nativeTags.title')}</DialogTitle></DialogHeader>
      <DialogBody>{access.read && catalog.data && tag
        ? <Manage initial="browse" tag={tag} tags={catalog.data} close={close} />
        : <p role="status">{t(!access.read || catalog.error || catalog.data ? 'nativeTags.failed' : 'nativeTags.loading')}</p>}</DialogBody>
    </DialogContent>
  </Dialog>
}

function Manage({ tag,tags,close,initial }: { initial?:string; tag: Item | undefined; tags: Item[]; close(): void }) {
  const { t } = useTranslation('dashboard')
  const access = useTagAccess()
  const change = useChange(tag)
  const data = useBootstrap().data
  const [mode,setMode] = useState(initial ?? (tag ? 'browse' : 'create'))
  const [parent,move] = useState(mode === 'create' ? tag?.id ?? '' : mode === 'target' ? '' : tag?.parentId ?? '')
  const [color,setColor] = useState(mode === 'create' ? '#64748b' : tag?.color ?? '#64748b')
  const editing = mode === 'description' || mode === 'update'
  const [sources,choose] = useState<string[]>([])
  const [descendants,include] = useState(true)
  const [deletion,decide] = useState<'branch'|'promote'>()
  const run = (command: TagCommand) => change.mutate(command,{ onSuccess:close })
  const invalidParents = new Set(tag ? [tag.id] : [])
  if (tag) {
    const pending = [tag.id]
    while (pending.length) {
      const current = pending.pop()!
      for (const child of tags) if (child.parentId === current && !invalidParents.has(child.id)) {
        invalidParents.add(child.id)
        pending.push(child.id)
      }
    }
  }
  const options = tags.filter(item => mode === 'create' || !invalidParents.has(item.id)).map(item => <option key={item.id} value={item.id}>{item.path}</option>)
  const destination = tags.find(item => item.id === parent)
  const duplicateSibling = Boolean(tag && tags.some(item => item.id !== tag.id && item.parentId === (parent || null) &&
    item.name.normalize() === tag.name.normalize()))
  const destinationPath = destination ? `${destination.path}/${tag?.name ?? ''}` : tag?.name ?? ''
  const sameParent = tag?.parentId === (parent || null)
  const filter = { ids:tag ? [tag.id] : [], includeDescendants:descendants }
  return <div className="grid gap-3">
    {tag && mode === 'color' && <ColorPicker label={t('nativeTags.color')} defaultOpen renderPreview={preview} value={tag.color}
      disabled={change.isPending || change.isError} onCancel={close} onCommit={value => {
        if (value === tag.color) return close()
        run({action:'update',id:tag.id,name:tag.name,description:tag.description,color:value})
      }} />}
    {mode === 'target' && tag && <>
      <p>{t('nativeTags.mergeWarning')}</p>
      <select className={control} aria-label={t('nativeTags.into')} value={parent} onChange={event => move(event.target.value)}>
        <option value="">{t('nativeTags.into')}</option>{options}
      </select>
      <Button disabled={!parent || change.isPending} onClick={() => run({action:'merge',ids:[tag.id],targetId:parent})}>{t('nativeTags.into')}</Button>
    </>}
    {tag && mode === 'browse' && <div className="flex flex-wrap gap-1">
      {access.assignments && <Button variant="secondary" onClick={() => setMode('browse')}>{t('nativeTags.browse')}</Button>}
      {access.write('create') && <Button variant="secondary" onClick={() => { move(tag.id); setColor('#64748b'); setMode('create') }}>{t('nativeTags.child')}</Button>}
      {access.write('update') && <Button variant="secondary" onClick={() => setMode('update')}>{t('nativeTags.edit')}</Button>}
      {access.write('move') && <Button variant="secondary" onClick={() => setMode('move')}>{t('nativeTags.move')}</Button>}
      {access.write('merge') && <Button variant="secondary" onClick={() => setMode('merge')}>{t('nativeTags.merge')}</Button>}
      {access.write('delete') && <Button variant="secondary" onClick={() => setMode('delete')}>{t('nativeTags.delete')}</Button>}
    </div>}
    {mode === 'browse' && tag && <>
      <p className="break-words"><Swatch tag={tag}/> {tag.description}</p>
      {access.assignments && <>
        <label><input type="checkbox" checked={descendants} onChange={event => include(event.target.checked)} /> {t('nativeTags.descendants')}</label>
        <strong>{t('nativeTags.browse')}</strong>
        <SingletonMatch tags={tags} selected={tag.id} descendants={descendants} close={close} />
        {data?.models.filter(model => !model.singleton).map(model => model.upload
          ? <Link key={model.id} className="text-ui-fg-interactive" to={dashboardRoutes.media} search={{ collection:model.id,tags:filter }} onClick={close}>{model.label}</Link>
          : <Link key={model.id} className="text-ui-fg-interactive" to={dashboardRoutes.model} params={{ model:model.id }} search={{ tags:filter,stage:'draft' }} onClick={close}>{model.label}</Link>)}
      </>}
    </>}
    {(mode === 'create' || editing) && <form key={mode} className="grid gap-3" onSubmit={event => {
      event.preventDefault()
      const fields = new FormData(event.currentTarget)
      const metadata = { name:String(fields.get('name')), color, description:String(fields.get('description')) || null }
      run(editing && tag ? { action:'update',id:tag.id,...metadata } : { action:'create',parentId:parent || null,...metadata })
    }}>
      <label>{t('nativeTags.name')}<Input required name="name" maxLength={100} defaultValue={editing ? tag?.name : ''} /></label>
      <label>{t('nativeTags.description')}<textarea autoFocus={mode === 'description'} className={control} name="description" maxLength={1000} defaultValue={editing ? tag?.description ?? '' : ''} /></label>
      {!editing && <label>{t('nativeTags.parent')}<select className={control} value={parent} onChange={event => move(event.target.value)}><option value="">{t('nativeTags.root')}</option>{options}</select></label>}
      <div className="flex items-center justify-between">{t('nativeTags.color')}<ColorPicker label={t('nativeTags.color')} value={color} onCommit={setColor} renderPreview={preview} /></div>
      <Button type="button" variant="secondary" onClick={close}>{t('common.actions.cancel')}</Button>
      <Button type="submit" disabled={change.isPending || change.error instanceof StaleTag}>{mode === 'create' ? t('nativeTags.create') : t('common.actions.save')}</Button>
    </form>}
    {mode === 'move' && tag && <>
      <label>{t('nativeTags.parent')}<select className={control} value={parent} onChange={event => move(event.target.value)}><option value="">{t('nativeTags.root')}</option>{options}</select></label>
      <p>{tag.path} → {destinationPath}</p>
      {duplicateSibling && <p role="alert">{t('nativeTags.conflict')}</p>}
      <Feedback change={change} />
      <Button disabled={sameParent || duplicateSibling || change.isPending} onClick={() => run({ action:'move',id:tag.id,parentId:parent || null,expectedParentId:tag.parentId })}>{t('nativeTags.move')}</Button>
    </>}
    {mode === 'merge' && tag && <>
      <p>{t('nativeTags.mergeWarning')}</p>
      <Choices tags={tags.filter(item => item.id !== tag.id)} ids={sources} set={choose}/>
      <Button disabled={!sources.length || change.isPending} onClick={() => run({ action:'merge',ids:sources,targetId:tag.id })}>{t('nativeTags.merge')}</Button>
    </>}
    {mode === 'delete' && tag && <>
      <p>{t('nativeTags.warning')}</p>
      <label><input type="radio" name="deletion" checked={deletion === 'promote'} onChange={() => decide('promote')} /> {t('nativeTags.promote')}</label>
      <label><input type="radio" name="deletion" checked={deletion === 'branch'} onChange={() => decide('branch')} /> {t('nativeTags.branch')}</label>
      <Button variant="destructive" disabled={!deletion || change.isPending} onClick={() => deletion && run({ action:'delete',id:tag.id,mode:deletion })}>{t('nativeTags.confirm')}</Button>
    </>}
    <Feedback change={change}/>
  </div>
}

// Resolve only the chosen Singleton. Opening a tag must never fetch each Singleton.
function SingletonMatch({ tags, selected, descendants, close }: { tags: Item[]; selected: string; descendants: boolean; close(): void }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const data = useBootstrap().data
  const models = data?.models.filter(model => model.singleton) ?? []
  const [id,choose] = useState('')
  const model = models.find(model => model.id === id)
  const locale = model?.localization === 'none' ? undefined : defaultModelLocale(data,model)
  const result = useQuery({ queryKey:[...tagKey,'assigned',id,'single',locale], enabled:Boolean(model), queryFn:async () => {
    const { document } = await client.getSingleton(id,locale)
    if (!document) return []
    const response = await client.tags({ action:'assigned',model:id,documentIds:[document.id],...(locale ? { locale } : {}) })
    return response.assignments[document.id] ?? []
  } })
  if (!models.length) return null
  const matches = new Set([selected])
  if (descendants) {
    for (let depth=1;depth<16;depth++) {
      const size = matches.size
      for (const tag of tags) if (tag.parentId && matches.has(tag.parentId)) matches.add(tag.id)
      if (matches.size === size) break
    }
  }
  return <>
    <select className={control} aria-label={t('nativeTags.singleton')} value={id} onChange={event => choose(event.target.value)}>
      <option value="">{t('nativeTags.singleton')}</option>
      {models.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
    </select>
    {model && (result.error ? t('nativeTags.failed') : !result.data ? t('nativeTags.loading') :
      result.data.some(key => matches.has(key)) ? <Link to={dashboardRoutes.model} params={{ model:id }} onClick={close}>{model.label}</Link>
        : t('nativeTags.noResults'))}
  </>
}
