import { useId } from "react"
import { Spinner } from "./spinner.js"
import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { tv, type VariantProps } from "tailwind-variants"

const neutral = "bg-ui-button-neutral text-ui-fg-base shadow-buttons-neutral hover:bg-ui-button-neutral-hover aria-expanded:bg-ui-button-neutral-hover active:bg-ui-button-neutral-pressed focus-visible:shadow-buttons-neutral-focus"

const buttonVariants = tv({
  base: "group/button relative inline-flex w-fit shrink-0 items-center justify-center overflow-hidden rounded-md whitespace-nowrap outline-hidden select-none transition-fg disabled:bg-ui-bg-disabled disabled:text-ui-fg-disabled disabled:shadow-buttons-neutral aria-invalid:shadow-borders-error [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not(.dashboard-icon,[class*='size-'])]:size-4",
  variants: {
    variant: {
      default: "bg-ui-button-inverted text-ui-contrast-fg-primary shadow-buttons-inverted hover:bg-ui-button-inverted-hover active:bg-ui-button-inverted-pressed focus-visible:shadow-buttons-inverted-focus",
      outline: neutral,
      secondary: neutral,
      ghost: "bg-ui-button-transparent text-ui-fg-subtle hover:bg-ui-button-transparent-hover aria-expanded:bg-ui-button-transparent-hover active:bg-ui-button-transparent-pressed focus-visible:bg-ui-bg-base focus-visible:shadow-buttons-neutral-focus disabled:bg-transparent disabled:shadow-none",
      destructive: "bg-ui-button-danger text-ui-fg-on-color shadow-buttons-danger hover:bg-ui-button-danger-hover active:bg-ui-button-danger-pressed focus-visible:shadow-buttons-danger-focus",
      link: "text-ui-fg-interactive underline-offset-4 hover:text-ui-fg-interactive-hover hover:underline focus-visible:shadow-borders-focus disabled:bg-transparent disabled:shadow-none",
    },
    size: {
      default:
        "txt-compact-small-plus gap-1.5 px-3 py-1.5",
      xs: "txt-compact-xsmall-plus h-6 gap-1 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3",
      sm: "txt-compact-small-plus gap-1.5 px-2 py-1",
      lg: "gap-1.5 px-4 py-2.5 txt-compact-medium-plus",
      icon: "txt-compact-small-plus size-8",
      "icon-xs": "txt-compact-small-plus size-6 [&_svg:not([class*='size-'])]:size-3",
      "icon-sm": "txt-compact-small-plus size-7",
      "icon-lg": "txt-compact-small-plus size-9",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
  },
})

function Button({
  className,
  variant = "default",
  size = "default",
  children,
  loading,
  disabled,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants> & { loading?: boolean | undefined }) {
  const contentId = useId()
  const hasLoadingState = loading !== undefined
  // An explicit reference keeps the original name available while the content is hidden.
  const labelledBy = props["aria-labelledby"] ?? (loading && !props["aria-label"] ? contentId : undefined)

  return (
    <ButtonPrimitive
      data-slot="button"
      data-variant={variant}
      {...props}
      data-loading={loading ? "" : undefined}
      className={typeof className === "function"
        ? state => buttonVariants({ variant, size, className: className(state) })
        : buttonVariants({ variant, size, className })}
      aria-busy={loading ? true : props["aria-busy"]}
      aria-labelledby={labelledBy}
      disabled={loading || disabled}
    >
      {hasLoadingState
        ? <span id={contentId} className={loading ? "contents invisible" : "contents"}>{children}</span>
        : children}
      {loading && <Spinner className="pointer-events-none absolute inset-0 m-auto" />}
    </ButtonPrimitive>
  )
}

const iconSizes = { xsmall: "icon-xs", small: "icon-sm", base: "icon", large: "icon-lg" } as const

type IconButtonProps = Omit<React.ComponentProps<typeof Button>, "size"> & {
  size?: keyof typeof iconSizes
}

function IconButton({ size = "base", ...props }: IconButtonProps) {
  return <Button size={iconSizes[size]} {...props} />
}

export { Button, IconButton, buttonVariants }
