import { useEffect, useMemo, useRef, useState } from 'react'
import { Collection } from 'react-aria-components/Collection'
import { Tree, TreeItem, TreeItemContent } from 'react-aria-components/Tree'
import { DropIndicator, useDragAndDrop } from 'react-aria-components/useDragAndDrop'
import { Virtualizer, ListLayout } from 'react-aria-components/Virtualizer'
import { Button as AriaButton } from 'react-aria-components/Button'
import { IconFolderFilled, IconCategory, IconMapPin, IconShirt, IconDeviceLaptop, IconTag, IconBuildingStore, IconBox, IconRun, IconShoppingBag, IconLuggage } from '@tabler/icons-react'
import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover.js'
import { icons } from '../../components/icons.js'
import { Drawer } from '../../components/ui/drawer.js'
import { useTranslation } from 'react-i18next'
import type { HierarchyNode } from '@aonida/backend/dashboard-contract'
import { projectHierarchyMove } from './hierarchy-projection.js'

export type HierarchyItem = HierarchyNode & { children: HierarchyItem[] }
export const defaultHierarchyIcon = 'IconFolderFilled'
const iconOptions = [
  { id: 'IconFolderFilled', key: 'folder', Icon: IconFolderFilled },
  { id: 'IconCategory', key: 'category', Icon: IconCategory },
  { id: 'IconMapPin', key: 'location', Icon: IconMapPin },
  { id: 'IconShirt', key: 'clothing', Icon: IconShirt },
  { id: 'IconDeviceLaptop', key: 'device', Icon: IconDeviceLaptop },
  { id: 'IconTag', key: 'tag', Icon: IconTag },
  { id: 'IconBuildingStore', key: 'store', Icon: IconBuildingStore },
  { id: 'IconBox', key: 'box', Icon: IconBox },
  { id: 'IconRun', key: 'running', Icon: IconRun },
  { id: 'IconShoppingBag', key: 'shoppingBag', Icon: IconShoppingBag },
  { id: 'IconLuggage', key: 'luggage', Icon: IconLuggage },
]

export function hierarchyItems(nodes: readonly HierarchyNode[]): HierarchyItem[] {
  const items = new Map(nodes.map(node => [node.id, { ...node, children: [] as HierarchyItem[] }]))
  const roots: HierarchyItem[] = []
  for (const item of items.values()) {
    const parent = item.parentId ? items.get(item.parentId) : undefined
    if (parent) parent.children.push(item)
    else roots.push(item)
  }
  const sort = (siblings: HierarchyItem[]) => {
    siblings.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id))
    siblings.forEach(item => sort(item.children))
  }
  sort(roots)
  return roots
}

export function flattenHierarchy(items: readonly HierarchyItem[]): HierarchyNode[] {
  return items.flatMap(({ children, ...node }) => [node, ...flattenHierarchy(children)])
}

export function HierarchyIcon({ name, className }: { name: string | null; className?: string }) {
  const Icon = iconOptions.find(option => option.id === (name ?? defaultHierarchyIcon))?.Icon ?? IconFolderFilled
  return <Icon className={className ?? 'size-4 shrink-0 text-interactive'} aria-hidden="true" />
}

export function IconPicker({ value, onChange, label }: { value: string | null; onChange(value: string | null): void; label: string }) {
  const { t } = useTranslation('dashboard')
  const [query, setQuery] = useState('')
  const options = iconOptions.filter(option => t(`hierarchy.icons.names.${option.key}`).toLowerCase().includes(query.toLowerCase()) || option.id.toLowerCase().includes(query.toLowerCase()))
  const selected = iconOptions.find(option => option.id === value)
  return <Popover>
    <PopoverTrigger asChild><Button type="button" variant="outline" size="sm" aria-label={label}><HierarchyIcon name={value} />{t(selected ? `hierarchy.icons.names.${selected.key}` : 'hierarchy.icons.names.folder')}<icons.control.down aria-hidden="true" /></Button></PopoverTrigger>
    <PopoverContent align="start" className="w-64 p-2">
      <Input aria-label={t('hierarchy.icons.search')} placeholder={t('hierarchy.icons.search')} value={query} onChange={event => setQuery(event.target.value)} />
      <div className="mt-2 grid max-h-52 grid-cols-4 gap-1 overflow-y-auto" role="group" aria-label={t('hierarchy.icons.title')}>
        {options.map(({ id, key, Icon }) => <button key={id} type="button" aria-label={t(`hierarchy.icons.names.${key}`)} aria-pressed={value === id}
          className="flex size-10 items-center justify-center rounded-md text-interactive hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent"
          onClick={() => onChange(id)}><Icon className="size-5" aria-hidden="true" /></button>)}
      </div>
      <Button type="button" variant="ghost" size="sm" className="mt-2 w-full" onClick={() => onChange(null)}><IconFolderFilled className="size-4 text-interactive" aria-hidden="true" />{t('hierarchy.icons.reset')}</Button>
    </PopoverContent>
  </Popover>
}

