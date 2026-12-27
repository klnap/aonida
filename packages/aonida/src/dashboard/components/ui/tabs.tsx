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

type TabDeclaration = {
  name: string
  label: React.ReactNode
  children?: React.ReactNode
  disabled?: boolean
}
type TabsProps = Omit<TabsPrimitive.Root.Props, "onChange" | "default"> & {
  default?: string
  onChange?: (value: string) => void
  activationMode?: "automatic" | "manual"
}
function TabsRootPublic({ default: initial, onChange, onValueChange, children, ...props }: TabsProps) {
  const entries = React.Children.toArray(children)
  const declarations = entries.filter(
    (child): child is React.ReactElement<TabDeclaration> =>
      React.isValidElement<TabDeclaration>(child) && child.type === TabsTab && "label" in child.props && "name" in child.props,
  )
  const shorthand = declarations.length > 0
  if (shorthand && declarations.length !== entries.length)
    throw new Error("Use either named Tabs.Tab panels or explicit Tabs.List and Tabs.Panel children.")
  if (new Set(declarations.map(item => item.props.name)).size !== declarations.length)
    throw new Error("Tabs.Tab names must be unique.")
  const first = declarations.find((item) => !item.props.disabled)?.props.name
  const valueProps = props.value !== undefined ? { value: props.value } :
    props.defaultValue !== undefined ? { defaultValue: props.defaultValue } :
    (initial ?? first) !== undefined ? { defaultValue: initial ?? first } : {}
  return (
    <TabsRoot
      {...props}
      {...valueProps}
      onValueChange={(value, details) => {
        onValueChange?.(value, details)
        if (typeof value === "string" && !details.isCanceled) onChange?.(value)
      }}
    >
      {shorthand ? <>
        <TabsList>
          {declarations.map((item) => <TabsTrigger key={item.props.name} value={item.props.name} disabled={item.props.disabled}>{item.props.label}</TabsTrigger>)}
        </TabsList>
        {declarations.map((item) => <TabsContent key={item.props.name} value={item.props.name}>{item.props.children}</TabsContent>)}
      </> : children}
    </TabsRoot>
  )
}
function TabsTab(props: TabDeclaration | React.ComponentProps<typeof TabsTrigger>) {
  if ("label" in props) throw new Error("Named panels must be direct children of Tabs.")
  return <TabsTrigger {...props} />
}

const Tabs = Object.assign(TabsRootPublic, {
  Root: TabsRootPublic,
  List: TabsList,
  Tab: TabsTab,
  Trigger: TabsTrigger,
  Panel: TabsContent,
  Content: TabsContent,
})

TabsTrigger.displayName = "TabsTrigger"
TabsContent.displayName = "TabsContent"

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
