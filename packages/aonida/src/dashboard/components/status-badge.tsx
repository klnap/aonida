// Visual pattern from Medusa UI. MIT, see assets/MEDUSA-LICENSE.txt.
import type { ComponentProps } from 'react'
import { tv, type VariantProps } from 'tailwind-variants'

const statusBadge = tv({
  slots: {
    root: 'inline-flex w-fit items-center gap-1.5 rounded-md border border-ui-border-base bg-ui-bg-subtle px-1.5 text-ui-fg-subtle txt-compact-xsmall-plus',
    marker: 'size-2 shrink-0 rounded-xs',
  },
  variants: {
    color: {
      grey: { marker: 'bg-ui-tag-neutral-icon' },
      green: { marker: 'bg-ui-tag-green-icon' },
      red: { marker: 'bg-ui-tag-red-icon' },
      orange: { marker: 'bg-ui-tag-orange-icon' },
      blue: { marker: 'bg-ui-tag-blue-icon' },
      purple: { marker: 'bg-ui-tag-purple-icon' },
    },
  },
  defaultVariants: { color: 'grey' },
})

type StatusBadgeProps = Omit<ComponentProps<'span'>, 'color'> & {
  color?: NonNullable<VariantProps<typeof statusBadge>['color']>
}

export function StatusBadge({ children, className, color, ...props }: StatusBadgeProps) {
  const { root, marker } = statusBadge({ color })
  return <span className={root({ className })} {...props}>
    <span aria-hidden="true" className={marker()} />
    {children}
  </span>
}
