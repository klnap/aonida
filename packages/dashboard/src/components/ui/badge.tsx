import type { ComponentProps } from 'react'
import { cn } from 'cn'

const colors = {
  grey: 'text-muted-foreground',
  green: 'text-success',
  orange: 'text-warning',
  red: 'text-destructive',
  blue: 'text-information',
  purple: 'text-information',
}

export function Badge({ className, color = 'grey', size = 'small', ...props }: Omit<ComponentProps<'span'>,'color'> & {
  color?: keyof typeof colors
  size?: 'small' | '2xsmall'
}) {
  return <span data-slot="badge" className={cn(
    'inline-flex min-w-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-check border border-current/20 bg-current/5 px-1.5 font-medium',
    size === '2xsmall' ? 'text-[11px] leading-4' : 'text-xs leading-5', colors[color], className,
  )} {...props} />
}
