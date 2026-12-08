import { Combobox as Primitive } from '@base-ui/react/combobox'
import { icons } from '../icons.js'
import { cn } from 'cn'
import { InputGroupInput } from './input-group.js'
import { SearchField } from './search-input.js'
import { SelectionDot } from './selection-dot.js'

// Adapted from the shadcn Base UI Rhea registry. MIT, see SHADCN-LICENSE.txt.
function Trigger({ className, children, ...props }: Primitive.Trigger.Props) {
  return <Primitive.Trigger data-slot="combobox-trigger"
    className={cn('flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-field-background px-3 text-start text-sm enabled:hover:bg-field-hover focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none disabled:bg-disabled-background disabled:text-disabled-foreground', className)}
    {...props}>
    {children}
    <icons.control.selector aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
  </Primitive.Trigger>
}

function Input({ disabled, ...props }: Omit<Primitive.Input.Props, 'placeholder'>) {
  return <SearchField className="m-1 mb-0 w-auto">
    {placeholder => <Primitive.Input {...props} placeholder={placeholder} render={<InputGroupInput disabled={disabled} />} />}
  </SearchField>
}

function Content({ className, ...props }: Primitive.Popup.Props) {
  return <Primitive.Portal>
    <Primitive.Positioner sideOffset={6} align="start" className="isolate z-[65]">
      <Primitive.Popup data-slot="combobox-content"
        className={cn('group/combobox-content relative max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) origin-(--transform-origin) overflow-hidden rounded-md bg-popover text-popover-foreground shadow-floating ring-1 ring-border duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95', className)}
        {...props} />
    </Primitive.Positioner>
  </Primitive.Portal>
}

function List({ className, ...props }: Primitive.List.Props) {
  return <Primitive.List data-slot="combobox-list"
    className={cn('max-h-[min(15rem,calc(var(--available-height)-2.5rem))] scroll-py-1 overflow-y-auto overscroll-contain p-1 data-empty:p-0', className)}
    {...props} />
}

function Item({ className, children, ...props }: Primitive.Item.Props) {
  return <Primitive.Item data-slot="combobox-item"
    className={cn('relative flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md py-1.5 pe-8 ps-2 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50', className)}
    {...props}>
    {children}
    <Primitive.ItemIndicator className="pointer-events-none absolute end-2 flex size-4 items-center justify-center">
      <SelectionDot />
    </Primitive.ItemIndicator>
  </Primitive.Item>
}

function Empty({ className, ...props }: Primitive.Empty.Props) {
  return <Primitive.Empty data-slot="combobox-empty"
    className={cn('hidden w-full p-2 text-center text-sm text-muted-foreground group-data-empty/combobox-content:block', className)}
    {...props} />
}

export const Combobox = {
  Root: Primitive.Root,
  Collection: Primitive.Collection,
  Trigger, Input, Content, List, Item, Empty,
}
