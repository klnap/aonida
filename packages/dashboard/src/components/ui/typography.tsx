import type { ComponentProps } from 'react'
import { cn } from 'cn'

const sizes = { xsmall: 'text-xs', small: 'text-sm', base: 'text-sm', large: 'text-base' }
export function Text({ as: Element = 'p', size = 'base', weight, leading, className, ...props }: ComponentProps<'p'> & {
  as?: 'p' | 'span' | 'h4' | undefined
  size?: keyof typeof sizes | undefined
  weight?: 'regular' | 'plus' | undefined
  leading?: 'normal' | 'compact' | undefined
}) {
  return <Element className={cn(sizes[size], leading === 'compact' ? 'leading-snug' : 'leading-normal', weight === 'plus' && 'font-medium', className)} {...props} />
}
const titles = { h1: 'text-xl', h2: 'text-base', h3: 'text-sm' }
export function Heading({ level: Tag = 'h2', className, ...props }: ComponentProps<'h2'> & { level?: keyof typeof titles }) {
  return <Tag className={cn('font-semibold leading-tight tracking-tight text-foreground',titles[Tag],className)} {...props} />
}
