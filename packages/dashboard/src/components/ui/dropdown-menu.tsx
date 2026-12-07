import * as React from 'react'
import { Menu } from '@base-ui/react/menu'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { IconCheck, IconChevronRight } from '@tabler/icons-react'
import { cn } from 'cn'

const DropdownMenuRadioGroup = Menu.RadioGroup
const DropdownMenuPortal = Menu.Portal

function DropdownMenuRoot({ dir, ...props }: React.ComponentProps<typeof Menu.Root> & { dir?: 'ltr' | 'rtl' }) {
  const root = <Menu.Root {...props} />
  return dir ? <DirectionProvider direction={dir}>{root}</DirectionProvider> : root
}

function DropdownMenuTrigger({ asChild, children, ...props }: React.ComponentProps<typeof Menu.Trigger> & { asChild?: boolean }) {
  return <Menu.Trigger
    render={asChild && React.isValidElement(children) ? children : undefined}
    {...props}
  >{asChild ? undefined : children}</Menu.Trigger>
}

type MenuCloseType = Parameters<Extract<React.ComponentProps<typeof Menu.Popup>['finalFocus'], (...args: any[]) => unknown>>[0]
type FocusLifecycleHandler = (event: { preventDefault(): void; defaultPrevented: boolean }) => void

function DropdownMenuContent({ className, children, side = 'bottom', sideOffset = 4, align = 'end', alignOffset, onCloseAutoFocus, finalFocus, ...props }: React.ComponentProps<typeof Menu.Popup> & {
  side?: 'top' | 'right' | 'bottom' | 'left' | undefined
  sideOffset?: number | undefined
  align?: 'start' | 'center' | 'end' | undefined
  alignOffset?: number | undefined
  onCloseAutoFocus?: FocusLifecycleHandler | undefined
}) {
  const resolveFinalFocus = React.useCallback((closeType: MenuCloseType) => {
    let defaultPrevented = false
    onCloseAutoFocus?.({ preventDefault: () => { defaultPrevented = true }, get defaultPrevented() { return defaultPrevented } })
    if (defaultPrevented) return false
    if (typeof finalFocus === 'function') return finalFocus(closeType)
    if (finalFocus && typeof finalFocus === 'object') return finalFocus.current
    return finalFocus
  }, [finalFocus, onCloseAutoFocus])
  return <Menu.Portal>
    <Menu.Positioner side={side} sideOffset={sideOffset} align={align} alignOffset={alignOffset} className="z-[65] outline-none">
      <Menu.Popup
        data-slot="dropdown-menu-content"
        className={cn(
          'min-w-36 overflow-y-auto rounded-popup border border-border bg-background p-1 text-foreground shadow-md corner-smooth',
          'origin-[var(--transform-origin)] transition-[transform,opacity] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none',
          className,
        )}
        finalFocus={onCloseAutoFocus ? resolveFinalFocus : finalFocus}
        {...props}
      >{children}</Menu.Popup>
    </Menu.Positioner>
  </Menu.Portal>
}

function DropdownMenuItem({ className, children, onSelect, onClick, asChild, textValue, ...props }: React.ComponentProps<typeof Menu.Item> & {
  onSelect?: (event: React.MouseEvent<HTMLElement>) => void
  asChild?: boolean
  textValue?: string
}) {
  return <Menu.Item
    render={asChild && React.isValidElement(children) ? children : undefined}
    label={props.label ?? textValue}
    data-slot="dropdown-menu-item"
    className={cn(
      'relative flex min-h-7 w-full cursor-default items-center gap-2 rounded-check px-2 py-1 text-sm outline-none select-none corner-smooth',
      'focus:bg-accent focus:text-accent-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground',
      'data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg:not([class*=size-])]:size-4',
      className,
    )}
    {...props}
    onClick={event => {
      onClick?.(event)
      onSelect?.(event)
    }}
  >{asChild ? undefined : children}</Menu.Item>
}

