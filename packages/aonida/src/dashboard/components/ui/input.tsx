import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { Input as MedusaInput } from "@medusajs/ui"
import { cn } from "tailwind-variants/merge"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-md border-0 px-2 py-1.5 font-sans text-[13px] leading-5 font-normal text-ui-fg-base caret-ui-fg-base outline-hidden placeholder:text-ui-fg-muted disabled:cursor-not-allowed disabled:text-ui-fg-disabled disabled:placeholder:text-ui-fg-disabled file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:text-ui-fg-base",
        className
      )}
      {...props}
    />
  )
}

function PasswordInput({ disabled, ...props }: Omit<React.ComponentProps<typeof MedusaInput>, "type">) {
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <MedusaInput {...props} data-slot="password-input" type="password" disabled={disabled} />
    </fieldset>
  )
}

export { Input, PasswordInput }
