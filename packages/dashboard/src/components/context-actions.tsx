import { Icon } from './ui/icon.js'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu.js'
import { useState } from 'react'
import type { ReactElement } from 'react'
import type { DashboardActionIcon } from '../core/extensions/dashboard-actions.js'

export function ContextActions({ children, actions }: {
  children: ReactElement | ((open: boolean) => ReactElement)
  actions: readonly { label: string; icon: DashboardActionIcon; run: () => void; danger?: boolean }[]
}) {
  const [open, setOpen] = useState(false)
  return <ContextMenu open={open} onOpenChange={setOpen}>
    <ContextMenuTrigger render={typeof children === 'function' ? children(open) : children} />
    {actions.length > 0 && <ContextMenuContent>
      {actions.map(action => <ContextMenuItem key={action.label}
        variant={action.danger ? 'destructive' : 'default'} onClick={action.run}>
        <Icon icon={action.icon} />{action.label}</ContextMenuItem>)}
    </ContextMenuContent>}
  </ContextMenu>
}
