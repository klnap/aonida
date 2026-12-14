import type { ComponentProps } from 'react'
import { cn } from 'tailwind-variants/merge'

export function Container({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('w-full min-w-0 rounded-lg bg-ui-bg-base px-6 py-4 shadow-elevation-card-rest', className)} {...props} />
}
