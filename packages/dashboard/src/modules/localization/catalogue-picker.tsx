import { useId } from 'react'
import { Combobox } from '../../components/ui/combobox.js'
import { Field, FieldLabel } from '../../components/ui/field.js'
import { LocaleFlag } from '../../components/locale-flag.js'
import { searchKey } from './locale-catalogue.js'

export type CatalogueOption = {
  id: string
  label: string
  flag: string | null
  code?: string
  native?: string
  alwaysVisible?: boolean
}

export function CataloguePicker({ label, optional, searchLabel, empty, options, selected, placeholder, disabled, onPick, onOpen, focusAfterPick }: {
  label: string
  optional?: boolean
  searchLabel: string
  empty: string
  options: readonly CatalogueOption[]
  selected: CatalogueOption | null
  placeholder?: string
  disabled: boolean
  onPick(option: CatalogueOption): void
  onOpen?(): void
  focusAfterPick?(): HTMLElement | undefined
}) {
  const id = useId()
  return <Field className="gap-1">
    <FieldLabel id={`${id}-label`} htmlFor={id} optional={optional}>{label}</FieldLabel>
    <Combobox.Root<CatalogueOption> items={options} value={selected} disabled={disabled}
      itemToStringLabel={option => option.label} itemToStringValue={option => option.id}
      isItemEqualToValue={(option, value) => option.id === value.id}
      filter={(option, query) => {
        if (option.alwaysVisible) return true
        const terms = searchKey(query).trim().split(/\s+/)
        const text = searchKey([option.label, option.native, option.code].filter(Boolean).join(' '))
        return terms.every(term => text.includes(term))
      }}
      onOpenChange={open => { if (open) onOpen?.() }}
      onValueChange={option => { if (option) onPick(option) }}>
      <Combobox.Trigger id={id} type="button" aria-labelledby={`${id}-label ${id}-choice`}>
        <span id={`${id}-choice`} className="flex min-w-0 items-center gap-2">
          {selected && <LocaleFlag flag={selected.flag} size={18} />}
          <span className={selected ? 'truncate' : 'truncate text-muted-foreground'}>{selected?.label ?? placeholder}</span>
        </span>
      </Combobox.Trigger>
      <Combobox.Content finalFocus={() => focusAfterPick?.() ?? true}>
        <Combobox.Input aria-label={searchLabel} placeholder={searchLabel} />
        <Combobox.Empty>{empty}</Combobox.Empty>
        <Combobox.List>
          <Combobox.Collection>{(option: CatalogueOption) => <Combobox.Item key={option.id} value={option}>
            <LocaleFlag flag={option.flag} size={18} />
            <span className="grid min-w-0 flex-1">
              <span className="wrap-anywhere">{option.label}</span>
              {option.native && <span className="text-xs text-muted-foreground wrap-anywhere">{option.native}</span>}
            </span>
            {option.code && <span className="shrink-0 text-xs text-muted-foreground">{option.code}</span>}
          </Combobox.Item>}</Combobox.Collection>
        </Combobox.List>
      </Combobox.Content>
    </Combobox.Root>
  </Field>
}
