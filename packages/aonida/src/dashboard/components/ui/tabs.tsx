import * as React from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { tv, type VariantProps } from "tailwind-variants"
import { cn } from "tailwind-variants/merge"

const TabActivationContext = React.createContext(false)

function TabsRoot({
  className,
  orientation = "horizontal",
  activationMode = "manual",
  ...props
}: TabsPrimitive.Root.Props & { activationMode?: "automatic" | "manual" }) {
  return (
    <TabActivationContext.Provider value={activationMode === "automatic"}>
      <TabsPrimitive.Root
        data-slot="tabs"
        data-orientation={orientation}
        className={cn("group/tabs flex gap-2 data-horizontal:flex-col", className)}
        {...props}
      />
    </TabActivationContext.Provider>
  )
}

const tabsListVariants = tv({
  base: "group/tabs-list inline-flex w-fit items-center justify-center rounded-md p-[3px] text-ui-fg-subtle group-data-horizontal/tabs:h-8 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col group-data-vertical/tabs:p-1 data-[variant=line]:rounded-none",
  variants: {
    variant: {
      default: "bg-ui-bg-subtle",
      line: "gap-1 bg-transparent",
    },
  },
  defaultVariants: {
    variant: "default",
  },
})

function TabsList({
  className,
  variant = "default",
  activateOnFocus,
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants> & { activateOnFocus?: boolean }) {
  const automatic = React.useContext(TabActivationContext)
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      activateOnFocus={activateOnFocus ?? automatic}
      className={typeof className === "function"
        ? state => tabsListVariants({ variant, className: className(state) })
        : tabsListVariants({ variant, className })}
      {...props}
    />
  )
}

const TabsTrigger = React.forwardRef<HTMLElement, TabsPrimitive.Tab.Props>(function TabsTrigger({ className, ...props }, ref) {
  return (
    <TabsPrimitive.Tab
      ref={ref}
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent! px-1.5 py-0.5 text-sm whitespace-nowrap text-ui-fg-subtle transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start group-data-vertical/tabs:px-3 group-data-vertical/tabs:py-0.5 hover:text-ui-fg-base focus-visible:border-ui-border-interactive focus-visible:ring-[3px] focus-visible:ring-ui-border-interactive/50 focus-visible:outline-1 focus-visible:outline-ui-border-interactive disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:text-ui-fg-subtle dark:hover:text-ui-fg-base [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-active:bg-transparent dark:group-data-[variant=line]/tabs-list:data-active:border-transparent dark:group-data-[variant=line]/tabs-list:data-active:bg-transparent",
        "data-active:bg-ui-bg-base data-active:text-ui-fg-base",
        "after:absolute after:bg-ui-fg-base after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-active:after:opacity-100",
        className
      )}
      {...props}
    />
  )
})

const TabsContent = React.forwardRef<HTMLDivElement, TabsPrimitive.Panel.Props & { forceMount?: boolean }>(function TabsContent({ className, forceMount, keepMounted, ...props }, ref) {
  return (
    <TabsPrimitive.Panel
      ref={ref}
      data-slot="tabs-content"
      keepMounted={keepMounted ?? forceMount}
      className={cn("flex-1 text-sm outline-none", className)}
      {...props}
    />
  )
})

const Tabs = Object.assign(TabsRoot, {
  List: TabsList,
  Trigger: TabsTrigger,
  Content: TabsContent,
})

TabsTrigger.displayName = "TabsTrigger"
TabsContent.displayName = "TabsContent"

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
