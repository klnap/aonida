import * as React from 'react'
import { Select as SelectPrimitive } from '@base-ui/react/select'
import { IconCheck, IconChevronDown } from '@tabler/icons-react'
import { cn } from 'cn'

const SelectSizeContext = React.createContext<'small' | 'medium'>('medium')

type SelectRootProps = Omit<React.ComponentProps<typeof SelectPrimitive.Root>, 'value' | 'defaultValue' | 'onValueChange'> & {
  value?: string | null | undefined
  defaultValue?: string | undefined
  size?: 'small' | 'medium' | undefined
  onValueChange?: ((value: string) => void) | undefined
}

function SelectRoot({ size = 'medium', onValueChange, ...props }: SelectRootProps) {
  return <SelectSizeContext.Provider value={size}>
    <SelectPrimitive.Root {...props} onValueChange={value => { if (typeof value === 'string') onValueChange?.(value) }} />
  </SelectSizeContext.Provider>
}

function SelectTrigger({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
  const size = React.useContext(SelectSizeContext)
  return <SelectPrimitive.Trigger
    data-slot="select-trigger"
    className={cn(
      'flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-control border border-input bg-background px-2.5 py-1 text-left text-sm outline-none transition-colors corner-smooth',
      size === 'small' && 'h-7 px-2 text-xs',
      'focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50',
      'aria-invalid:border-destructive data-popup-open:bg-muted',
      className,
    )}
    {...props}
  >
    {children}
    <SelectPrimitive.Icon render={<IconChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />} />
  </SelectPrimitive.Trigger>
}

function SelectContent({ className, children, sideOffset = 4, align = 'start', ...props }: React.ComponentProps<typeof SelectPrimitive.Popup> & {
  sideOffset?: number | undefined
  align?: 'start' | 'center' | 'end' | undefined
}) {
  return <SelectPrimitive.Portal>
    <SelectPrimitive.Positioner sideOffset={sideOffset} align={align} className="z-[65] outline-none">
      <SelectPrimitive.Popup
        data-slot="select-content"
        className={cn(
          'max-h-[var(--available-height)] min-w-[var(--anchor-width)] overflow-y-auto rounded-popup border border-border bg-popover p-1 text-popover-foreground shadow-md corner-smooth',
          'origin-[var(--transform-origin)] transition-[transform,opacity] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none',
          className,
        )}
        {...props}
      >
        <SelectPrimitive.List>{children}</SelectPrimitive.List>
      </SelectPrimitive.Popup>
    </SelectPrimitive.Positioner>
  </SelectPrimitive.Portal>
}

function SelectItem({ className, children, label, textValue, ...props }: React.ComponentProps<typeof SelectPrimitive.Item> & { textValue?: string | undefined }) {
  return <SelectPrimitive.Item
    data-slot="select-item"
    className={cn(
      'relative flex min-h-7 w-full cursor-default items-center rounded-check py-1 ps-2 pe-8 text-sm outline-none select-none corner-smooth',
      'focus:bg-accent focus:text-accent-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground',
      'data-disabled:pointer-events-none data-disabled:opacity-50',
      className,
    )}
    label={label ?? textValue}
    {...props}
  >
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    <SelectPrimitive.ItemIndicator className="absolute end-2 grid size-4 place-items-center text-primary">
      <IconCheck className="size-3.5" aria-hidden="true" />
    </SelectPrimitive.ItemIndicator>
  </SelectPrimitive.Item>
}

const SelectValue = SelectPrimitive.Value
const SelectLabel = SelectPrimitive.Label
const SelectGroup = SelectPrimitive.Group
const SelectSeparator = React.forwardRef<HTMLDivElement, React.ComponentProps<typeof SelectPrimitive.Separator>>(
  ({ className, ...props }, ref) => <SelectPrimitive.Separator
    ref={ref}
    data-slot="select-separator"
    className={cn('-mx-1 my-1 h-px bg-border', className)}
    {...props}
  />,
)
SelectSeparator.displayName = 'SelectSeparator'

const Select = Object.assign(SelectRoot, {
  Trigger: SelectTrigger,
  Content: SelectContent,
  Item: SelectItem,
  Value: SelectValue,
  Label: SelectLabel,
  Group: SelectGroup,
  Separator: SelectSeparator,
})

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
