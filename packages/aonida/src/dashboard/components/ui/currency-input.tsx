import { useMemo, useId } from "react"
import type { ComponentProps } from "react"
import { useTranslation } from "react-i18next"
import { cn } from "tailwind-variants/merge"
import { InputGroup, InputGroupAddon, InputGroupInput } from "./input-group.js"

type CurrencyInputProps = Omit<ComponentProps<"input">, "type" | "size"> & {
  code: string
  size?: "base" | "small"
}

export function CurrencyInput({ code, size = "base", className, step = "any", "aria-describedby": describedBy, ...props }: CurrencyInputProps) {
  const { i18n } = useTranslation("dashboard")
  const currencyId = useId()
  const currency = code.toUpperCase()
  const language = i18n.resolvedLanguage
  const symbol = useMemo(() => new Intl.NumberFormat(language, { style: "currency", currency, currencyDisplay: "narrowSymbol" })
    .formatToParts(0).find(part => part.type === "currency")?.value ?? currency, [currency, language])
  const addon = "h-full min-w-8 px-2 text-[13px] leading-5 font-normal group-has-disabled/input-group:text-ui-fg-disabled"

  return <InputGroup className={cn(size === "small" && "h-7", className)} dir="ltr">
    <InputGroupAddon align="inline-start" className={cn(addon, "border-e border-ui-border-base")}>
      <span id={currencyId}>{currency}</span>
    </InputGroupAddon>
    <InputGroupInput {...props} type="number" inputMode="decimal" step={step} lang={props.lang ?? language}
      aria-describedby={describedBy ? `${currencyId} ${describedBy}` : currencyId}
      className="h-full [appearance:textfield] text-end tabular-nums [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
    <InputGroupAddon align="inline-end" aria-hidden="true" className={cn(addon, "border-s border-ui-border-base")}>
      {symbol}
    </InputGroupAddon>
  </InputGroup>
}
