"use client"

import { useRender } from "@base-ui/react/use-render"
import { cn } from "tailwind-variants/merge"

function ScrollArea({
  className,
  children,
  viewportProps,
  contentClassName,
  horizontal = false,
  ref,
  render,
  ...props
}: useRender.ComponentProps<"div"> & {
  viewportProps?: useRender.ComponentProps<"div">
  contentClassName?: string | undefined
  horizontal?: boolean
}) {
  const { className: viewportClassName, ref: viewportRef, render: viewportRender, ...viewportAttributes } = viewportProps ?? {}
  const viewport = useRender({
    defaultTagName: "div",
    render: viewportRender,
    ref: viewportRef,
    props: {
      ...viewportAttributes,
      "data-slot": "scroll-area-viewport",
      className: cn(
        "size-full min-h-0 min-w-0 rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ui-border-interactive",
        horizontal ? "overflow-auto" : "overflow-x-hidden overflow-y-auto",
        viewportClassName,
      ),
      children: <div data-slot="scroll-area-content" role="presentation" className={contentClassName}
        style={{ minWidth: horizontal ? "fit-content" : 0 }}>
        {children}
      </div>,
    },
  })

  return useRender({
    defaultTagName: "div",
    render,
    ref,
    props: {
      "data-slot": "scroll-area",
      ...props,
      className: cn("relative grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]", className),
      children: viewport,
    },
  })
}

export { ScrollArea }
