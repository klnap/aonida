import { Radio as RadioPrimitive } from "@base-ui/react/radio"
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group"
import { cn } from "tailwind-variants/merge"

function RadioGroupRoot({ className, ...props }: RadioGroupPrimitive.Props) {
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      className={cn("grid w-full gap-3", className)}
      {...props}
    />
  )
}

function RadioGroupItem({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      className={cn(
        "group/radio-group-item peer relative flex aspect-square size-4 shrink-0 rounded-full border border-ui-border-base bg-ui-bg-base enabled:hover:bg-ui-bg-base-hover outline-none group-has-[:focus-visible]/field-label:border-ui-border-base group-has-[:focus-visible]/field-label:ring-0 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ui-border-interactive focus-visible:ring-3 focus-visible:ring-ui-border-interactive/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-ui-border-error aria-invalid:ring-3 aria-invalid:ring-ui-border-error/20 data-checked:border-ui-border-interactive data-checked:bg-ui-bg-interactive data-checked:enabled:hover:bg-ui-bg-interactive",
        className
      )}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="flex size-4 items-center justify-center"
      >
        <span className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ui-bg-base" />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  )
}

const RadioGroup = Object.assign(RadioGroupRoot, { Item: RadioGroupItem })

export { RadioGroup, RadioGroupItem }
