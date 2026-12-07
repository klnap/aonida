import * as React from 'react'
import { Popover as PopoverPrimitive } from '@base-ui/react/popover'
import { cn } from 'cn'

function PopoverAnchor({ asChild, children, ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger> & { asChild?: boolean }) {
  return <PopoverPrimitive.Trigger
    render={asChild && React.isValidElement(children) ? children : undefined}
    {...props}
    disabled
    nativeButton={false}
  >{asChild ? undefined : children}</PopoverPrimitive.Trigger>
}

function PopoverClose({ asChild, children, ...props }: React.ComponentProps<typeof PopoverPrimitive.Close> & { asChild?: boolean }) {
  return <PopoverPrimitive.Close
    render={asChild && React.isValidElement(children) ? children : undefined}
    {...props}
  >{asChild ? undefined : children}</PopoverPrimitive.Close>
}

function PopoverTrigger({ asChild, children, ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger> & { asChild?: boolean }) {
  return <PopoverPrimitive.Trigger
    render={asChild && React.isValidElement(children) ? children : undefined}
    {...props}
  >{asChild ? undefined : children}</PopoverPrimitive.Trigger>
}

type PopoverCloseType = Parameters<Extract<React.ComponentProps<typeof PopoverPrimitive.Popup>['finalFocus'], (...args: any[]) => unknown>>[0]
type FocusLifecycleHandler = (event: { preventDefault(): void; defaultPrevented: boolean }) => void

const PopoverContent = React.forwardRef<HTMLDivElement, React.ComponentProps<typeof PopoverPrimitive.Popup> & {
  side?: 'top' | 'right' | 'bottom' | 'left' | undefined
  sideOffset?: number | undefined
  align?: 'start' | 'center' | 'end' | undefined
  onCloseAutoFocus?: FocusLifecycleHandler | undefined
}>(({ className, side = 'bottom', sideOffset = 6, align = 'center', onCloseAutoFocus, finalFocus, ...props }, ref) => {
  const resolveFinalFocus = React.useCallback((closeType: PopoverCloseType) => {
    let defaultPrevented = false
    onCloseAutoFocus?.({ preventDefault: () => { defaultPrevented = true }, get defaultPrevented() { return defaultPrevented } })
    if (defaultPrevented) return false
    if (typeof finalFocus === 'function') return finalFocus(closeType)
    if (finalFocus && typeof finalFocus === 'object') return finalFocus.current
    return finalFocus
  }, [finalFocus, onCloseAutoFocus])
  return (
  <PopoverPrimitive.Portal>
    <PopoverPrimitive.Positioner side={side} sideOffset={sideOffset} align={align} className="z-[65] outline-none">
      <PopoverPrimitive.Popup
        ref={ref}
        data-slot="popover-content"
        className={cn(
          'w-72 rounded-popup border border-border bg-background p-3 text-foreground shadow-md outline-none corner-smooth',
          'origin-[var(--transform-origin)] transition-[transform,opacity] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none',
          className,
        )}
        finalFocus={onCloseAutoFocus ? resolveFinalFocus : finalFocus}
        {...props}
      />
    </PopoverPrimitive.Positioner>
  </PopoverPrimitive.Portal>
  )
})
PopoverContent.displayName = 'PopoverContent'

const Popover = Object.assign(PopoverPrimitive.Root, {
  Trigger: PopoverTrigger,
  Anchor: PopoverAnchor,
  Close: PopoverClose,
  Content: PopoverContent,
})

export { Popover, PopoverAnchor, PopoverClose, PopoverContent, PopoverTrigger }
