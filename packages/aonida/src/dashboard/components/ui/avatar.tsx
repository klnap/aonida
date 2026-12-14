import * as React from "react"
import { Avatar as AvatarPrimitive } from "@base-ui/react/avatar"
import { cn } from "tailwind-variants/merge"

type AvatarSize = "default" | "sm" | "lg" | "small" | "xsmall" | "2xsmall"

function Avatar({
  className,
  size = "default",
  fallback,
  children,
  ...props
}: AvatarPrimitive.Root.Props & {
  size?: AvatarSize
  fallback?: string
}) {
  const resolvedSize = size === "small" ? "default" : size === "xsmall" || size === "2xsmall" ? "sm" : size
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-size={resolvedSize}
      className={cn(
        "group/avatar relative flex size-8 shrink-0 rounded-full select-none after:absolute after:inset-0 after:rounded-full after:border after:border-ui-border-base after:mix-blend-darken data-[size=lg]:size-10 data-[size=sm]:size-6 dark:after:mix-blend-lighten",
        size === "2xsmall" && "size-5",
        className
      )}
      {...props}
    >
      {children}
      {fallback !== undefined && <AvatarPrimitive.Fallback data-slot="avatar-fallback" className="flex size-full items-center justify-center rounded-full bg-ui-bg-subtle text-sm text-ui-fg-subtle group-data-[size=sm]/avatar:text-xs">{fallback}</AvatarPrimitive.Fallback>}
    </AvatarPrimitive.Root>
  )
}

function AvatarImage({ className, ...props }: AvatarPrimitive.Image.Props) {
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      className={cn("aspect-square size-full rounded-full object-cover", className)}
      {...props}
    />
  )
}

function AvatarFallback({ className, ...props }: AvatarPrimitive.Fallback.Props) {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        "flex size-full items-center justify-center rounded-full bg-ui-bg-subtle text-sm text-ui-fg-subtle group-data-[size=sm]/avatar:text-xs",
        className
      )}
      {...props}
    />
  )
}

function AvatarBadge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="avatar-badge"
      className={cn(
        "absolute right-0 bottom-0 z-10 inline-flex items-center justify-center rounded-full bg-ui-button-inverted text-ui-contrast-fg-primary bg-blend-color ring-2 ring-ui-bg-base select-none",
        "group-data-[size=sm]/avatar:size-2 group-data-[size=sm]/avatar:[&>svg]:hidden",
        "group-data-[size=default]/avatar:size-2.5 group-data-[size=default]/avatar:[&>svg]:size-2",
        "group-data-[size=lg]/avatar:size-3 group-data-[size=lg]/avatar:[&>svg]:size-2",
        className
      )}
      {...props}
    />
  )
}

function AvatarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("group/avatar-group flex -space-x-2 *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-ui-bg-base", className)} {...props} />
  )
}

function AvatarGroupCount({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("relative flex size-8 shrink-0 items-center justify-center rounded-full bg-ui-bg-subtle text-sm text-ui-fg-subtle ring-2 ring-ui-bg-base group-has-data-[size=lg]/avatar-group:size-10 group-has-data-[size=sm]/avatar-group:size-6 [&>svg]:size-4 group-has-data-[size=lg]/avatar-group:[&>svg]:size-5 group-has-data-[size=sm]/avatar-group:[&>svg]:size-3", className)} {...props} />
  )
}

export { Avatar, AvatarImage, AvatarFallback, AvatarGroup, AvatarGroupCount, AvatarBadge }
