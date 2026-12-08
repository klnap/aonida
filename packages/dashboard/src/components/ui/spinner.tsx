// Adapted from the shadcn Base UI Rhea registry. MIT, see SHADCN-LICENSE.txt.
import { cn } from "cn"

import { icons } from '../icons.js'

function Spinner({ className, stroke, ...props }: React.ComponentProps<"svg">) {
  return (
    <icons.status.loading
      data-slot="spinner"
      aria-hidden="true"
      className={cn("size-4 motion-safe:animate-spin", className)}
      {...props}
      {...(stroke === undefined ? {} : { stroke })}
    />
  )
}

export { Spinner }
