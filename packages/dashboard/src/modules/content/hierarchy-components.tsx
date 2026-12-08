import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Collection } from 'react-aria-components/Collection'
import { Tree, TreeItem, TreeItemContent } from 'react-aria-components/Tree'
import { DropIndicator, useDragAndDrop } from 'react-aria-components/useDragAndDrop'
import { Virtualizer, ListLayout } from 'react-aria-components/Virtualizer'
import { Button as AriaButton } from 'react-aria-components/Button'
import { Button } from '../../components/ui/button.js'
import { SearchInput } from '../../components/ui/search-input.js'
import { icons } from '../../components/icons.js'
import { Drawer } from '../../components/ui/drawer.js'
import { useTranslation } from 'react-i18next'
import type { HierarchyNode } from '@aonida/backend/dashboard-contract'
import { placeHierarchyNode, projectHierarchyMove } from './hierarchy-projection.js'
import type { HierarchyDropPosition, HierarchyMove, HierarchyRow } from './hierarchy-projection.js'
import { useHierarchyPointerDrag } from './hierarchy-pointer-drag.js'
import { HierarchyListLayout } from './hierarchy-list-layout.js'

export type HierarchyItem = HierarchyNode & { children: HierarchyItem[] }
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

function isDescendant(nodes: readonly HierarchyNode[], candidateId: string, ancestorId: string): boolean {
  let node = nodes.find(item => item.id === candidateId)
  while (node?.parentId) {
    if (node.parentId === ancestorId) return true
    node = nodes.find(item => item.id === node?.parentId)
  }
  return false
}

