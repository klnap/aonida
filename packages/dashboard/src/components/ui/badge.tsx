import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const badgeVariants = cva(
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary-hover",
        secondary:
          "bg-secondary text-secondary-foreground [a]:hover:bg-accent",
        destructive:
          "border-danger-border bg-danger-surface text-danger",
        outline:
          "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground",
        ghost:
          "hover:bg-accent hover:text-muted-foreground",
        link: "text-link underline-offset-4 hover:text-link-hover hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

const statusColors = {
  grey: "border-status-neutral-border bg-status-neutral-surface text-status-neutral",
  green: "border-success-border bg-success-surface text-success",
  orange: "border-warning-border bg-warning-surface text-warning",
  red: "border-danger-border bg-danger-surface text-danger",
  blue: "border-information-border bg-information-surface text-information",
  purple: "border-status-purple-border bg-status-purple-surface text-status-purple",
} as const

type BadgeProps = useRender.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    /** Compatibility for existing semantic status badges. */
    color?: keyof typeof statusColors
    /** Compatibility for compact labels used in dense tables. */
    size?: "small" | "2xsmall"
  }

function Badge({
  className,
  variant,
  color,
  size,
  render,
  ...props
}: BadgeProps) {
  const mappedVariant = variant ?? (color === "red" ? "destructive" : color === "green" ? "default" : color === "grey" || color === "orange" ? "secondary" : "outline")
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(
          badgeVariants({ variant: variant === undefined && color ? null : mappedVariant }),
          variant === undefined && color && statusColors[color],
          size === "2xsmall" && "h-4 px-1 text-[11px] leading-4",
          className
        ),
      },
      props
    ),
    render,
    state: {
      slot: "badge",
      variant: mappedVariant,
    },
  })
}

export { Badge, badgeVariants }
