import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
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
import { placeHierarchyNode, projectHierarchyMove, projectHierarchySlot } from './hierarchy-projection.js'
import type { HierarchyDropPosition, HierarchyRow, HierarchySlot } from './hierarchy-projection.js'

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

export function HierarchyTree({ nodes, label, onOpen, onSelect, onCreateChild, onMoveTo, selectedIds, onSelectionChange, selectionMode = 'none', searchable = false, onMove, changedIds, conflictIds, allowDrag = false, organizer = false }: {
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
  organizer?: boolean
}) {
  const { t } = useTranslation('dashboard')
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(nodes.filter(node => nodes.some(candidate => candidate.parentId === node.id)).map(node => node.id)))
  const [dragged, setDragged] = useState<{ id: string; pointer: boolean }>()
  const draggedId = dragged?.id
  const [dropTarget, setDropTarget] = useState<{ id: string; position: HierarchyDropPosition }>()
  const [pointerPlacement, setPointerPlacement] = useState<HierarchySlot & { slot: number }>()
  const treeRef = useRef<HTMLDivElement>(null)
  const pointerOrigin = useRef<{ x: number; centerOffset: number; direction: number } | undefined>(undefined)
  const pointerPosition = useRef<{ x: number; y: number } | undefined>(undefined)
  const pointerProjection = useRef<{ slot: number; depthChange: number; placement: HierarchySlot } | undefined>(undefined)
  const rowSize = organizer ? 49 : 40
  const indentWidth = organizer ? 40 : 16
  const treeLayout = useMemo(() => new ListLayout({ rowSize, estimatedRowSize: rowSize }), [rowSize])
  const items = useMemo(() => hierarchyItems(nodes), [nodes])
  const filtered = query ? filterItems(items, query) : items
  const visibleBranches = useMemo(() => {
    if (query) return new Set(flattenHierarchy(filtered).map(node => node.parentId).filter((id): id is string => id !== null))
    if (!dragged?.pointer || !expanded.has(dragged.id)) return expanded
    // Reserve a single row for the branch during a pointer drag.
    const visible = new Set(expanded)
    visible.delete(dragged.id)
    return visible
  }, [dragged, expanded, filtered, query])
  const visibleRows = useMemo(() => organizer ? hierarchyRows(filtered, item => visibleBranches.has(item.id)) : [], [filtered, organizer, visibleBranches])
  const sourceIndex = draggedId ? visibleRows.findIndex(row => row.id === draggedId) : -1
  const projectedPlacement = useMemo(() => {
    if (!organizer || !dragged) return undefined
    if (dragged.pointer) return pointerPlacement
    if (dropTarget) return projectHierarchyMove(nodes, dragged.id, dropTarget.id, dropTarget.position, 0, indentWidth, visibleBranches)
  }, [dragged, dropTarget, indentWidth, nodes, organizer, pointerPlacement, visibleBranches])
  const rowLayout = useMemo(() => {
    if (!organizer) return undefined
    const originalIndexes = new Map(visibleRows.map((row, index) => [row.id, index]))
    // Keep React Aria's hit targets in place throughout the drag. Move only the row surfaces.
    let projected = visibleRows
    if (pointerPlacement && dragged?.pointer && sourceIndex >= 0) {
      projected = visibleRows.slice()
      projected.splice(sourceIndex, 1)
      projected.splice(pointerPlacement.slot, 0, { id: dragged.id, depth: pointerPlacement.depth })
    } else if (projectedPlacement && draggedId) {
      projected = hierarchyRows(hierarchyItems(placeHierarchyNode(nodes, draggedId, projectedPlacement.parentId, projectedPlacement.rank)))
        .filter(row => originalIndexes.has(row.id))
    }
    return new Map(projected.map(({ id, depth }, index) => [id, {
      depth,
      offset: (index - originalIndexes.get(id)!) * rowSize,
      separator: Math.max(0, depth - (projected[index + 1]?.depth ?? depth)) * indentWidth,
    }]))
  }, [dragged, draggedId, indentWidth, nodes, organizer, pointerPlacement, projectedPlacement, rowSize, sourceIndex, visibleRows])
  const projectPointer = (x: number, y: number) => {
    const origin = pointerOrigin.current
    const tree = treeRef.current
    if (!origin || !tree || sourceIndex < 0 || visibleRows.length < 2) return undefined
    pointerPosition.current = { x, y }
    const slot = Math.max(0, Math.min(visibleRows.length - 1, Math.floor((tree.scrollTop + y + origin.centerOffset) / rowSize)))
    const depthChange = Math.round(((x - origin.x) * origin.direction) / indentWidth)
    const previous = pointerProjection.current
    if (!previous || previous.slot !== slot || previous.depthChange !== depthChange) {
      const placement = projectHierarchySlot(nodes, visibleRows, sourceIndex, slot, depthChange)
      pointerProjection.current = { slot, depthChange, placement }
      if (previous?.slot !== slot || previous.placement.depth !== placement.depth) setPointerPlacement({ ...placement, slot })
    }
    return slot
  }
  const clearDragPreview = () => {
    pointerOrigin.current = undefined
    pointerPosition.current = undefined
    pointerProjection.current = undefined
    setDragged(undefined)
    setDropTarget(undefined)
    setPointerPlacement(undefined)
  }
  const drag = useDragAndDrop({
    onDragStart: event => {
      const id = Array.from(event.keys, String)[0]
      if (id) setDragged({ id, pointer: Boolean(pointerOrigin.current) })
    },
    onDropEnter: ({ target }) => {
      if (!pointerOrigin.current && target.type === 'item') setDropTarget({ id: String(target.key), position: target.dropPosition })
    },
    onDropExit: () => setDropTarget(undefined),
    onDragEnd: clearDragPreview,
    ...(organizer ? { dropTargetDelegate: {
      getDropTargetFromPoint(x, y, isValidDropTarget) {
        const slot = projectPointer(x, y)
        if (slot === undefined) return null
        // Use the nearest stationary row to carry React Aria's drop event.
        const target = slot < sourceIndex ? { key: visibleRows[slot]!.id, dropPosition: 'before' as const }
          : slot > sourceIndex ? { key: visibleRows[slot]!.id, dropPosition: 'after' as const }
          : sourceIndex + 1 < visibleRows.length ? { key: visibleRows[sourceIndex + 1]!.id, dropPosition: 'before' as const }
          : { key: visibleRows[sourceIndex - 1]!.id, dropPosition: 'after' as const }
        const drop = { type: 'item' as const, ...target }
        return isValidDropTarget(drop) ? drop : null
      },
    } } : {}),
    getItems: keys => Array.from(keys, key => {
      const item = nodes.find(node => node.id === String(key))
      const count = item ? subtreeCount(nodes, item.id) : 1
      return { 'text/plain': item?.title ?? String(key), 'application/x-aonida-icon': item?.icon ?? defaultHierarchyIcon, 'application/x-aonida-count': String(count) }
    }),
    onMove: event => {
      const pointer = pointerOrigin.current
      const placementFromPointer = pointerProjection.current?.placement
      // Reparenting can unmount the source before its native dragend arrives.
      clearDragPreview()
      const draggedId = Array.from(event.keys, String)[0]
      if (draggedId && event.target.type === 'item') {
        const targetId = String(event.target.key)
        const placement = pointer ? placementFromPointer
          : projectHierarchyMove(nodes, draggedId, targetId, event.target.dropPosition, 0, indentWidth, visibleBranches)
        if (placement) {
          if (placement.parentId && !expanded.has(placement.parentId)) {
            const parentId = placement.parentId
            setExpanded(current => new Set([...current, parentId]))
          }
          onMove?.(draggedId, targetId, event.target.dropPosition, placement)
        }
      }
    },
    renderDropIndicator: target => <DropIndicator target={target} className={organizer ? 'h-px opacity-0' : 'h-px data-[drop-target]:bg-interactive'} />,
    pointerDragSource: 'handle',
    renderDragPreview: items => ({
      element: <div className="flex h-[49px] items-center gap-3 rounded-lg border border-border bg-popover px-5 text-[13px] font-normal text-muted-foreground shadow-lg"><icons.control.drag className="size-4" aria-hidden="true" /><HierarchyIcon name={items[0]?.['application/x-aonida-icon'] ?? null} /><span>{items[0]?.['text/plain']}</span>{Number(items[0]?.['application/x-aonida-count']) > 1 && <span>{items[0]?.['application/x-aonida-count']}</span>}</div>,
      x: 28,
      y: rowSize / 2,
    }),
  })
  const handleClass = `flex shrink-0 items-center justify-center ${organizer ? 'size-7' : 'size-5'}`
  const itemDependencies = [t, organizer, allowDrag, onMoveTo, onCreateChild, rowLayout, draggedId, changedIds, conflictIds]
  const renderItem = (item: HierarchyItem): ReactElement => <TreeItem id={item.id} textValue={item.title}
    className="outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
    <TreeItemContent>{({ isExpanded, hasChildItems, level }) => {
      const layout = rowLayout?.get(item.id)
      const depth = layout?.depth ?? level - 1
      const color = conflictIds?.has(item.id) ? 'bg-[color-mix(in_oklab,var(--destructive)_17%,var(--card))]'
        : changedIds?.has(item.id) ? 'bg-[color-mix(in_oklab,var(--interactive)_17%,var(--card))]'
        : organizer ? 'bg-card' : ''
      return <div data-tree-row="true"
        style={{ height: rowSize, marginInlineStart: `${(organizer ? depth : level) * indentWidth}px`, transform: layout?.offset ? `translateY(${layout.offset}px)` : undefined }}
        className={`group/tree-row flex items-center border-border ${organizer
          ? `relative gap-3 px-6 text-[13px] font-normal text-muted-foreground ${depth > 0 ? 'border-s' : ''}`
          : 'gap-2 border-b ps-3 pe-3 text-sm'} ${color} ${projectedPlacement ? 'pointer-events-none' : ''} ${dragged?.pointer && draggedId !== item.id ? 'motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out' : ''} ${draggedId === item.id ? 'opacity-45' : ''}`}>
        {organizer && <span aria-hidden="true" className="pointer-events-none absolute end-0 bottom-0 border-b border-border"
          style={{ insetInlineStart: -((layout?.separator ?? 0) + Number(depth > 0)) }} />}
        {allowDrag && <AriaButton slot="drag" data-hierarchy-drag-handle aria-label={t('hierarchy.drag', { title: item.title })}
          className={`flex ${organizer ? 'size-8' : 'size-5'} shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-accent focus-visible:bg-accent active:cursor-grabbing`}>
          <icons.control.drag className={organizer ? 'size-4' : 'size-3.5'} aria-hidden="true" />
        </AriaButton>}
        {hasChildItems ? <AriaButton slot="chevron" aria-label={t(isExpanded ? 'hierarchy.collapse' : 'hierarchy.expand')}
          className={`${handleClass} rounded hover:bg-accent`}>
          {organizer ? <icons.control.selector className="size-4 text-muted-foreground" aria-hidden="true" />
            : <icons.control.right className={isExpanded ? 'rotate-90 transition-transform' : 'transition-transform'} aria-hidden="true" />}
        </AriaButton>
          : <span className={handleClass} aria-hidden="true" />}
        <span className={handleClass}><HierarchyIcon name={item.icon} /></span>
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {!organizer && item.path && <span className="hidden max-w-[40%] truncate text-xs text-muted-foreground md:block">{item.path}</span>}
        {onMoveTo && <AriaButton className="rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/tree-row:opacity-100 group-focus-within/tree-row:opacity-100"
          aria-label={t('hierarchy.moveTo', { title: item.title })} onPress={() => onMoveTo(item.id)}><icons.control.menu aria-hidden="true" /></AriaButton>}
        {onCreateChild && <AriaButton className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label={t('hierarchy.createChild', { title: item.title })} onPress={() => onCreateChild(item.id)}><icons.action.create aria-hidden="true" /></AriaButton>}
      </div>
    }}</TreeItemContent>
    {item.children.length > 0 && <Collection items={item.children} dependencies={itemDependencies}>{renderItem}</Collection>}
  </TreeItem>

  return <div className="flex min-h-0 flex-1 flex-col" onScrollCapture={event => {
    const point = pointerPosition.current
    if (point && event.target === treeRef.current) projectPointer(point.x, point.y)
  }} onDragStartCapture={event => {
    if (!organizer || !(event.target instanceof Element)) return
    const tree = treeRef.current
    const row = event.target.closest('[data-hierarchy-drag-handle]')?.closest('[data-tree-row]')
    if (!tree || !row) return
    const rect = row.getBoundingClientRect()
    pointerOrigin.current = {
      x: event.clientX - tree.getBoundingClientRect().left,
      centerOffset: rect.top + rect.height / 2 - event.clientY,
      direction: getComputedStyle(tree).direction === 'rtl' ? -1 : 1,
    }
  }}>
    {searchable && <div className="sticky top-0 z-10 border-b border-border bg-background p-3"><Input aria-label={t('hierarchy.search')} placeholder={t('hierarchy.search')} value={query} onChange={event => setQuery(event.target.value)} /></div>}
    <Virtualizer layout={treeLayout}>
      <Tree ref={treeRef} aria-label={label} items={filtered} dependencies={itemDependencies} selectionMode={selectionMode} {...(selectedIds ? { selectedKeys: selectedIds } : {})} expandedKeys={visibleBranches} onExpandedChange={keys => {
        const next = new Set(Array.from(keys, String))
        if (dragged?.pointer && expanded.has(dragged.id)) next.add(dragged.id)
        setExpanded(next)
      }} {...(allowDrag ? { dragAndDropHooks: drag.dragAndDropHooks } : {})}
        onAction={key => (onSelect ?? onOpen)?.(String(key))} onSelectionChange={keys => onSelectionChange?.(keys === 'all' ? new Set(nodes.map(node => node.id)) : new Set(Array.from(keys, String)))} className={`min-h-0 min-w-0 flex-1 overflow-auto outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${organizer ? '' : 'max-h-[60vh]'}`}>
        {renderItem}
      </Tree>
    </Virtualizer>
  </div>
}

function hierarchyRows(items: readonly HierarchyItem[], isExpanded: (item: HierarchyItem) => boolean = () => true, depth = 0): HierarchyRow[] {
  return items.flatMap(item => [{ id: item.id, depth }, ...(isExpanded(item) ? hierarchyRows(item.children, isExpanded, depth + 1) : [])])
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

function related(nodes: readonly HierarchyNode[], left: string, right: string): boolean {
  return isDescendant(nodes, left, right) || isDescendant(nodes, right, left)
}

function subtreeCount(nodes: readonly HierarchyNode[], id: string): number {
  return 1 + nodes.filter(node => node.parentId === id).reduce((count, child) => count + subtreeCount(nodes, child.id), 0)
}