function isDescendant(nodes: readonly HierarchyNode[], candidateId: string, ancestorId: string): boolean {
  let node = nodes.find(item => item.id === candidateId)
  while (node?.parentId) {
    if (node.parentId === ancestorId) return true
    node = nodes.find(item => item.id === node?.parentId)
  }
  return false
}

export function HierarchyTree({ nodes, label, onOpen, onSelect, onCreateChild, onMoveTo, selectedIds, onSelectionChange, selectionMode = 'none', searchable = false, onMove, changedIds, conflictIds, allowDrag = false }: {
  nodes: readonly HierarchyNode[]
  label: string
  onOpen?: (id: string) => void
  onSelect?: (id: string) => void
  onCreateChild?: (id: string) => void
  onMoveTo?: ((id: string) => void) | undefined
  selectedIds?: ReadonlySet<string>
  onSelectionChange?: (ids: ReadonlySet<string>) => void
  selectionMode?: 'none' | 'single' | 'multiple'
  searchable?: boolean
  onMove?: (id: string, targetId: string, position: 'before' | 'after' | 'on', placement?: { parentId: string | null; rank: number }) => void
  changedIds?: ReadonlySet<string>
  conflictIds?: ReadonlySet<string>
  allowDrag?: boolean
}) {
  const { t } = useTranslation('dashboard')
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(nodes.filter(node => nodes.some(candidate => candidate.parentId === node.id)).map(node => node.id)))
  const dragStartX = useRef(0)
  const dragDeltaX = useRef(0)
  const [draggedId, setDraggedId] = useState<string>()
  const [projectedOffset, setProjectedOffset] = useState(0)
  const surface = useRef<HTMLDivElement>(null)
  const treeLayout = useMemo(() => new ListLayout({ rowSize: 40, estimatedRowSize: 40 }), [])
  const items = useMemo(() => hierarchyItems(nodes), [nodes])
  const filtered = query ? filterItems(items, query) : items
  const visibleBranches = query ? new Set(flattenHierarchy(filtered).map(node => node.parentId).filter((id): id is string => id !== null)) : expanded
  const parentOf = useMemo(() => new Map(nodes.map(node => [node.id, node.parentId])), [nodes])
  const drag = useDragAndDrop({
    onDragStart: event => {
      dragStartX.current = event.x
      dragDeltaX.current = 0
      setProjectedOffset(0)
      setDraggedId(Array.from(event.keys, String)[0])
    },
    onDragMove: event => {
      const direction = surface.current && getComputedStyle(surface.current).direction === 'rtl' ? -1 : 1
      dragDeltaX.current = (event.x - dragStartX.current) * direction
      setProjectedOffset(Math.round(dragDeltaX.current / 16) * 16)
    },
    onDragEnd: () => setDraggedId(undefined),
    getItems: keys => Array.from(keys, key => {
      const item = nodes.find(node => node.id === String(key))
      const count = item ? subtreeCount(nodes, item.id) : 1
      return { 'text/plain': item?.title ?? String(key), 'application/x-aonida-icon': item?.icon ?? defaultHierarchyIcon, 'application/x-aonida-count': String(count) }
    }),
    onMove: event => {
      const draggedId = Array.from(event.keys, String)[0]
      if (draggedId && event.target.type === 'item') {
        const targetId = String(event.target.key)
        const placement = projectHierarchyMove(nodes, draggedId, targetId, event.target.dropPosition, dragDeltaX.current, 16, visibleBranches)
        if (placement) onMove?.(draggedId, targetId, event.target.dropPosition, placement)
      }
    },
    renderDropIndicator: target => {
      const placement = draggedId && target.type === 'item'
        ? projectHierarchyMove(nodes, draggedId, String(target.key), target.dropPosition, projectedOffset, 16, visibleBranches)
        : null
      let level = 1
      for (let parent = placement?.parentId; parent; parent = parentOf.get(parent)) level++
      return <DropIndicator target={target} style={{ marginInlineStart: `${level * 16}px` }}
        className={`h-px outline-hidden ${placement ? 'data-[drop-target]:bg-interactive' : ''}`} />
    },
    pointerDragSource: 'handle',
    renderDragPreview: items => <div className="flex items-center gap-2 rounded-md border border-border bg-popover px-3 py-2 text-sm shadow-lg"><HierarchyIcon name={items[0]?.['application/x-aonida-icon'] ?? null} /><span>{items[0]?.['text/plain']}</span>{Number(items[0]?.['application/x-aonida-count']) > 1 && <span className="text-muted-foreground">{items[0]?.['application/x-aonida-count']}</span>}</div>,
  })
  return <div ref={surface} className="flex min-h-0 flex-1 flex-col">
    {searchable && <div className="sticky top-0 z-10 border-b border-border bg-background p-3"><Input aria-label={t('hierarchy.search')} placeholder={t('hierarchy.search')} value={query} onChange={event => setQuery(event.target.value)} /></div>}
    <Virtualizer layout={treeLayout}>
    <Tree aria-label={label} items={filtered} selectionMode={selectionMode} {...(selectedIds ? { selectedKeys: selectedIds } : {})} expandedKeys={visibleBranches} onExpandedChange={keys => setExpanded(new Set(Array.from(keys, String)))} {...(allowDrag ? { dragAndDropHooks: drag.dragAndDropHooks } : {})}
      onAction={key => (onSelect ?? onOpen)?.(String(key))} onSelectionChange={keys => onSelectionChange?.(keys === 'all' ? new Set(nodes.map(node => node.id)) : new Set(Array.from(keys, String)))} className="min-h-0 max-h-[60vh] min-w-0 flex-1 overflow-auto outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
      {item => <TreeItem id={item.id} textValue={item.title} className="outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" >
        <TreeItemContent>
          {({ isExpanded, hasChildItems, level }) => <div data-tree-row="true" style={{ marginInlineStart: `${level * 16}px` }} className={`group/tree-row flex h-10 items-center gap-2 border-b border-border ps-3 pe-3 text-sm ${conflictIds?.has(item.id) ? 'bg-destructive/15' : changedIds?.has(item.id) ? 'bg-interactive/15' : ''}`}>
            {allowDrag && <AriaButton slot="drag" aria-label={t('hierarchy.drag', { title: item.title })} className="flex size-5 cursor-grab items-center justify-center text-muted-foreground active:cursor-grabbing"><icons.control.drag aria-hidden="true" /></AriaButton>}
            {hasChildItems ? <AriaButton slot="chevron" aria-label={t(isExpanded ? 'hierarchy.collapse' : 'hierarchy.expand')} className="flex size-5 items-center justify-center rounded hover:bg-accent"><icons.control.right className={isExpanded ? 'rotate-90 transition-transform' : 'transition-transform'} aria-hidden="true" /></AriaButton> : <span className="size-5" />}
            <HierarchyIcon name={item.icon} /><span className="min-w-0 flex-1 truncate">{item.title}</span>{item.path && <span className="hidden max-w-[40%] truncate text-xs text-muted-foreground md:block">{item.path}</span>}
            {onMoveTo && <AriaButton className="rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/tree-row:opacity-100 group-focus-within/tree-row:opacity-100" aria-label={t('hierarchy.moveTo', { title: item.title })} onPress={() => onMoveTo(item.id)}><icons.control.drag aria-hidden="true" /></AriaButton>}
            {onCreateChild && <button type="button" className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground" aria-label={t('hierarchy.createChild', { title: item.title })} onClick={event => { event.stopPropagation(); onCreateChild(item.id) }}><icons.action.create aria-hidden="true" /></button>}
          </div>}
        </TreeItemContent>
        {item.children.length > 0 && renderChildItems(item.children, changedIds, conflictIds, onCreateChild, onMoveTo, t, allowDrag)}
      </TreeItem>}
    </Tree>
    </Virtualizer>
  </div>
}

