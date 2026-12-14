"use client"

import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "tailwind-variants/merge"

function Switch({
  className,
  size = "default",
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 items-center rounded-full border-2 transition-all outline-none group-has-[:focus-visible]/field-label:ring-0 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ui-border-interactive focus-visible:ring-3 focus-visible:ring-ui-border-interactive/30 aria-invalid:border-ui-border-error aria-invalid:ring-3 aria-invalid:ring-ui-border-error/20 data-[size=default]:h-5 data-[size=default]:w-8 data-[size=sm]:h-4 data-[size=sm]:w-6 aria-invalid:ring-ui-border-error/20 data-checked:border-ui-border-interactive data-checked:bg-ui-bg-interactive group-has-[:focus-visible]/field-label:data-checked:border-ui-border-interactive data-unchecked:border-transparent data-unchecked:bg-ui-bg-switch-off data-unchecked:enabled:hover:bg-ui-bg-switch-off-hover group-has-[:focus-visible]/field-label:data-unchecked:border-transparent data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full bg-ui-fg-on-color shadow-sm ring-0 transition-transform not-dark:bg-clip-padding group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 data-checked:translate-x-[calc(100%-4px)] data-unchecked:translate-x-0"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
