import { Avatar as AvatarPrimitive } from '@base-ui/react/avatar'
import { cn } from 'cn'

const sizes = { '2xsmall': 'size-5 text-[10px]', xsmall: 'size-6 text-[11px]', small: 'size-8 text-sm' }
export function Avatar({ className, size = 'small', fallback, ...props }: AvatarPrimitive.Root.Props & {
  size?: keyof typeof sizes
  fallback: string
}) {
  return <AvatarPrimitive.Root
    className={cn('inline-flex shrink-0 select-none items-center justify-center rounded-full bg-muted font-medium text-muted-foreground', sizes[size], className)}
    {...props}>
    <AvatarPrimitive.Fallback>{fallback}</AvatarPrimitive.Fallback>
  </AvatarPrimitive.Root>
}