export function HierarchyTree({ nodes, label, onOpen, onSelect, onCreateChild, onMoveTo, selectedIds, onSelectionChange, selectionMode = 'none', searchable = false, search, onMove, changedIds, conflictIds, allowDrag = false, organizer = false }: {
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
  search?: string
  onMove?: (id: string, placement: HierarchyMove) => void
  changedIds?: ReadonlySet<string>
  conflictIds?: ReadonlySet<string>
  allowDrag?: boolean
  organizer?: boolean
}) {
  const { t } = useTranslation('dashboard')
  const [localQuery, setQuery] = useState('')
  const query = search ?? localQuery
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(nodes.flatMap(node => node.parentId === null ? [] : [node.parentId])))
  const [draggedId, setDraggedId] = useState<string>()
  const [dropTarget, setDropTarget] = useState<{ id: string; position: HierarchyDropPosition }>()
  const treeRef = useRef<HTMLDivElement>(null)
  const rowSize = organizer ? 49 : 40
  const indentWidth = organizer ? 40 : 16
  // Small organizers can scroll natively without synchronously replacing rows on scroll.
  const virtualized = !organizer || nodes.length > 100
  const treeLayout = useMemo(() => organizer ? new HierarchyListLayout(rowSize) : new ListLayout({ rowSize, estimatedRowSize: rowSize }), [organizer, rowSize])
  const items = useMemo(() => hierarchyItems(nodes), [nodes])
  const filtered = query ? filterItems(items, query) : items
  const expandedBranches = useMemo(() => query
    ? new Set(flattenHierarchy(filtered).map(node => node.parentId).filter((id): id is string => id !== null))
    : expanded, [expanded, filtered, query])
  const visibleRows = useMemo(() => organizer ? hierarchyRows(filtered, item => expandedBranches.has(item.id)) : [], [expandedBranches, filtered, organizer])
  const commitMove = (id: string, placement: HierarchyMove) => {
    if (placement.parentId && !expanded.has(placement.parentId)) {
      const parentId = placement.parentId
      setExpanded(current => new Set([...current, parentId]))
    }
    onMove?.(id, placement)
  }
  const pointer = useHierarchyPointerDrag({ enabled: organizer && allowDrag, tree: treeRef, nodes, visibleRows, rowSize, indentWidth, onMove: commitMove })
  const visibleBranches = useMemo(() => {
    if (!pointer.activeId || !expandedBranches.has(pointer.activeId)) return expandedBranches
    const visible = new Set(expandedBranches)
    visible.delete(pointer.activeId)
    return visible
  }, [expandedBranches, pointer.activeId])
  const keyboardPlacement = useMemo(() => organizer && draggedId && dropTarget
    ? projectHierarchyMove(nodes, draggedId, dropTarget.id, dropTarget.position, 0, indentWidth, expandedBranches)
    : null, [draggedId, dropTarget, expandedBranches, indentWidth, nodes, organizer])
  const rowLayout = useMemo(() => {
    if (!organizer) return undefined
    const originalIndexes = keyboardPlacement ? new Map(visibleRows.map((row, index) => [row.id, index])) : undefined
    const projected = keyboardPlacement && draggedId
      ? hierarchyRows(hierarchyItems(placeHierarchyNode(nodes, draggedId, keyboardPlacement.parentId, keyboardPlacement.rank)))
        .filter(row => originalIndexes?.has(row.id))
      : visibleRows
    return new Map(projected.map(({ id, depth }, index) => [id, {
      depth,
      offset: (index - (originalIndexes?.get(id) ?? index)) * rowSize,
      separator: Math.max(0, depth - (projected[index + 1]?.depth ?? depth)) * indentWidth,
    }]))
  }, [draggedId, indentWidth, keyboardPlacement, nodes, organizer, rowSize, visibleRows])
  const clearKeyboardDrag = () => {
    setDraggedId(undefined)
    setDropTarget(undefined)
  }
  const drag = useDragAndDrop({
    onDragStart: event => setDraggedId(Array.from(event.keys, String)[0]),
    onDropEnter: ({ target }) => setDropTarget(target.type === 'item' ? { id: String(target.key), position: target.dropPosition } : undefined),
    onDropExit: () => setDropTarget(undefined),
    onDragEnd: clearKeyboardDrag,
    getItems: keys => Array.from(keys, key => {
      const item = nodes.find(node => node.id === String(key))
      const count = item ? subtreeCount(nodes, item.id) : 1
      return { 'text/plain': item?.title ?? String(key), 'application/x-aonida-count': String(count) }
    }),
    onMove: event => {
      clearKeyboardDrag()
      const id = Array.from(event.keys, String)[0]
      if (!id || event.target.type !== 'item') return
      const placement = projectHierarchyMove(nodes, id, String(event.target.key), event.target.dropPosition, 0, indentWidth, visibleBranches)
      if (placement) commitMove(id, placement)
    },
    renderDropIndicator: target => <DropIndicator target={target}
      className={organizer ? (virtualized ? 'h-px opacity-0' : 'h-0 opacity-0') : 'h-px data-[drop-target]:bg-interactive'} />,
    pointerDragSource: 'handle',
    renderDragPreview: items => <HierarchyDragPreview title={items[0]?.['text/plain'] ?? ''} count={Number(items[0]?.['application/x-aonida-count'])} />,
  })
  const pointerNode = pointer.activeId ? nodes.find(node => node.id === pointer.activeId) : undefined
  const handleClass = `flex shrink-0 items-center justify-center ${organizer ? 'size-7' : 'size-5'}`
  const itemDependencies = [t, organizer, allowDrag, onMoveTo, onCreateChild, rowLayout, draggedId, keyboardPlacement, pointer.activeId, changedIds, conflictIds]
  const renderItem = (item: HierarchyItem): ReactElement => <TreeItem id={item.id} textValue={item.title}
    className={`${onOpen || onSelect || selectionMode !== 'none' ? 'cursor-pointer ' : ''}outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}>
    <TreeItemContent>{({ isExpanded, hasChildItems, level }) => {
      const Folder = hasChildItems && isExpanded ? icons.content.folderOpen : icons.content.folder
      const layout = rowLayout?.get(item.id)
      const depth = layout?.depth ?? level - 1
      const color = conflictIds?.has(item.id) ? 'bg-[color-mix(in_oklab,var(--destructive)_17%,var(--card))]'
        : changedIds?.has(item.id) ? 'bg-[color-mix(in_oklab,var(--interactive)_17%,var(--card))]'
        : organizer ? 'bg-card' : ''
      const stroke = Number(depth > 0)
      return <div data-tree-row={item.id} ref={organizer ? row => { pointer.setRow(item.id, row) } : undefined}
        style={{
          height: rowSize,
          marginInlineStart: `var(--hierarchy-drag-indent, ${(organizer ? depth : level) * indentWidth}px)`,
          ...(organizer ? {
            transform: `var(--hierarchy-drag-transform, ${layout?.offset ? `translateY(${layout.offset}px)` : 'none'})`,
            borderInlineStartWidth: `var(--hierarchy-drag-stroke, ${stroke}px)`,
          } : {}),
        }}
        className={`group/tree-row flex items-center border-border ${organizer
          ? 'relative gap-3 px-6 text-[13px] font-normal text-muted-foreground'
          : 'gap-2 border-b ps-3 pe-3 text-sm'} ${color} ${keyboardPlacement ? 'pointer-events-none' : ''} ${pointer.activeId && pointer.activeId !== item.id ? 'motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out' : ''} ${draggedId === item.id || pointer.activeId === item.id ? 'opacity-45' : ''}`}>
        {organizer && <span aria-hidden="true" className="pointer-events-none absolute end-0 bottom-0 border-b border-border"
          style={{ insetInlineStart: `var(--hierarchy-drag-separator, ${-((layout?.separator ?? 0) + stroke)}px)` }} />}
        {allowDrag && <AriaButton slot="drag" data-hierarchy-drag-handle aria-label={t('hierarchy.drag', { title: item.title })}
          className={`flex ${organizer ? 'size-8 touch-none select-none' : 'size-5'} shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-accent focus-visible:bg-accent active:cursor-grabbing`}>
          <icons.control.drag className={organizer ? 'size-4' : 'size-3.5'} aria-hidden="true" />
        </AriaButton>}
        {hasChildItems ? <AriaButton slot="chevron" aria-label={t(isExpanded ? 'hierarchy.collapse' : 'hierarchy.expand')}
          className={`${handleClass} rounded-md hover:bg-accent`}>
          <icons.control.caretDown className={`size-4 text-muted-foreground motion-safe:transition-transform ${isExpanded ? '' : '-rotate-90 rtl:rotate-90'}`} aria-hidden="true" />
        </AriaButton>
          : <span className={handleClass} aria-hidden="true" />}
        <span className={handleClass}><Folder className="size-7 p-1.5" aria-hidden="true" /></span>
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {!organizer && item.path && <span className="hidden max-w-[40%] truncate text-xs text-muted-foreground md:block">{item.path}</span>}
        {onMoveTo && <AriaButton className="rounded-md p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/tree-row:opacity-100 group-focus-within/tree-row:opacity-100"
          aria-label={t('hierarchy.moveTo', { title: item.title })} onPress={() => onMoveTo(item.id)}><icons.control.menu aria-hidden="true" /></AriaButton>}
        {onCreateChild && <AriaButton className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label={t('hierarchy.createChild', { title: item.title })} onPress={() => onCreateChild(item.id)}><icons.action.create aria-hidden="true" /></AriaButton>}
      </div>
    }}</TreeItemContent>
    {item.children.length > 0 && <Collection items={item.children} dependencies={itemDependencies}>{renderItem}</Collection>}
  </TreeItem>

  const tree = <Tree ref={treeRef} aria-label={label} items={filtered} dependencies={itemDependencies} selectionMode={selectionMode} {...(selectedIds ? { selectedKeys: selectedIds } : {})} expandedKeys={visibleBranches} onExpandedChange={keys => {
    const next = new Set(Array.from(keys, String))
    if (pointer.activeId && expanded.has(pointer.activeId)) next.add(pointer.activeId)
    setExpanded(next)
  }} {...(allowDrag ? { dragAndDropHooks: drag.dragAndDropHooks } : {})}
    onAction={key => (onSelect ?? onOpen)?.(String(key))} onSelectionChange={keys => onSelectionChange?.(keys === 'all' ? new Set(nodes.map(node => node.id)) : new Set(Array.from(keys, String)))}
    className={`min-h-0 min-w-0 flex-1 overflow-auto outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${organizer ? 'contain-strict overscroll-contain' : 'max-h-[60vh]'}`}>
    {renderItem}
  </Tree>

  return <div className="flex min-h-0 flex-1 flex-col"
    onPointerDownCapture={pointer.start} onPointerMove={pointer.move} onPointerUp={pointer.drop}
    onLostPointerCapture={pointer.cancelPointer} onPointerCancel={pointer.cancelPointer}
    onDragStartCapture={event => {
      if (organizer && event.target instanceof Element && event.target.closest('[data-hierarchy-drag-handle]')) {
        event.preventDefault()
        event.stopPropagation()
      }
    }}
    onClickCapture={event => {
      if (organizer && event.detail > 0 && event.target instanceof Element && event.target.closest('[data-hierarchy-drag-handle]')) event.stopPropagation()
    }}>
    {searchable && <div className="sticky top-0 z-10 border-b border-border bg-background p-3"><SearchInput aria-label={t('hierarchy.search')} value={query} onChange={event => setQuery(event.target.value)} /></div>}
    {virtualized ? <Virtualizer layout={treeLayout} shouldObserveItemSize={!organizer}>{tree}</Virtualizer> : tree}
    {pointerNode && <div ref={pointer.previewRef} aria-hidden="true" className="pointer-events-none invisible fixed top-0 left-0 z-10">
      <HierarchyDragPreview title={pointerNode.title} count={subtreeCount(nodes, pointerNode.id)} />
    </div>}
  </div>
}

function HierarchyDragPreview({ title, count }: { title: string; count: number }) {
  return <div className="relative flex h-[49px] items-center gap-3 rounded-lg border border-border bg-popover px-5 text-[13px] font-normal text-muted-foreground shadow-lg">
    <icons.control.drag className="size-4" aria-hidden="true" />
    <icons.content.folder aria-hidden="true" />
    <span className="max-w-64 truncate">{title}</span>
    {count > 1 && <span className="absolute -end-1.5 -top-1.5 min-w-4 rounded-full bg-selection px-1 text-center text-xs text-interactive">{count}</span>}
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
      <Drawer.Footer><Button type="button" variant="secondary" onClick={cancel}>{t('common.actions.cancel')}</Button><Button type="button" onClick={confirm}><icons.control.selected aria-hidden />{t('common.actions.confirm')}</Button></Drawer.Footer>
    </Drawer.Content>
  </Drawer>
}

function related(nodes: readonly HierarchyNode[], left: string, right: string): boolean {
  return isDescendant(nodes, left, right) || isDescendant(nodes, right, left)
}

function subtreeCount(nodes: readonly HierarchyNode[], id: string): number {
  return 1 + nodes.filter(node => node.parentId === id).reduce((count, child) => count + subtreeCount(nodes, child.id), 0)
}
