import { Icon } from '../components/ui/icon.js'
import { icons } from '../components/icons.js'
import { cn } from 'tailwind-variants/merge'
import { useId } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from '../components/ui/sidebar.js'
import type { DashboardActionIcon } from '../extensions/dashboard-actions.js'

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

/** Renders registered destinations through the generated shadcn sidebar primitives. */
export function NavigationTree({
  rows,
  label,
  className,
  expanded,
  onToggle,
}: {
  rows: readonly NavigationRow[]
  label?: string
  className?: string
  expanded: Readonly<Record<string, boolean>>
  onToggle(id: string, expanded: boolean): void
}) {
  return <SidebarGroup className="p-0">
    {label && <SidebarGroupLabel className="text-ui-fg-subtle">{label}</SidebarGroupLabel>}
    <SidebarGroupContent className={className}>
      <SidebarMenu>
        {rows.map(row => <NavigationTreeItem key={row.id} row={row} depth={0} expanded={expanded} onToggle={onToggle} />)}
      </SidebarMenu>
    </SidebarGroupContent>
  </SidebarGroup>
}

function NavigationTreeItem({ row, depth, expanded, onToggle }: {
  row: NavigationRow
  depth: number
  expanded: Readonly<Record<string, boolean>>
  onToggle(id: string, expanded: boolean): void
}) {
  const Glyph = depth === 0 ? row.icon : undefined
  const hasChildren = row.children.length > 0
  const canCollapse = hasChildren && row.collapsible !== false
  const isExpanded = canCollapse ? (expanded[row.id] ?? row.activeDescendant ?? false) : hasChildren
  const childrenId = `${useId()}-children`
  const label = <>
    {Glyph ? <Icon icon={Glyph} /> : depth === 0 && <Icon icon={icons.navigation.dashboard} className="hidden group-data-[collapsible=icon]:block" />}
    <span>{row.label}</span>
  </>
  const buttonClass = depth === 0 ? undefined : 'ps-2'
  const click = (event: MouseEvent<HTMLAnchorElement>) => navigateOnPlainClick(event, row.onNavigate)
  const toggle = () => onToggle(row.id, !isExpanded)
  const expandableButton = <button type="button" aria-expanded={isExpanded} aria-controls={childrenId} onClick={toggle}>
    {label}<Icon icon={icons.control.caretDown} className={cn('ms-auto transition-transform', !isExpanded && '-rotate-90')} />
  </button>
  const linkedButton = row.href
    ? <a href={row.href} aria-current={row.current ? 'page' : undefined} onClick={click}>{label}</a>
    : row.onNavigate
      ? <button type="button" aria-current={row.current ? 'page' : undefined} onClick={row.onNavigate}>{label}</button>
      : canCollapse ? expandableButton : <div>{label}</div>
  const content = depth === 0
    ? <SidebarMenuButton render={linkedButton} isActive={Boolean(row.current)} className={buttonClass} tooltip={row.label} />
    : <SidebarMenuSubButton render={linkedButton} isActive={Boolean(row.current)} className={buttonClass} />
  const children = hasChildren && <SidebarMenuSub id={childrenId} hidden={!isExpanded} className={isExpanded ? undefined : "hidden"}>
    {row.children.map(child => <SidebarMenuSubItem key={child.id}>
      <NavigationTreeChild row={child} depth={depth + 1} expanded={expanded} onToggle={onToggle} />
    </SidebarMenuSubItem>)}
  </SidebarMenuSub>
  if (depth === 0) return <SidebarMenuItem data-active-descendant={row.activeDescendant || undefined}>
    {content}
    {canCollapse && (row.href || row.onNavigate) && <SidebarMenuAction type="button" aria-label={isExpanded ? row.collapseLabel ?? row.label : row.expandLabel ?? row.label}
      aria-expanded={isExpanded} aria-controls={childrenId} onClick={toggle}>
      {isExpanded ? <Icon icon={icons.control.caretDown} /> : <Icon icon={icons.control.right} />}
    </SidebarMenuAction>}
    {children}
  </SidebarMenuItem>
  return <>
    <div className="group/menu-sub-item relative">{content}</div>
    {children}
  </>
}

