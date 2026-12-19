import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'
import type { Tag, TagCommand, TagFilter } from 'aonida/contracts/dashboard'
import { useBootstrap, useDashboardClient } from '../api/dashboard-queries.js'
import { defaultModelLocale } from '../workspace/locale-scope.js'
import { dashboardRoutes } from '../navigation/dashboard-routes.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { Button } from './ui/button.js'
import { Input } from './ui/input.js'
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from './ui/dialog.js'

const tagKey = ['dashboard','native-tags'] as const
const control = 'w-full rounded-md border border-ui-border-base bg-ui-bg-base p-2 text-sm'
type Scope = { model: string; documentIds: string[]; locale?: string | undefined }

function useTagAccess() {
  const data = useBootstrap().data
  const can = (action: string) => Boolean(data?.permissions?.includes('tags:' + action))
  return { read: can('read'), assignments: can('read') && can('assignments-read'), write: (action: string) => data?.mutationsAllowed && can(action) }
}

function useCatalog(enabled: boolean) {
  const client = useDashboardClient()
  return useQuery({
    queryKey: [...tagKey, 'catalog'], enabled, staleTime: 0,
    queryFn: async () => {
      const first = await client.tags({ action:'list', limit:500 })
      const tags = [...first.tags]
      for (let page = 2; page <= Math.ceil(first.total/500); page++)
        tags.push(...(await client.tags({ action:'list', limit:500, page })).tags)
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
    },
  })
}
type Item = Tag & { path: string }

