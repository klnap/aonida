import { clx } from '@medusajs/ui'
import { ContextMenu } from 'radix-ui'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

export function ContextActions({ children, actions }: {
  children: ReactElement
  actions: readonly { label: string; run: () => void; danger?: boolean }[]
}) {
  const { i18n } = useTranslation('dashboard')
  return <ContextMenu.Root dir={i18n.dir()}>
    <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
    {actions.length > 0 && <ContextMenu.Portal>
      <ContextMenu.Content collisionPadding={8} className="max-h-[var(--radix-context-menu-content-available-height)] min-w-40 overflow-auto rounded-lg bg-ui-bg-component p-1 text-ui-fg-base outline-hidden shadow-elevation-flyout">
        {actions.map(action => <ContextMenu.Item key={action.label} onSelect={action.run}
          className={clx('txt-compact-small cursor-pointer select-none rounded-md px-2 py-1.5 outline-hidden data-[highlighted]:bg-ui-bg-component-hover', action.danger && 'text-ui-fg-error')}>
          {action.label}
        </ContextMenu.Item>)}
      </ContextMenu.Content>
    </ContextMenu.Portal>}
  </ContextMenu.Root>
}
