import * as React from "react"
import { tv, type VariantProps } from "tailwind-variants"
import { cn } from "tailwind-variants/merge"

const alertVariants = tv({
  base: "group/alert relative grid w-full gap-0.5 rounded-lg border px-4 py-3 text-left text-sm has-data-[slot=alert-action]:relative has-data-[slot=alert-action]:pr-18 has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-2.5 *:[svg]:row-span-2 *:[svg]:translate-y-0.5 *:[svg]:text-current *:[svg:not([class*='size-'])]:size-4",
  variants: {
    variant: {
      default: "bg-ui-bg-base text-ui-fg-base",
      info: "border-ui-tag-blue-border bg-ui-tag-blue-bg text-ui-tag-blue-text *:data-[slot=alert-description]:text-current",
      success: "border-ui-tag-green-border bg-ui-tag-green-bg text-ui-tag-green-text *:data-[slot=alert-description]:text-current",
      warning: "border-ui-tag-orange-border bg-ui-tag-orange-bg text-ui-tag-orange-text *:data-[slot=alert-description]:text-current",
      destructive:
        "border-ui-tag-red-border bg-ui-tag-red-bg text-ui-tag-red-text *:data-[slot=alert-description]:text-current *:[svg]:text-current",
    },
  },
  defaultVariants: {
    variant: "default",
  },
})

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={alertVariants({ variant, className })}
      {...props}
    />
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-ui-fg-base",
        className
      )}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "text-sm text-balance text-ui-fg-subtle md:text-pretty [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-ui-fg-base [&_p:not(:last-child)]:mb-4",
        className
      )}
      {...props}
    />
  )
}

function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-action"
      className={cn("absolute top-2.5 right-3", className)}
      {...props}
    />
  )
}

export { Alert, AlertTitle, AlertDescription, AlertAction }