function useChange() {
  const client = useDashboardClient()
  const cache = useQueryClient()
  return useMutation({
    mutationFn: (command: TagCommand) => client.tags(command),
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

function Feedback({ change }: { change: ReturnType<typeof useChange> }) {
  const { t } = useTranslation('dashboard')
  const code = change.error instanceof DashboardRequestError ? change.error.code : undefined
  return change.isError ? <p role="alert" className="text-ui-fg-error">{code === 'UNIQUE_CONFLICT' ? t('nativeTags.conflict') :
    code === 'INVALID_OPERATION' ? t('nativeTags.invalid') : code === 'RECORD_ACCESS_DENIED' ? t('nativeTags.denied') : t('nativeTags.error')}</p>
    : change.isSuccess ? <p role="status">{t('nativeTags.changed')}</p> : null
}

function Swatch({ tag }: { tag: Tag }) {
  return <span aria-hidden className="inline-block size-2.5 shrink-0 rounded-full" style={{ backgroundColor:tag.color }} />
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
  const catalog = useCatalog(visible)
  const query = useQuery({ queryKey:[...tagKey,'assigned',model,locale,documentIds], enabled:visible && !!documentIds.length,
    queryFn:() => client.tags({ action:'assigned',model,documentIds,...(locale ? { locale } : {}) }) })
  const { t } = useTranslation('dashboard')
  return useMemo(() => {
    const labels = new Map(catalog.data?.map(tag => [tag.id,tag]))
    return (id: string) => {
      if (catalog.error || query.error) return t('nativeTags.failed')
      if (!query.data || !catalog.data) return t('nativeTags.loading')
      const tags = (query.data.assignments[id] ?? []).flatMap(key => labels.get(key) ?? [])
      return <span className="block max-w-48 truncate" title={tags.map(tag => tag.path).join(', ')}>
        {tags.map(tag => <span className="me-2" key={tag.id}><Swatch tag={tag}/> {tag.name}</span>)}
      </span>
    }
  },[catalog.data,catalog.error,query.data,query.error,t])
}

function Assignments({ model, documentIds, locale }: Scope) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const catalog = useCatalog(true)
  const change = useChange()
  const access = useTagAccess()
  const [ids,set] = useState<string[]>([])
  const scope = { model,documentIds,...(locale ? { locale } : {}) }
  const query = useQuery({ queryKey:[...tagKey,'assigned',model,locale,documentIds], queryFn:() => client.tags({ action:'assigned',...scope }) })
  if (query.error || catalog.error) return <p role="alert">{t('nativeTags.failed')}</p>
  if (!query.data || !catalog.data) return <p role="status">{t('nativeTags.loading')}</p>
  const assigned = [...new Set(Object.values(query.data.assignments).flat())]
  const run = (action:'assign'|'remove', selected = ids) => change.mutate({ action,...scope,ids:selected }, { onSuccess:() => set([]) })
  return <div className="grid gap-3">
    <strong>{assigned.length ? t('nativeTags.selected') : t('nativeTags.noSelection')}</strong>
    <div className="flex flex-wrap gap-1">{catalog.data.filter(tag => assigned.includes(tag.id)).map(tag =>
      <Button key={tag.id} variant="secondary" size="sm" title={tag.path} disabled={change.isPending || !access.write('remove')} onClick={() => run('remove',[tag.id])}>
        <Swatch tag={tag}/><span className="max-w-48 truncate">{tag.path}</span>{access.write('remove') && ' ×'}
      </Button>)}</div>
    <Choices tags={catalog.data} ids={ids} set={set} assigned={assigned} />
    <div className="flex flex-wrap gap-2">
      {access.write('assign') && <Button disabled={!ids.length || change.isPending} onClick={() => run('assign')}>{t('nativeTags.assign')}</Button>}
      {access.write('remove') && <Button variant="secondary" disabled={!ids.length || change.isPending} onClick={() => run('remove')}>{t('nativeTags.remove')}</Button>}
    </div>
    {access.write('create') && <details><summary className="cursor-pointer">{t('nativeTags.create')}</summary>
      <Manage tag={undefined} tags={catalog.data} close={() => {}} /></details>}
    <Feedback change={change} />
  </div>
}

export function TagNavigation() {
  const { t } = useTranslation('dashboard')
  const access = useTagAccess()
  const [expanded,expand] = useState(false)
  const [selected,select] = useState<string>()
  const [search,find] = useState('')
  const catalog = useCatalog(access.read && expanded)
  const children = useMemo(() => {
    const groups = new Map<string | null, Item[]>()
    for (const tag of catalog.data ?? []) {
      const group = groups.get(tag.parentId) ?? []
      group.push(tag)
      groups.set(tag.parentId,group)
    }
    return groups
  },[catalog.data])
  if (!access.read) return null
  const button = (tag: Item) => <Button variant="ghost" size="sm" className="min-w-0 max-w-full" aria-pressed={selected === tag.id}
    onClick={() => select(tag.id)}><Swatch tag={tag}/><span className="truncate" title={tag.path}>{search ? tag.path : tag.name}</span></Button>
  function branch(id: string | null): React.ReactNode {
    return children.get(id)?.map(tag => children.has(tag.id)
      ? <details key={tag.id}><summary className="cursor-pointer truncate">{button(tag)}</summary><div className="ps-3">{branch(tag.id)}</div></details>
      : <div key={tag.id}>{button(tag)}</div>)
  }
  const tag = catalog.data?.find(item => item.id === selected)
  return <section className="grid min-w-0 gap-1 group-data-[collapsible=icon]:hidden">
    <Button variant="ghost" aria-expanded={expanded} onClick={() => expand(!expanded)}>{expanded ? '−' : '+'} {t('nativeTags.title')}</Button>
    {expanded && <>
      {access.write('create') && <Button variant="secondary" size="sm" onClick={() => select('new')}>{t('nativeTags.create')}</Button>}
      <Input aria-label={t('nativeTags.search')} placeholder={t('nativeTags.search')} value={search} onChange={event => find(event.target.value)} />
      {catalog.error ? <p role="alert">{t('nativeTags.failed')}</p> : !catalog.data ? <p role="status">{t('nativeTags.loading')}</p>
        : !catalog.data.length ? <p>{t('nativeTags.empty')}</p> : search ? catalog.data.filter(tag => tag.path.toLowerCase().includes(search.toLowerCase())).map(tag => <div key={tag.id}>{button(tag)}</div>) : branch(null)}
    </>}
    <Dialog open={selected === 'new' || Boolean(tag)} onOpenChange={open => { if (!open) select(undefined) }}>
      <DialogContent><DialogHeader><DialogTitle>{tag?.path ?? t('nativeTags.create')}</DialogTitle></DialogHeader>
        <DialogBody>{catalog.data && (tag || selected === 'new') && <Manage key={selected} tag={tag} tags={catalog.data} close={() => select(undefined)} />}</DialogBody>
      </DialogContent>
    </Dialog>
  </section>
}

function Manage({ tag,tags,close }: { tag: Item | undefined; tags: Item[]; close(): void }) {
  const { t } = useTranslation('dashboard')
  const access = useTagAccess()
  const change = useChange()
  const data = useBootstrap().data
  const [mode,setMode] = useState(tag ? 'browse' : 'create')
  const [parent,move] = useState(tag?.parentId ?? '')
  const [sources,choose] = useState<string[]>([])
  const [descendants,include] = useState(true)
  const [deletion,decide] = useState<'branch'|'promote'>()
  const run = (command: TagCommand) => change.mutate(command,{ onSuccess:close })
  const options = tags.filter(item => item.id !== tag?.id).map(item => <option key={item.id} value={item.id}>{item.path}</option>)
  const filter = { ids:tag ? [tag.id] : [], includeDescendants:descendants }
  return <div className="grid gap-3">
    {tag && <div className="flex flex-wrap gap-1">
      {access.assignments && <Button variant="secondary" onClick={() => setMode('browse')}>{t('nativeTags.browse')}</Button>}
      {access.write('create') && <Button variant="secondary" onClick={() => setMode('create')}>{t('nativeTags.child')}</Button>}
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
    {(mode === 'create' || mode === 'update') && <form key={mode} className="grid gap-3" onSubmit={event => {
      event.preventDefault()
      const fields = new FormData(event.currentTarget)
      const metadata = { name:String(fields.get('name')), color:String(fields.get('color')), description:String(fields.get('description')) || null }
      run(mode === 'update' && tag ? { action:'update',id:tag.id,...metadata } : { action:'create',parentId:tag?.id ?? null,...metadata })
    }}>
      <label>{t('nativeTags.name')}<Input required name="name" maxLength={100} defaultValue={mode === 'update' ? tag?.name : ''} /></label>
      <label>{t('nativeTags.color')}<input className="ms-2" name="color" type="color" defaultValue={mode === 'update' ? tag?.color : '#4263eb'} /></label>
      <label>{t('nativeTags.description')}<textarea className={control} name="description" maxLength={1000} defaultValue={mode === 'update' ? tag?.description ?? '' : ''} /></label>
      <Button type="submit" disabled={change.isPending}>{mode === 'create' ? t('nativeTags.create') : t('common.actions.save')}</Button>
    </form>}
    {mode === 'move' && tag && <>
      <label>{t('nativeTags.parent')}<select className={control} value={parent} onChange={event => move(event.target.value)}><option value="">{t('nativeTags.root')}</option>{options}</select></label>
      <Button disabled={change.isPending} onClick={() => run({ action:'move',id:tag.id,parentId:parent || null })}>{t('nativeTags.move')}</Button>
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
