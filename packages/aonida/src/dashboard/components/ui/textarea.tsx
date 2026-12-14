import * as React from "react"
import { cn } from "tailwind-variants/merge"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full resize-none rounded-md border-0 px-2 py-1.5 font-sans text-[13px] leading-5 font-normal text-ui-fg-base caret-ui-fg-base outline-hidden placeholder:text-ui-fg-muted disabled:cursor-not-allowed disabled:text-ui-fg-disabled disabled:placeholder:text-ui-fg-disabled",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
