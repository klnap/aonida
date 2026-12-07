import { IconChevronDown as ChevronDownMini, IconChevronRight as ChevronRightMini } from '@tabler/icons-react'
import { cn as clx } from 'cn'
import { Button as IconButton } from '../components/ui/button.js'
import { Tooltip } from "../components/ui/tooltip.js"
import { useId } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import type { DashboardActionIcon } from '../core/extensions/dashboard-actions.js'

/** A registered destination or a presentational navigation group. */
export interface NavigationRow {
  readonly id: string
  readonly label: string
  readonly icon?: DashboardActionIcon | undefined
  readonly href?: string | undefined
  readonly onNavigate?: (() => void) | undefined
  readonly current?: boolean
  readonly activeDescendant?: boolean
  readonly collapsible?: boolean
  readonly expandLabel?: string | undefined
  readonly collapseLabel?: string | undefined
  readonly children: readonly NavigationRow[]
}

export interface NavigationRailItem {
  readonly id: string
  readonly label: string
  readonly icon: DashboardActionIcon
  readonly href?: string | undefined
  readonly current: boolean
  readonly onNavigate: () => void
}

/** Renders registered destinations with one recursive tree for every shell layout. */
export function NavigationTree({
  rows,
  expanded,
  onToggle,
}: {
  rows: readonly NavigationRow[]
  expanded: Readonly<Record<string, boolean>>
  onToggle(id: string, expanded: boolean): void
}) {
  return <ul className="flex min-w-0 flex-col gap-y-1">
    {rows.map(row => <NavigationTreeItem key={row.id} row={row} depth={0} expanded={expanded} onToggle={onToggle} />)}
  </ul>
}

// Medusa aligns the first child with the root's text column. Deeper custom levels
// advance by 12px and keep the same full-width row surface.
const nestedIndent = ['ps-[34px]', 'ps-[46px]', 'ps-[58px]', 'ps-[70px]', 'ps-[82px]', 'ps-[94px]'] as const

function NavigationTreeItem({ row, depth, expanded, onToggle }: {
  row: NavigationRow
  depth: number
  expanded: Readonly<Record<string, boolean>>
  onToggle(id: string, expanded: boolean): void
}) {
  const Icon = depth === 0 ? row.icon : undefined
  const hasChildren = row.children.length > 0
  const canCollapse = hasChildren && row.collapsible !== false
  // Active descendants reveal their parent on first render; callers can still collapse it explicitly.
  const isExpanded = canCollapse ? (expanded[row.id] ?? row.activeDescendant ?? false) : hasChildren
  const childrenId = `${useId()}-children`
  const rowClass = clx(
    'text-sm flex min-h-7 min-w-0 flex-1 items-center gap-x-2 rounded-md pe-2 text-start outline-hidden focus-visible:focus-outline',
    depth === 0 ? 'py-0.5 ps-0.5' : ['py-1', nestedIndent[depth - 1] ?? nestedIndent[5]],
  )
  const label = <>
    {Icon && <Icon aria-hidden={true} className="mx-1 size-4 shrink-0" />}
    <span className="min-w-0 flex-1 truncate">{row.label}</span>
  </>

  return <li className="flex min-w-0 flex-col gap-y-1">
    <div className={clx(
      'flex min-w-0 items-center gap-x-0.5 rounded-md transition-colors',
      row.current ? 'bg-background text-foreground shadow-xs' : depth === 0 ? 'text-muted-foreground' : 'text-muted-foreground',
      !row.current && (row.href || row.onNavigate || canCollapse) && 'hover:bg-accent',
    )} data-current={row.current || undefined} data-active-descendant={row.activeDescendant || undefined}>
      {row.href ? <a
        href={row.href}
        className={rowClass}
        aria-current={row.current ? 'page' : undefined}
        onClick={event => navigateOnPlainClick(event, row.onNavigate)}
      >{label}</a> : row.onNavigate ? <button
        type="button"
        className={rowClass}
        aria-current={row.current ? 'page' : undefined}
        onClick={row.onNavigate}
      >{label}</button> : canCollapse ? <button
        type="button"
        className={rowClass}
        aria-expanded={isExpanded}
        aria-controls={childrenId}
        onClick={() => onToggle(row.id, !isExpanded)}
      >{label}<span className="ms-auto shrink-0 text-muted-foreground" aria-hidden="true">{isExpanded ? <ChevronDownMini /> : <ChevronRightMini />}</span></button> : <div className={rowClass}>
        {label}
      </div>}
      {canCollapse && (row.href || row.onNavigate) && <Tooltip content={isExpanded ? row.collapseLabel ?? row.label : row.expandLabel ?? row.label}>
        <IconButton
          type="button"
          size="icon-sm"
          variant="ghost"
          className="size-7 shrink-0"
          aria-label={isExpanded ? row.collapseLabel ?? row.label : row.expandLabel ?? row.label}
          aria-expanded={isExpanded}
          aria-controls={childrenId}
          onClick={() => onToggle(row.id, !isExpanded)}
        >{isExpanded ? <ChevronDownMini aria-hidden="true" /> : <ChevronRightMini aria-hidden="true" />}</IconButton>
      </Tooltip>}
    </div>
    {hasChildren && <ul id={childrenId} hidden={!isExpanded} className={clx('min-w-0 flex-col gap-y-1', isExpanded ? 'flex' : 'hidden')}>
      {row.children.map(child => <NavigationTreeItem key={child.id} row={child} depth={depth + 1} expanded={expanded} onToggle={onToggle} />)}
    </ul>}
  </li>
}

/** Compact primary navigation intended for the optional desktop rail. */
export function NavigationRail({ label, items, horizontal }: {
  label: string
  items: readonly NavigationRailItem[]
  horizontal?: boolean
}) {
  return <nav aria-label={label} className={clx(
    'flex min-h-0 min-w-0 shrink-0 items-center gap-1 border-border bg-muted',
    horizontal ? 'w-full overflow-x-auto border-b px-1 pb-2' : 'h-full w-[52px] flex-col overflow-y-auto border-e px-1.5 py-2',
  )}>
    {items.map(item => {
      const Icon = item.icon
      const className = clx(
        'flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:bg-accent focus-visible:focus-outline',
        item.current && 'bg-background text-foreground shadow-xs',
      )
      const contents: ReactNode = <Icon aria-hidden={true} className="size-4" />
      return <Tooltip key={item.id} content={item.label}>
        {item.href ? <a href={item.href} aria-label={item.label} aria-current={item.current ? 'page' : undefined} className={className}
          onClick={event => navigateOnPlainClick(event, item.onNavigate)}>{contents}</a> : <button type="button" aria-label={item.label} aria-current={item.current ? 'page' : undefined} className={className}
          onClick={item.onNavigate}>{contents}</button>}
      </Tooltip>
    })}
  </nav>
}

function navigateOnPlainClick(event: MouseEvent<HTMLAnchorElement>, onNavigate: (() => void) | undefined) {
  if (!onNavigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  onNavigate()
}