function filterItems(items: readonly HierarchyItem[], query: string): HierarchyItem[] {
  return items.flatMap(item => {
    const children = filterItems(item.children, query)
    return item.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()) || children.length ? [{ ...item, children }] : []
  })
}

export function TreePicker({ nodes, value, multiple = false, nonOverlapping = false, onChange, label, open, onOpenChange, triggerLabel, allowRoot = false }: {
  nodes: readonly HierarchyNode[]
  value: readonly string[]
  multiple?: boolean
  nonOverlapping?: boolean
  onChange(ids: readonly string[]): void
  label: string
  open?: boolean | undefined
  onOpenChange?: ((open: boolean) => void) | undefined
  triggerLabel?: string | undefined
  allowRoot?: boolean | undefined
}) {
  const { t } = useTranslation('dashboard')
  const [selected, setSelected] = useState<Set<string>>(() => new Set(value))
  const [blockedSelection, setBlockedSelection] = useState(false)
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isControlled = open !== undefined
  const isOpen = open ?? uncontrolledOpen
  const setOpen = (next: boolean) => {
    if (!next) {
      setSelected(new Set(value))
      setBlockedSelection(false)
    }
    if (isControlled) onOpenChange?.(next)
    else setUncontrolledOpen(next)
  }
  useEffect(() => setSelected(new Set(value)), [value])
  const cancel = () => setOpen(false)
  const confirm = () => { onChange([...selected]); setOpen(false) }
  return <Drawer open={isOpen} onOpenChange={setOpen}>
    {!isControlled && <Drawer.Trigger render={<Button type="button" variant="outline" className="justify-between" />}>{triggerLabel ?? label}<icons.control.down aria-hidden="true" /></Drawer.Trigger>}
    <Drawer.Content className="w-full sm:w-[min(90vw,36rem)]">
      <Drawer.Header><Drawer.Title>{label}</Drawer.Title></Drawer.Header>
      <Drawer.Body className="min-h-0"><div className="grid h-full min-h-0 gap-3">
        {allowRoot && <Button type="button" variant={selected.size === 0 ? 'outline' : 'secondary'} aria-pressed={selected.size === 0} onClick={() => { setSelected(new Set()); setBlockedSelection(false) }}>{t('hierarchy.root')}</Button>}
        {blockedSelection && <p role="status" className="text-sm text-muted-foreground">{t('hierarchy.assignmentBlocked')}</p>}
        <div className="flex h-[min(60vh,36rem)] min-h-0 flex-col"><HierarchyTree nodes={nodes} label={label} selectedIds={selected} selectionMode={multiple ? 'multiple' : 'single'} onSelectionChange={keys => {
          const allowed = new Set([...selected].filter(id => keys.has(id)))
          for (const id of keys) {
            if (nonOverlapping && !allowed.has(id) && [...allowed].some(existing => related(nodes, existing, id))) continue
            allowed.add(id)
          }
          setBlockedSelection(allowed.size !== keys.size)
          setSelected(multiple ? allowed : new Set([...allowed].slice(-1)))
        }} searchable /></div>
      </div></Drawer.Body>
      <Drawer.Footer><Button type="button" variant="secondary" onClick={cancel}>{t('common.actions.cancel')}</Button><Button type="button" onClick={confirm}>{t('common.actions.confirm')}</Button></Drawer.Footer>
    </Drawer.Content>
  </Drawer>
}

