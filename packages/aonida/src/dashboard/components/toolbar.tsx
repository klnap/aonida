import type { ComponentProps } from 'react'
import { cn } from 'tailwind-variants/merge'

export function Toolbar({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={cn('flex min-w-0 flex-wrap items-center gap-2', className)} />
}
