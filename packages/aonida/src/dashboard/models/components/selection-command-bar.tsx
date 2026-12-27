import { Icon } from '../../components/ui/icon.js'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '../../components/ui/button.js'
import type { DataTableCommand } from '../../components/data-table.js'
import type { DataTableRowSelectionState } from '../../components/data-table.js'
import { useHotkeys } from '@tanstack/react-hotkeys'
import type { UseHotkeyDefinition } from '@tanstack/react-hotkeys'
import type { CommandBarShortcut, DashboardActionIcon } from '../../extensions/dashboard-actions.js'
import { Separator } from '../../components/ui/separator.js'
import { Shortcut } from '../../components/shortcut.js'

export interface SelectionCommand {
  readonly label: string
  readonly icon?: DashboardActionIcon | undefined
  readonly destructive?: boolean | undefined
  readonly action: () => void | Promise<void>
  readonly shortcut?: CommandBarShortcut | 'P' | 'ArrowDown' | 'ArrowUp' | 'Enter' | undefined
  readonly disabled?: boolean | undefined
}

function commandBarShortcut(value: string): SelectionCommand['shortcut'] {
  const key = value.toUpperCase()
  if (key === 'ESCAPE') return 'Escape'
  if (key === 'B' || key === 'D' || key === 'R' || key === 'P') return key
}

/** Selection and its available actions share the same guarded keyboard bindings. */
export function SelectionCommandBar({ open, selectedLabel, commands, inline = false }: {
  open: boolean
  selectedLabel: ReactNode
  commands: readonly SelectionCommand[]
  inline?: boolean
}) {
  const bindings = commands.flatMap((command): UseHotkeyDefinition[] => {
    if (!command.shortcut || command.disabled) return []
    return [{
      hotkey: command.shortcut,
      callback: (event) => {
        const target = event.target
        const active = event.currentTarget instanceof Document ? event.currentTarget.activeElement : document.activeElement
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="menu"], [role="listbox"]')) return
        if (active?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [aria-hidden="true"], [inert]')) return
        const openOverlay = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')]
          .some(overlay => !overlay.closest('[hidden], [data-state="closed"]'))
        if (openOverlay) return
        event.preventDefault()
        void command.action()
      },
      options: { requireReset: true },
    }]
  })

  useHotkeys(bindings, { enabled: open, ignoreInputs: true, preventDefault: false, stopPropagation: false })

  if (!open || typeof document === 'undefined') return null
  const bar = <div role="group" data-slot="command-bar"
    className={`mx-auto flex w-max max-w-[calc(100%-1rem)] flex-wrap items-center justify-center gap-1 rounded-lg border border-ui-border-base bg-ui-contrast-bg-base p-1 text-ui-contrast-fg-primary shadow-md ${inline ? 'my-2' : 'fixed inset-x-0 bottom-5 z-30'}`}>
    <span role="status" className="whitespace-nowrap px-2 text-sm tabular-nums text-ui-contrast-fg-secondary">{selectedLabel}</span>
    <Separator orientation="vertical" aria-hidden="true" className="mx-1 hidden h-4 self-center bg-ui-contrast-bg-subtle sm:block" />
    {commands.map(command => <Button key={command.label} type="button" variant={command.destructive ? "destructive" : "ghost"} size="sm"
      className={command.destructive ? "gap-2" : "gap-2 hover:bg-ui-contrast-bg-base-hover active:bg-ui-contrast-bg-base-pressed"}
      disabled={command.disabled} onClick={() => void command.action()}>
      {command.icon && <Icon icon={command.icon} />}
      <span>{command.label}</span>
      {command.shortcut && <Shortcut commandBarShortcut={command.shortcut} className="flex shrink-0 items-center gap-1 **:data-[slot=kbd]:bg-ui-contrast-bg-subtle **:data-[slot=kbd]:text-ui-contrast-fg-secondary" />}
    </Button>)}
  </div>
  return inline ? <div className="flow-root border-t border-ui-border-base">{bar}</div> : createPortal(bar, document.body)
}

export function TableSelectionCommandBar({ instance, selectedLabel }: {
  instance: {
    getCommands(): DataTableCommand[]
    getRowSelection(): DataTableRowSelectionState
  }
  selectedLabel(count: number): string
}) {
  const commands = instance.getCommands()
  const selection = instance.getRowSelection()
  const count = Object.values(selection ?? {}).filter(Boolean).length
  const items = commands.map(command => {
    const shortcut = commandBarShortcut(command.shortcut)
    return {
      label: command.label,
      icon: command.icon,
      destructive: command.destructive,
      action: () => command.action(selection),
      shortcut,
    }
  })
  if (!items.length) return null
  return <SelectionCommandBar open={count > 0} selectedLabel={selectedLabel(count)} commands={items} inline />
}
