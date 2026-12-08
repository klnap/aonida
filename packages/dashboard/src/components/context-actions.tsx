import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu.js'
import { useState } from 'react'
import type { ReactElement } from 'react'

export function ContextActions({ children, actions }: {
  children(open: boolean): ReactElement
  actions: readonly { label: string; run: () => void; danger?: boolean }[]
}) {
  const [open, setOpen] = useState(false)
  return <ContextMenu open={open} onOpenChange={setOpen}>
    <ContextMenuTrigger render={children(open)} />
    {actions.length > 0 && <ContextMenuContent>
      {actions.map(action => <ContextMenuItem key={action.label}
        variant={action.danger ? 'destructive' : 'default'} onClick={action.run}>{action.label}</ContextMenuItem>)}
    </ContextMenuContent>}
  </ContextMenu>
}
