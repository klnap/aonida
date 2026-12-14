import { useMemo } from "react"
import { ExclamationCircleSolid } from "../../../icons.js"
import { tv, type VariantProps } from "tailwind-variants"
import { cn } from "tailwind-variants/merge"
import { useTranslation } from "react-i18next"

import { Label } from "./label.js"
import { Separator } from "./separator.js"

function FieldSet({ className, ...props }: React.ComponentProps<"fieldset">) {
  return (
    <fieldset
      data-slot="field-set"
      className={cn(
        "flex flex-col gap-6 has-[>[data-slot=checkbox-group]]:gap-3 has-[>[data-slot=radio-group]]:gap-3",
        className
      )}
      {...props}
    />
  )
}

function FieldLegend({
  className,
  variant = "legend",
  ...props
}: React.ComponentProps<"legend"> & { variant?: "legend" | "label" }) {
  return (
    <legend
      data-slot="field-legend"
      data-variant={variant}
      className={cn(
        "mb-3 data-[variant=label]:text-sm data-[variant=legend]:text-base",
        className
      )}
      {...props}
    />
  )
}

function FieldGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="field-group"
      className={cn(
        "group/field-group @container/field-group flex w-full flex-col gap-6 data-[slot=checkbox-group]:gap-3 *:data-[slot=field-group]:gap-4",
        className
      )}
      {...props}
    />
  )
}

const fieldVariants = tv({
  base: "group/field flex w-full gap-3 data-[invalid=true]:text-ui-fg-error",
  variants: {
    orientation: {
      vertical: "flex-col *:w-full [&>.sr-only]:w-auto",
      horizontal:
        "flex-row items-center has-[>[data-slot=field-content]]:items-start *:data-[slot=field-label]:flex-auto has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px",
      responsive:
        "flex-col *:w-full @md/field-group:flex-row @md/field-group:items-center @md/field-group:*:w-auto @md/field-group:has-[>[data-slot=field-content]]:items-start @md/field-group:*:data-[slot=field-label]:flex-auto [&>.sr-only]:w-auto @md/field-group:has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px",
    },
  },
  defaultVariants: {
    orientation: "vertical",
  },
})

function Field({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof fieldVariants>) {
  return (
    <div
      role="group"
      data-slot="field"
      data-orientation={orientation}
      className={fieldVariants({ orientation, className })}
      {...props}
    />
  )
}

function FieldContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="field-content"
      className={cn(
        "group/field-content flex flex-1 flex-col gap-1 leading-snug",
        className
      )}
      {...props}
    />
  )
}

function FieldOptionalText({ className }: { className?: string }) {
  const { t } = useTranslation("dashboard")
  return <span className={cn("shrink-0 text-xs font-normal text-ui-fg-subtle", className)}>{t("editor.fields.optional")}</span>
}

function FieldLabel({
  className,
  children,
  optional,
  ...props
}: React.ComponentProps<typeof Label> & { optional?: boolean | undefined }) {
  return (
    <Label
      data-slot="field-label"
      className={cn(
        "group/field-label peer/field-label flex w-fit gap-2 leading-snug group-data-[disabled=true]/field:opacity-50 has-data-checked:bg-ui-bg-highlight has-[>[data-slot=field]]:rounded-md has-[>[data-slot=field]]:border has-[>[data-slot=field]]:not-has-[:disabled,[data-disabled]]:hover:bg-ui-bg-base-hover has-[>[data-slot=field]]:has-[:focus-visible]:border-ui-border-interactive has-[>[data-slot=field]]:has-[:focus-visible]:ring-3 has-[>[data-slot=field]]:has-[:focus-visible]:ring-ui-border-interactive/30 *:data-[slot=field]:p-4",
        "has-[>[data-slot=field]]:w-full has-[>[data-slot=field]]:flex-col",
        className
      )}
      {...props}
    >
      {children}
      {optional && <FieldOptionalText />}
    </Label>
  )
}

function FieldTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="field-label"
      className={cn(
        "flex w-fit items-center gap-2 text-sm group-data-[disabled=true]/field:opacity-50",
        className
      )}
      {...props}
    />
  )
}

function FieldDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="field-description"
      className={cn(
        "text-left text-sm leading-normal font-normal text-ui-fg-subtle group-has-data-horizontal/field:text-balance [[data-variant=legend]+&]:-mt-1.5",
        "last:mt-0 nth-last-2:-mt-1",
        "[&>a]:underline [&>a]:underline-offset-4 [&>a]:text-ui-fg-interactive [&>a:hover]:text-ui-fg-interactive-hover",
        className
      )}
      {...props}
    />
  )
}

function FieldSeparator({
  children,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  children?: React.ReactNode
}) {
  return (
    <div
      data-slot="field-separator"
      data-content={!!children}
      className={cn(
        "relative -my-2 h-5 text-sm group-data-[variant=outline]/field-group:-mb-2",
        className
      )}
      {...props}
    >
      <Separator className="absolute inset-0 top-1/2" />
      {children && (
        <span
          className="relative mx-auto block w-fit bg-ui-bg-base px-2 text-ui-fg-subtle"
          data-slot="field-separator-content"
        >
          {children}
        </span>
      )}
    </div>
  )
}

function FieldError({
  className,
  children,
  errors,
  reserveSpace = false,
  ...props
}: React.ComponentProps<"div"> & {
  errors?: Array<{ message?: string } | undefined>
  reserveSpace?: boolean
}) {
  const messages = useMemo(() => [...new Set(errors?.flatMap(error => error?.message ? [error.message] : []))], [errors])
  const content = children ?? (messages.length <= 1 ? messages[0] : <ul className="list-inside list-disc">
    {messages.map(message => <li key={message}>{message}</li>)}
  </ul>)

  if (!content && !reserveSpace) return null

  return (
    <div
      role={reserveSpace ? undefined : "alert"}
      aria-live={reserveSpace ? "polite" : undefined}
      aria-atomic={reserveSpace ? true : undefined}
      data-slot="field-error"
      className={cn("grid min-h-lh grid-cols-[1.25rem_minmax(0,1fr)] items-start gap-1 txt-small text-ui-fg-error wrap-anywhere", className)}
      {...props}
    >
      {content && <>
        <span aria-hidden="true" className="grid h-lh place-items-center">
          <ExclamationCircleSolid className="size-4" focusable="false" />
        </span>
        <div className="min-w-0">{content}</div>
      </>}
    </div>
  )
}

export {
  Field,
  FieldLabel,
  FieldOptionalText,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldContent,
  FieldTitle,
}