function DropdownMenuCheckboxItem({ className, children, ...props }: React.ComponentProps<typeof Menu.CheckboxItem>) {
  return <Menu.CheckboxItem
    data-slot="dropdown-menu-checkbox-item"
    className={cn(
      'relative flex min-h-7 w-full cursor-default items-center rounded-check py-1 ps-8 pe-2 text-sm outline-none select-none corner-smooth',
      'focus:bg-accent data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50',
      className,
    )}
    {...props}
  >
    <Menu.CheckboxItemIndicator className="absolute start-2 grid size-4 place-items-center text-primary"><IconCheck className="size-3.5" /></Menu.CheckboxItemIndicator>
    {children}
  </Menu.CheckboxItem>
}

function DropdownMenuRadioItem({ className, children, onSelect, onClick, textValue, ...props }: React.ComponentProps<typeof Menu.RadioItem> & {
  onSelect?: (event: React.MouseEvent<HTMLElement>) => void
  textValue?: string
}) {
  return <Menu.RadioItem
    data-slot="dropdown-menu-radio-item"
    className={cn(
      'relative flex min-h-7 w-full cursor-default items-center rounded-check py-1 ps-8 pe-2 text-sm outline-none select-none corner-smooth',
      'focus:bg-accent data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50',
      className,
    )}
    label={props.label ?? textValue}
    {...props}
    onClick={event => {
      onClick?.(event)
      onSelect?.(event)
    }}
  >
    <Menu.RadioItemIndicator className="absolute start-2 grid size-4 place-items-center text-primary"><IconCheck className="size-3.5" /></Menu.RadioItemIndicator>
    {children}
  </Menu.RadioItem>
}

function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof Menu.Separator>) {
  return <Menu.Separator className={cn('-mx-1 my-1 h-px bg-border', className)} {...props} />
}

function DropdownMenuLabel({ className, ...props }: React.ComponentProps<typeof Menu.GroupLabel>) {
  return <Menu.GroupLabel className={cn('px-2 py-1 text-xs font-medium text-muted-foreground', className)} {...props} />
}

function DropdownMenuSubMenu({ children, ...props }: React.ComponentProps<typeof Menu.SubmenuRoot>) {
  return <Menu.SubmenuRoot {...props}>{children}</Menu.SubmenuRoot>
}

function DropdownMenuSubMenuTrigger({ className, children, ...props }: React.ComponentProps<typeof Menu.SubmenuTrigger>) {
  return <Menu.SubmenuTrigger className={cn(
    'flex min-h-7 w-full cursor-default items-center gap-2 rounded-check px-2 py-1 text-sm outline-none corner-smooth',
    'focus:bg-accent data-popup-open:bg-accent data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50',
    className,
  )} {...props}>
    {children}<IconChevronRight className="ms-auto size-4" aria-hidden="true" />
  </Menu.SubmenuTrigger>
}

const DropdownMenu = Object.assign(DropdownMenuRoot, {
  Trigger: DropdownMenuTrigger,
  Content: DropdownMenuContent,
  Item: DropdownMenuItem,
  CheckboxItem: DropdownMenuCheckboxItem,
  RadioGroup: DropdownMenuRadioGroup,
  RadioItem: DropdownMenuRadioItem,
  Separator: DropdownMenuSeparator,
  Group: Menu.Group,
  Label: DropdownMenuLabel,
  SubMenu: DropdownMenuSubMenu,
  SubMenuTrigger: DropdownMenuSubMenuTrigger,
  SubMenuContent: DropdownMenuSubMenuContent,
  Portal: DropdownMenuPortal,
})

function DropdownMenuSubMenuContent({ className, children, sideOffset = 2, alignOffset = -4, ...props }: React.ComponentProps<typeof Menu.Popup> & {
  sideOffset?: number | undefined
  alignOffset?: number | undefined
}) {
  return <Menu.Portal>
    <Menu.Positioner sideOffset={sideOffset} alignOffset={alignOffset} className="z-[66] outline-none">
      <Menu.Popup className={cn(
        'min-w-36 overflow-y-auto rounded-popup border border-border bg-background p-1 text-foreground shadow-md corner-smooth',
        'origin-[var(--transform-origin)] transition-[transform,opacity] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none',
        className,
      )} {...props}>{children}</Menu.Popup>
    </Menu.Positioner>
  </Menu.Portal>
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSubMenu,
  DropdownMenuSubMenuContent,
  DropdownMenuSubMenuTrigger,
  DropdownMenuTrigger,
}
