import type { ComponentProps } from 'react'
import { cn } from 'tailwind-variants/merge'

// Match the compact type scale used throughout the Medusa Dashboard.
const sizes = {
  xsmall: 'txt-compact-xsmall',
  small: 'txt-compact-small',
  base: 'txt-compact-medium',
  large: 'txt-compact-large',
}
export function Text({ as: Element = 'p', size = 'base', leading, className, ...props }: ComponentProps<'p'> & {
  as?: 'p' | 'span' | 'h4' | undefined
  size?: keyof typeof sizes | undefined
  leading?: 'normal' | 'compact' | undefined
}) {
  return <Element className={cn(sizes[size], leading === 'normal' && 'leading-normal', className)} {...props} />
}
const titles = { h1: 'h1-core', h2: 'h2-core', h3: 'h3-core' }
export function Heading({ level: Tag = 'h2', className, ...props }: ComponentProps<'h2'> & { level?: keyof typeof titles }) {
  return <Tag className={cn(titles[Tag], 'font-sans font-medium text-ui-fg-base', className)} {...props} />
}
