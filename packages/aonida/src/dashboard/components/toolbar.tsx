import type { ComponentProps } from 'react'
import { cn } from 'tailwind-variants/merge'

function Root({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={cn('flex min-w-0 flex-wrap items-center gap-2', className)} />
}

function End({ className, ...props }: ComponentProps<'div'>) {
  return <Root {...props} className={cn('ms-auto', className)} />
}

export const Toolbar = Object.assign(Root, { Start: Root, End })
