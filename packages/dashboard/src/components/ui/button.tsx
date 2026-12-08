import { useId } from "react"
import { Spinner } from "./spinner.js"
import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-sm whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 active:not-aria-[haspopup]:translate-y-px disabled:not-data-loading:border-border disabled:not-data-loading:bg-disabled-background disabled:not-data-loading:text-disabled-foreground data-loading:disabled:border-border data-loading:disabled:bg-disabled-background data-loading:disabled:text-disabled-foreground data-loading:active:translate-y-0 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg:not(.dashboard-icon)]:shrink-0 disabled:[&_.dashboard-icon]:text-current data-disabled:[&_.dashboard-icon]:text-current [&_svg:not(.dashboard-icon,[class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-pressed",
        outline:
          "border-border bg-neutral-button text-foreground hover:bg-neutral-button-hover active:bg-neutral-button-pressed aria-expanded:bg-neutral-button-hover",
        secondary:
          "bg-neutral-button text-secondary-foreground hover:bg-neutral-button-hover active:bg-neutral-button-pressed aria-expanded:bg-neutral-button-hover not-dark:enabled:bg-background-hover not-dark:enabled:hover:bg-neutral-button-pressed not-dark:enabled:active:bg-neutral-button-pressed not-dark:enabled:aria-expanded:bg-neutral-button-pressed",
        ghost:
          "hover:bg-neutral-button-hover aria-expanded:bg-neutral-button-hover active:bg-neutral-button-pressed disabled:not-data-loading:border-transparent disabled:not-data-loading:bg-transparent",
        destructive:
          "bg-danger-button text-on-color shadow-danger-button not-disabled:not-data-disabled:hover:bg-danger-button-hover not-disabled:not-data-disabled:active:bg-danger-button-pressed not-disabled:not-data-disabled:focus-visible:border-transparent not-disabled:not-data-disabled:focus-visible:ring-0 not-disabled:not-data-disabled:focus-visible:shadow-danger-button-focus disabled:shadow-neutral-button data-disabled:border-border data-disabled:bg-disabled-background data-disabled:text-disabled-foreground data-disabled:shadow-neutral-button",
        link: "text-link underline-offset-4 hover:text-link-hover hover:underline data-loading:hover:no-underline disabled:not-data-loading:border-transparent disabled:not-data-loading:bg-transparent",
      },
      size: {
        default:
          "h-8 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-6 gap-1 px-2.5 text-xs has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 px-3 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        lg: "h-9 gap-1.5 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        icon: "size-8",
        "icon-xs": "size-6 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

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
  const baseClassName = cn(buttonVariants({ variant, size }), hasLoadingState && "relative")
  // An explicit reference keeps the original name available while the content is hidden.
  const labelledBy = props["aria-labelledby"] ?? (loading && !props["aria-label"] ? contentId : undefined)

  return (
    <ButtonPrimitive
      data-slot="button"
      {...props}
      data-loading={loading ? "" : undefined}
      className={typeof className === "function"
        ? state => cn(baseClassName, className(state))
        : cn(baseClassName, className)}
      aria-busy={loading ? true : props["aria-busy"]}
      aria-labelledby={labelledBy}
      disabled={loading || disabled}
    >
      {hasLoadingState
        ? <span id={contentId} className={cn("contents", loading && "invisible")}>{children}</span>
        : children}
      {loading && <Spinner className="pointer-events-none absolute inset-0 m-auto" />}
    </ButtonPrimitive>
  )
}

export { Button, buttonVariants }
