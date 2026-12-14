import type { ComponentProps } from "react"
import { cn } from "tailwind-variants/merge"

type OtpInputProps = Omit<ComponentProps<"input">, "type" | "value" | "onChange" | "maxLength"> & {
  value: string
  length?: number
  onChange: (value: string) => void
}

/** A single accessible one-time-code field with a segmented appearance. */
export function OtpInput({ value, length = 6, onChange, className, disabled, ...props }: OtpInputProps) {
  const digits = value.slice(0, length)
  const activeIndex = Math.min(digits.length, length - 1)

  return (
    <div className={cn("group relative w-full max-w-fit", className)}>
      <div aria-hidden="true" className="pointer-events-none flex w-full gap-1 sm:gap-2">
        {Array.from({ length }, (_, index) => (
          <span key={index} className={cn(
            "flex h-8 w-8 min-w-0 items-center justify-center rounded-md bg-ui-bg-field text-ui-fg-base shadow-borders-base txt-compact-medium",
            index === activeIndex && !disabled && "group-focus-within:shadow-borders-focus",
            disabled && "bg-ui-bg-disabled text-ui-fg-disabled",
          )}>{digits[index] ?? ""}</span>
        ))}
      </div>
      <input
        {...props}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={length}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value.replace(/\s/g, "").slice(0, length))}
        className="absolute inset-0 h-full w-full cursor-text opacity-0 disabled:cursor-not-allowed"
      />
    </div>
  )
}
