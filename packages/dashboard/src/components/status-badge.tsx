import type { ComponentProps } from 'react'
import { Badge } from './ui/badge.js'

export function StatusBadge({ children, ...props }: ComponentProps<typeof Badge>) {
  return <Badge {...props}><span aria-hidden="true" className="size-1.5 rounded-full bg-current" />{children}</Badge>
}
