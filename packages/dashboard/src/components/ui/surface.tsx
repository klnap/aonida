import type { ComponentProps } from 'react'
import { cn } from 'cn'
import { Card } from './card.js'

export function Container({ className, ...props }: ComponentProps<'div'>) {
  return <Card className={cn('min-w-0 gap-0 px-(--card-spacing)', className)} {...props} />
}
