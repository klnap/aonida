import type { ComponentProps } from 'react'
import { cn } from 'cn'

export function Field({ className, ...props }: ComponentProps<'div'>) {
  return <div role="group" data-slot="field" className={cn('grid min-w-0 gap-2',className)} {...props} />
}

export function FieldDescription({ className, ...props }: ComponentProps<'p'>) {
  return <p data-slot="field-description" className={cn('text-xs text-muted-foreground',className)} {...props} />
}

export function FieldError({ className, ...props }: ComponentProps<'p'>) {
  return <p role="alert" data-slot="field-error" className={cn('text-xs text-destructive',className)} {...props} />
}
