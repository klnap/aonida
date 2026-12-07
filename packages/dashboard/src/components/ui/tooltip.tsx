import * as React from 'react'
import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip'
import { cn } from 'cn'

const TooltipProvider = TooltipPrimitive.Provider

function Tooltip({ children, content, side = 'top', sideOffset = 5, delay = 400, className }: {
  children: React.ReactElement
  content: React.ReactNode
  side?: 'top' | 'right' | 'bottom' | 'left'
  sideOffset?: number
  delay?: number
  className?: string
}) {
  return <TooltipPrimitive.Provider delay={delay}>
    <TooltipPrimitive.Root>
    <TooltipPrimitive.Trigger render={children} />
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner side={side} sideOffset={sideOffset} className="z-[70]">
        <TooltipPrimitive.Popup className={cn(
          'max-w-xs rounded-control bg-foreground px-2 py-1 text-xs text-background shadow-sm corner-smooth',
          'origin-[var(--transform-origin)] transition-[transform,opacity] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none',
          className,
        )}>{content}</TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  </TooltipPrimitive.Provider>
}

export { Tooltip, TooltipProvider }
