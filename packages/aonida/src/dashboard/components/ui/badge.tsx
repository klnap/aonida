import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { tv, type VariantProps } from "tailwind-variants"

const badgeVariants = tv({
  base: "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-md border border-transparent px-1.5 txt-compact-xsmall-plus whitespace-nowrap transition-all focus-visible:border-ui-border-interactive focus-visible:ring-[3px] focus-visible:ring-ui-border-interactive/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-ui-fg-error aria-invalid:ring-ui-fg-error/20 dark:aria-invalid:ring-ui-fg-error/40 [&>svg]:pointer-events-none [&>svg]:size-3!",
  variants: {
    variant: {
      default: "border-ui-tag-neutral-border bg-ui-tag-neutral-bg text-ui-tag-neutral-text [a]:hover:bg-ui-tag-neutral-bg-hover",
      secondary:
        "bg-ui-bg-subtle text-ui-fg-base [a]:hover:bg-ui-bg-base-hover",
      destructive:
        "border-ui-tag-red-border bg-ui-tag-red-bg text-ui-tag-red-text",
      outline:
        "border-ui-border-base text-ui-fg-base [a]:hover:bg-ui-bg-subtle [a]:hover:text-ui-fg-subtle",
      ghost:
        "hover:bg-ui-bg-base-hover hover:text-ui-fg-subtle",
      link: "text-ui-fg-interactive underline-offset-4 hover:text-ui-fg-interactive-hover hover:underline",
    },
    color: {
      grey: "border-ui-tag-neutral-border bg-ui-tag-neutral-bg text-ui-tag-neutral-text",
      green: "border-ui-tag-green-border bg-ui-tag-green-bg text-ui-tag-green-text",
      orange: "border-ui-tag-orange-border bg-ui-tag-orange-bg text-ui-tag-orange-text",
      red: "border-ui-tag-red-border bg-ui-tag-red-bg text-ui-tag-red-text",
      blue: "border-ui-tag-blue-border bg-ui-tag-blue-bg text-ui-tag-blue-text",
      purple: "border-ui-tag-purple-border bg-ui-tag-purple-bg text-ui-tag-purple-text",
    },
    size: { small: "", "2xsmall": "px-1" },
  },
})

type BadgeStyleProps = VariantProps<typeof badgeVariants>
type BadgeProps = useRender.ComponentProps<"span"> & {
  variant?: BadgeStyleProps["variant"] | null
  color?: NonNullable<BadgeStyleProps["color"]>
  size?: NonNullable<BadgeStyleProps["size"]>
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
        className: badgeVariants({
          variant: variant === undefined && color ? undefined : mappedVariant,
          color: variant === undefined ? color : undefined,
          size,
          className,
        }),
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
