import { tv, type VariantProps } from 'tailwind-variants'
import type { ComponentProps } from 'react'
import { cn } from 'tailwind-variants/merge'

function Empty({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="empty" className={cn('flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-lg border-dashed p-12 text-center text-balance', className)} {...props} />
}

function EmptyHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="empty-header" className={cn('flex max-w-sm flex-col items-center gap-2', className)} {...props} />
}

const emptyMediaVariants = tv({
  base: 'mb-2 flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0',
  variants: { variant: {
    default: 'bg-transparent',
    icon: 'flex size-10 shrink-0 items-center justify-center rounded-md bg-ui-bg-subtle text-ui-fg-base [&_svg:not([class*=\'size-\'])]:size-5',
  } },
  defaultVariants: { variant: 'default' },
})

function EmptyMedia({ className, variant = 'default', ...props }: ComponentProps<'div'> & VariantProps<typeof emptyMediaVariants>) {
  return <div data-slot="empty-icon" data-variant={variant} className={emptyMediaVariants({ variant, className })} {...props} />
}

function EmptyTitle({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="empty-title" className={cn('text-lg tracking-tight', className)} {...props} />
}

function EmptyDescription({ className, ...props }: ComponentProps<'p'>) {
  return <p data-slot="empty-description" className={cn('text-sm/relaxed text-ui-fg-subtle [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-ui-button-inverted', className)} {...props} />
}

function EmptyContent({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="empty-content" className={cn('flex w-full max-w-sm min-w-0 flex-col items-center gap-4 text-sm text-balance', className)} {...props} />
}

export { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent, EmptyMedia }
