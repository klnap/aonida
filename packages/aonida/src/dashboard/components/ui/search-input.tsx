import { Icon } from './icon.js'
import type { ComponentProps, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from 'tailwind-variants/merge'
import { icons } from '../icons.js'
import { InputGroup, InputGroupAddon, InputGroupInput } from './input-group.js'

// Keep the same field geometry when a combobox or command menu owns the input.
export function SearchField({ className, children }: {
  className?: string | undefined
  children(placeholder: string): ReactNode
}) {
  const { t } = useTranslation('dashboard')
  return <InputGroup className={cn('[&>input]:h-full', className)}>
    <InputGroupAddon className="px-0 ps-2 text-ui-fg-muted"><Icon icon={icons.navigation.search} /></InputGroupAddon>
    {children(t('common.actions.search'))}
  </InputGroup>
}

export function SearchInput({ className, ...props }: Omit<ComponentProps<typeof InputGroupInput>, 'type' | 'placeholder'>) {
  return <SearchField className={className}>
    {placeholder => <InputGroupInput {...props} type="search" placeholder={placeholder} />}
  </SearchField>
}
