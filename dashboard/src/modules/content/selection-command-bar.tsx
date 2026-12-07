import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button, CommandBar } from '@medusajs/ui'
import type { DataTableCommand, DataTableRowSelectionState } from '@medusajs/ui'
import { useHotkeys } from '@tanstack/react-hotkeys'
import type { UseHotkeyDefinition } from '@tanstack/react-hotkeys'
import type { CommandBarShortcut } from '../../core/extensions/dashboard-actions.js'
import { Shortcut } from '../../components/shortcut.js'

const selectionCommandBarClassName = 'dark:bg-[color:color-mix(in_srgb,var(--color-ui-contrast-bg-base),var(--color-ui-contrast-bg-base-hover))] dark:outline dark:outline-1 dark:outline-ui-border-strong dark:shadow-elevation-commandbar dark:after:shadow-none'
const selectionCommandBarValueClassName = 'dark:text-ui-contrast-fg-primary'
const selectionCommandBarCommandClassName = 'dark:bg-transparent'

export interface SelectionCommand {
  readonly label: string
  readonly action: () => void | Promise<void>
  readonly shortcut?: CommandBarShortcut | 'P' | 'ArrowDown' | 'ArrowUp' | 'Enter' | undefined
  readonly disabled?: boolean | undefined
}

function commandBarShortcut(value: string): SelectionCommand['shortcut'] {
  const key = value.toUpperCase()
  if (key === 'ESCAPE') return 'Escape'
  if (key === 'B' || key === 'D' || key === 'R' || key === 'P') return key
}

/** Medusa CommandBar surface with Dashboard-owned, guarded shortcut handling. */
export function SelectionCommandBar({ open, selectedLabel, commands }: {
  open: boolean
  selectedLabel: ReactNode
  commands: readonly SelectionCommand[]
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
  // The upstream root is a dismissable popover. Its Escape handler would take ownership
  // from the selection binding even when no Dashboard overlay is active.
  return createPortal(<CommandBar.Bar role="group"
    className={`fixed bottom-8 left-1/2 z-30 max-w-[calc(100%_-_2rem)] -translate-x-1/2 ${selectionCommandBarClassName}`}>
    <CommandBar.Value className={selectionCommandBarValueClassName}>{selectedLabel}</CommandBar.Value>
    <CommandBar.Seperator />
    {commands.map((command, index) => <span className="contents" key={`${command.label}:${index}`}>
      <Button type="button" variant="transparent" size="small" className={`gap-x-2 text-ui-contrast-fg-primary ${selectionCommandBarCommandClassName}`}
        disabled={command.disabled} onClick={() => void command.action()}>
        <span>{command.label}</span>
        {command.shortcut && <Shortcut commandBarShortcut={command.shortcut} className="flex shrink-0 items-center gap-1" />}
      </Button>
      {index < commands.length - 1 && <CommandBar.Seperator />}
    </span>)}
  </CommandBar.Bar>, document.body)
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
      action: () => command.action(selection),
      shortcut,
    }
  })
  if (!items.length) return null
  return <SelectionCommandBar open={count > 0} selectedLabel={selectedLabel(count)} commands={items} />
}
