import * as React from 'react'
import { Accordion as AccordionPrimitive } from '@base-ui/react/accordion'
import { IconChevronDown } from '@tabler/icons-react'
import { cn } from 'cn'

const Accordion = Object.assign(AccordionPrimitive.Root, {
  Root: AccordionPrimitive.Root,
  Item: React.forwardRef<HTMLDivElement, React.ComponentProps<typeof AccordionPrimitive.Item>>(({ className, ...props }, ref) => (
    <AccordionPrimitive.Item ref={ref} className={cn('border-b border-border last:border-b-0', className)} {...props} />
  )),
  Header: React.forwardRef<HTMLHeadingElement, React.ComponentProps<typeof AccordionPrimitive.Header>>(({ className, ...props }, ref) => (
    <AccordionPrimitive.Header ref={ref} className={cn('m-0', className)} {...props} />
  )),
  Trigger: React.forwardRef<HTMLElement, React.ComponentProps<typeof AccordionPrimitive.Trigger>>(({ className, children, ...props }, ref) => (
    <AccordionPrimitive.Trigger ref={ref} className={cn(
      'group/accordion-trigger flex min-h-9 w-full items-center justify-between gap-3 rounded-control px-2 py-2 text-start text-sm font-medium outline-none transition-colors corner-smooth',
      'hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40',
      className,
    )} {...props}>
      {children}
      <IconChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-data-open/accordion-trigger:rotate-180 motion-reduce:transition-none" />
    </AccordionPrimitive.Trigger>
  )),
  Panel: React.forwardRef<HTMLDivElement, React.ComponentProps<typeof AccordionPrimitive.Panel>>(({ className, ...props }, ref) => (
    <AccordionPrimitive.Panel ref={ref} className={cn('overflow-hidden px-2 pb-3 text-sm', className)} {...props} />
  )),
})

Accordion.Item.displayName = 'AccordionItem'
Accordion.Header.displayName = 'AccordionHeader'
Accordion.Trigger.displayName = 'AccordionTrigger'
Accordion.Panel.displayName = 'AccordionPanel'

export { Accordion }
