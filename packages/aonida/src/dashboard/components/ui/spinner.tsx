// Adapted from the shadcn Base UI Rhea registry. MIT, see SHADCN-LICENSE.txt.
import { cn } from "tailwind-variants/merge"
import { icons } from "../icons.js"
import { Icon, type IconProps } from "./icon.js"

function Spinner({ className, ...props }: Omit<IconProps, "icon">) {
  return <Icon icon={icons.status.loading} data-slot="spinner"
    className={cn("motion-safe:animate-spin", className)} {...props} />
}

export { Spinner }
