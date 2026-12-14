import type { ComponentProps } from 'react'
import { cn } from 'tailwind-variants/merge'
import type { DashboardActionIcon } from '../../extensions/dashboard-actions.js'

const sizes = {
  12: 'size-3',
  14: 'size-3.5',
  16: undefined,
  18: 'size-4.5',
  20: 'size-5',
  24: 'size-6',
} as const

export type IconProps = Omit<ComponentProps<'svg'>, 'children' | 'width' | 'height' | 'color' | 'stroke' | 'strokeWidth'> & {
  icon: DashboardActionIcon
  size?: keyof typeof sizes | undefined
}

export function Icon({
  icon: Artwork,
  size = 16,
  className,
  'aria-label': label,
  'aria-labelledby': labelledBy,
  'aria-hidden': hidden = !label && !labelledBy,
  role = label || labelledBy ? 'img' : undefined,
  ...props
}: IconProps) {
  const accessibility = {
    role,
    'aria-label': label,
    'aria-labelledby': labelledBy,
    'aria-hidden': hidden === true || hidden === 'true',
  }
  return <Artwork {...{ focusable: "false" as const, ...props }} {...accessibility}
    className={cn('dashboard-icon', sizes[size], className)} />
}