function NavigationTreeChild({ row, depth, expanded, onToggle }: {
  row: NavigationRow
  depth: number
  expanded: Readonly<Record<string, boolean>>
  onToggle(id: string, expanded: boolean): void
}) {
  const hasChildren = row.children.length > 0
  const canCollapse = hasChildren && row.collapsible !== false
  const isExpanded = canCollapse ? (expanded[row.id] ?? row.activeDescendant ?? false) : hasChildren
  const childrenId = `${useId()}-children`
  const Glyph = row.icon
  const label = <>{Glyph && <Icon icon={Glyph} />}<span>{row.label}</span></>
  const linked = row.href
    ? <a href={row.href} aria-current={row.current ? 'page' : undefined} onClick={event => navigateOnPlainClick(event, row.onNavigate)}>{label}</a>
    : row.onNavigate
      ? <button type="button" aria-current={row.current ? 'page' : undefined} onClick={row.onNavigate}>{label}</button>
      : canCollapse ? <button type="button" aria-expanded={isExpanded} aria-controls={childrenId} onClick={() => onToggle(row.id, !isExpanded)}>
        {label}<Icon icon={icons.control.caretDown} className={cn('ms-auto transition-transform', !isExpanded && '-rotate-90')} />
      </button> : <div>{label}</div>
  return <>
    <SidebarMenuSubButton render={linked} isActive={Boolean(row.current)} />
    {canCollapse && (row.href || row.onNavigate) && <button type="button" aria-label={isExpanded ? row.collapseLabel ?? row.label : row.expandLabel ?? row.label}
      aria-expanded={isExpanded} aria-controls={childrenId} onClick={() => onToggle(row.id, !isExpanded)} className="absolute end-1 top-1 flex size-5 items-center justify-center rounded-md text-ui-fg-subtle hover:bg-ui-bg-subtle-hover">
      {isExpanded ? <Icon icon={icons.control.caretDown} /> : <Icon icon={icons.control.right} />}
    </button>}
    {hasChildren && <SidebarMenuSub id={childrenId} hidden={!isExpanded} className={isExpanded ? undefined : "hidden"}>
      {row.children.map(child => <SidebarMenuSubItem key={child.id}><NavigationTreeChild row={child} depth={depth + 1} expanded={expanded} onToggle={onToggle} /></SidebarMenuSubItem>)}
    </SidebarMenuSub>}
  </>
}

/** Compact primary navigation intended for an optional module rail. */
export function NavigationRail({ label, items, horizontal }: {
  label: string
  items: readonly NavigationRailItem[]
  horizontal?: boolean
}) {
  return <nav aria-label={label} className={cn(
    'flex min-h-0 min-w-0 shrink-0 items-center gap-1 border-ui-border-base bg-ui-bg-subtle',
    horizontal ? 'w-full overflow-x-auto border-b px-1 pb-2' : 'h-full w-[52px] flex-col overflow-y-auto border-e px-1.5 py-2',
  )}>
    {items.map(item => {
      const Glyph = item.icon
      const className = cn(
        'flex size-9 shrink-0 items-center justify-center rounded-md text-ui-fg-subtle outline-hidden transition-colors hover:bg-ui-bg-subtle-hover hover:text-ui-fg-base focus-visible:shadow-borders-focus',
        item.current && 'bg-ui-bg-base text-ui-fg-base shadow-elevation-card-rest',
      )
      const contents: ReactNode = <Icon icon={Glyph} />
      return item.href ? <a key={item.id} href={item.href} aria-label={item.label} aria-current={item.current ? 'page' : undefined} className={className}
        onClick={event => navigateOnPlainClick(event, item.onNavigate)}>{contents}</a> : <button key={item.id} type="button" aria-label={item.label} aria-current={item.current ? 'page' : undefined} className={className}
        onClick={item.onNavigate}>{contents}</button>
    })}
  </nav>
}

export function navigateOnPlainClick(event: MouseEvent<HTMLAnchorElement>, onNavigate: (() => void) | undefined) {
  if (!onNavigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  onNavigate()
}
