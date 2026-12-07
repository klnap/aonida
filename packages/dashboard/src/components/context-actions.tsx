import { ContextMenu } from '@base-ui/react/context-menu'
import { cn } from 'cn'
import type { ReactElement } from 'react'

export function ContextActions({ children, actions }: {
  children: ReactElement
  actions: readonly { label: string; run: () => void; danger?: boolean }[]
}) {
  return <ContextMenu.Root>
    <ContextMenu.Trigger render={children} />
    {actions.length > 0 && <ContextMenu.Portal>
      <ContextMenu.Positioner collisionPadding={8} className="z-[65]">
        <ContextMenu.Popup className="max-h-(--available-height) min-w-40 overflow-auto rounded-popup corner-smooth border border-border bg-background p-1 text-foreground outline-none shadow-md">
          {actions.map(action => <ContextMenu.Item key={action.label} onClick={action.run}
            className={cn('cursor-default select-none rounded-control px-2 py-1.5 text-sm outline-none data-highlighted:bg-muted', action.danger && 'text-destructive')}>
            {action.label}
          </ContextMenu.Item>)}
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>}
  </ContextMenu.Root>
}
