import * as React from "react"
import { cn } from "cn"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full resize-none rounded-md border-0 px-2 py-1.5 font-sans text-[13px] leading-5 font-normal text-foreground caret-foreground outline-hidden placeholder:text-field-placeholder disabled:cursor-not-allowed disabled:text-disabled-foreground disabled:placeholder:text-disabled-foreground",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
