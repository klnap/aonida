"use client"

import type { ComponentProps } from "react"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import { cn } from "cn"

// Adapted from the shadcn Base UI Rhea registry. MIT, see SHADCN-LICENSE.txt.
function ScrollArea({
  className,
  children,
  viewportProps,
  contentClassName,
  horizontal = false,
  ...props
}: ScrollAreaPrimitive.Root.Props & {
  viewportProps?: ComponentProps<typeof ScrollAreaPrimitive.Viewport>
  contentClassName?: string | undefined
  horizontal?: boolean
}) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        {...viewportProps}
        data-slot="scroll-area-viewport"
        className={cn("size-full min-h-0 min-w-0 rounded-[inherit] [--scroll-area-gutter:--spacing(2.5)] pe-(--scroll-area-gutter) outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", horizontal && "pb-2.5", viewportProps?.className)}
        style={{ overflowX: horizontal ? "auto" : "hidden", overflowY: "auto", ...viewportProps?.style }}
      >
        <ScrollAreaPrimitive.Content
          data-slot="scroll-area-content"
          className={contentClassName}
          style={horizontal ? undefined : { minWidth: 0 }}
        >
          {children}
        </ScrollAreaPrimitive.Content>
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      {horizontal && <ScrollBar orientation="horizontal" />}
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollBar({ className, orientation = "vertical", ...props }: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        "group/scrollbar z-20 flex touch-none select-none data-horizontal:h-3.5 data-horizontal:flex-col data-horizontal:px-(--scrollbar-end-inset) data-vertical:w-3.5 data-vertical:py-(--scrollbar-end-inset)",
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        data-slot="scroll-area-thumb"
        onGotPointerCapture={event => event.currentTarget.setAttribute("data-dragging", "")}
        onLostPointerCapture={event => event.currentTarget.removeAttribute("data-dragging")}
        className="relative flex-1 cursor-grab after:pointer-events-none after:absolute after:rounded-full after:bg-(--scrollbar-thumb) after:transition-colors after:content-[''] group-data-vertical/scrollbar:after:inset-y-0 group-data-vertical/scrollbar:after:end-[var(--scrollbar-edge-inset)] group-data-vertical/scrollbar:after:w-(--scrollbar-thumb-size) group-data-horizontal/scrollbar:after:inset-x-0 group-data-horizontal/scrollbar:after:bottom-[var(--scrollbar-edge-inset)] group-data-horizontal/scrollbar:after:h-(--scrollbar-thumb-size) not-data-dragging:hover:after:bg-(--scrollbar-thumb-hover) data-dragging:cursor-grabbing data-dragging:after:bg-(--scrollbar-thumb-active) motion-reduce:after:transition-none forced-colors:after:bg-[ButtonText] forced-colors:after:[forced-color-adjust:none]"
      />
    </ScrollAreaPrimitive.Scrollbar>
  )
}

export { ScrollArea, ScrollBar }
