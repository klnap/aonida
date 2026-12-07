import type { ComponentProps } from 'react'
import { cn } from 'cn'

export function Container({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="surface" className={cn('min-w-0 rounded-panel corner-smooth border border-border bg-card p-4 text-card-foreground',className)} {...props} />
}
