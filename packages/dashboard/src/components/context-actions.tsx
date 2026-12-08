import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu.js'
import type { ReactElement } from 'react'

export function ContextActions({ children, actions }: {
  children: ReactElement
  actions: readonly { label: string; run: () => void; danger?: boolean }[]
}) {
  return <ContextMenu>
    <ContextMenuTrigger render={children} />
    {actions.length > 0 && <ContextMenuContent>
      {actions.map(action => <ContextMenuItem key={action.label}
        variant={action.danger ? 'destructive' : 'default'} onClick={action.run}>{action.label}</ContextMenuItem>)}
    </ContextMenuContent>}
  </ContextMenu>
}
