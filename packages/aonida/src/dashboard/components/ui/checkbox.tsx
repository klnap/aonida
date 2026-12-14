"use client"

import { Icon } from './icon.js'
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox"
import { cn } from "tailwind-variants/merge"
import { icons } from '../icons.js'

function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer relative flex size-4 shrink-0 items-center justify-center rounded-sm border border-ui-border-base bg-ui-bg-base enabled:hover:bg-ui-bg-base-hover transition-shadow outline-none group-has-disabled/field:opacity-50 group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-ui-border-base after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ui-border-interactive focus-visible:ring-3 focus-visible:ring-ui-border-interactive/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-ui-border-error aria-invalid:ring-3 aria-invalid:aria-checked:border-ui-border-error data-checked:border-ui-border-interactive data-checked:bg-ui-bg-interactive data-checked:text-ui-fg-on-color data-indeterminate:border-ui-border-interactive data-indeterminate:bg-ui-bg-interactive data-indeterminate:text-ui-fg-on-color group-has-[:focus-visible]/field-label:data-checked:border-ui-border-interactive data-checked:enabled:hover:bg-ui-bg-interactive data-indeterminate:enabled:hover:bg-ui-bg-interactive",
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none"
      >
        <Icon icon={props.indeterminate ? icons.control.indeterminate : icons.control.selected} size={14} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
