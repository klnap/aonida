import * as React from 'react'
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'
import { cn } from 'cn'

const TabActivationContext = React.createContext(false)

function TabsRoot({ activationMode = 'manual', ...props }: React.ComponentProps<typeof TabsPrimitive.Root> & { activationMode?: 'automatic' | 'manual' | undefined }) {
  return <TabActivationContext.Provider value={activationMode === 'automatic'}><TabsPrimitive.Root {...props} /></TabActivationContext.Provider>
}

const Tabs = Object.assign(TabsRoot, {
  List: React.forwardRef<HTMLDivElement, React.ComponentProps<typeof TabsPrimitive.List>>(({ className, activateOnFocus, ...props }, ref) => {
    const automatic = React.useContext(TabActivationContext)
    return <TabsPrimitive.List ref={ref} activateOnFocus={activateOnFocus ?? automatic}
      className={cn('inline-flex min-h-9 items-center gap-1 border-b border-border text-muted-foreground', className)} {...props} />
  }),
  Trigger: React.forwardRef<HTMLElement, React.ComponentProps<typeof TabsPrimitive.Tab>>(({ className, ...props }, ref) => (
    <TabsPrimitive.Tab ref={ref} className={cn(
      'relative inline-flex min-h-9 shrink-0 items-center justify-center rounded-control px-3 text-sm font-medium outline-none transition-colors corner-smooth',
      'hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 data-active:text-foreground',
      'after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-primary after:opacity-0 data-active:after:opacity-100',
      className,
    )} {...props} />
  )),
  Content: React.forwardRef<HTMLDivElement, React.ComponentProps<typeof TabsPrimitive.Panel> & { forceMount?: boolean }>(({ className, forceMount, keepMounted, ...props }, ref) => (
    <TabsPrimitive.Panel ref={ref} keepMounted={keepMounted ?? forceMount} className={cn('outline-none focus-visible:ring-2 focus-visible:ring-ring/40', className)} {...props} />
  )),
})

Tabs.List.displayName = 'TabsList'
Tabs.Trigger.displayName = 'TabsTrigger'
Tabs.Content.displayName = 'TabsContent'

export { Tabs }
