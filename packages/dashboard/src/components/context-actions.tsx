import { ContextMenu } from '@base-ui/react/context-menu'
import type { ReactElement } from 'react'

export function ContextActions({ children, actions }: {
  children: ReactElement
  actions: readonly { label: string; run: () => void; danger?: boolean }[]
}) {
  return <ContextMenu.Root>
    <ContextMenu.Trigger render={children} />
    {actions.length > 0 && <ContextMenu.Portal>
      <ContextMenu.Positioner collisionPadding={8} className="isolate z-[65] outline-none">
        <ContextMenu.Popup data-slot="context-menu-content" className="z-50 max-h-(--available-height) min-w-36 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-2xl bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/5 duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
          {actions.map(action => <ContextMenu.Item key={action.label} onClick={action.run}
            data-slot="context-menu-item" data-variant={action.danger ? 'destructive' : 'default'}
            className="group/context-menu-item relative flex min-h-7 cursor-default items-center gap-2 rounded-xl px-2 py-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-inset:pl-7 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 focus:*:[svg]:text-accent-foreground data-[variant=destructive]:*:[svg]:text-destructive">
            {action.label}
          </ContextMenu.Item>)}
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>}
  </ContextMenu.Root>
}