function renderChildItems(items: readonly HierarchyItem[], changed: ReadonlySet<string> | undefined, conflicts: ReadonlySet<string> | undefined, onCreateChild: ((id: string) => void) | undefined, onMoveTo: ((id: string) => void) | undefined, t: ReturnType<typeof useTranslation>['t'], allowDrag: boolean) {
  return <Collection items={items}>{child => <TreeItem id={child.id} textValue={child.title}>
    <TreeItemContent>{({ isExpanded, hasChildItems, level }) => <div data-tree-row="true" style={{ marginInlineStart: `${level * 16}px` }} className={`group/tree-row flex h-10 items-center gap-2 border-b border-border ps-3 pe-3 text-sm ${conflicts?.has(child.id) ? 'bg-destructive/15' : changed?.has(child.id) ? 'bg-interactive/15' : ''}`}>
      {allowDrag && <AriaButton slot="drag" aria-label={t('hierarchy.drag', { title: child.title })} className="flex size-5 cursor-grab items-center justify-center text-muted-foreground active:cursor-grabbing"><icons.control.drag aria-hidden="true" /></AriaButton>}
      {hasChildItems ? <AriaButton slot="chevron" aria-label={t(isExpanded ? 'hierarchy.collapse' : 'hierarchy.expand')} className="flex size-5 items-center justify-center rounded hover:bg-accent"><icons.control.right className={isExpanded ? 'rotate-90 transition-transform' : 'transition-transform'} aria-hidden="true" /></AriaButton> : <span className="size-5" />}
      <HierarchyIcon name={child.icon} /><span className="min-w-0 flex-1 truncate">{child.title}</span>{child.path && <span className="hidden max-w-[40%] truncate text-xs text-muted-foreground md:block">{child.path}</span>}
      {onMoveTo && <AriaButton className="rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/tree-row:opacity-100 group-focus-within/tree-row:opacity-100" aria-label={t('hierarchy.moveTo', { title: child.title })} onPress={() => onMoveTo(child.id)}><icons.control.drag aria-hidden="true" /></AriaButton>}
      {onCreateChild && <AriaButton className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground" aria-label={t('hierarchy.createChild', { title: child.title })} onPress={() => onCreateChild(child.id)}><icons.action.create aria-hidden="true" /></AriaButton>}
    </div>}</TreeItemContent>
    {child.children.length > 0 && renderChildItems(child.children, changed, conflicts, onCreateChild, onMoveTo, t, allowDrag)}
  </TreeItem>}</Collection>
}

function related(nodes: readonly HierarchyNode[], left: string, right: string): boolean {
  return isDescendant(nodes, left, right) || isDescendant(nodes, right, left)
}

function subtreeCount(nodes: readonly HierarchyNode[], id: string): number {
  return 1 + nodes.filter(node => node.parentId === id).reduce((count, child) => count + subtreeCount(nodes, child.id), 0)
}
