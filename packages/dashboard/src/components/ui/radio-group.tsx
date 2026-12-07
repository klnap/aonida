import * as React from 'react'
import { Radio as RadioPrimitive } from '@base-ui/react/radio'
import { RadioGroup as RadioGroupPrimitive } from '@base-ui/react/radio-group'
import { cn } from 'cn'

type RadioGroupProps<Value extends string = string> = Omit<React.ComponentProps<typeof RadioGroupPrimitive>, 'value' | 'defaultValue' | 'onValueChange'> & {
  value?: Value | undefined
  defaultValue?: Value | undefined
  onValueChange?: ((value: Value) => void) | undefined
}

function RadioGroupRoot<Value extends string = string>({ className, onValueChange, ...props }: RadioGroupProps<Value>) {
  return <RadioGroupPrimitive className={cn('grid gap-2', className)} {...props} onValueChange={value => onValueChange?.(value as Value)} />
}

const RadioGroup = Object.assign(RadioGroupRoot, {
  Item: function RadioGroupItem({ className, ...props }: React.ComponentProps<typeof RadioPrimitive.Root>) {
    return <RadioPrimitive.Root className={cn(
      'peer grid size-4 shrink-0 place-items-center rounded-full border border-input bg-background text-primary outline-none transition-colors',
      'focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50 data-checked:border-primary',
      className,
    )} {...props}>
      <RadioPrimitive.Indicator className="grid place-items-center">
        <span className="size-2 rounded-full bg-current" />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  },
})

export { RadioGroup }
