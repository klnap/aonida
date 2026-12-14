import { useTranslation } from 'react-i18next'
import { contentIconName, iconCatalog } from '../../assets/content-icons.js'
import { Button } from '../../components/ui/button.js'
import { Combobox } from '../../components/ui/combobox.js'
import type { DashboardField } from 'aonida/contracts/dashboard'

export function IconFieldControl({ field, disabled, value, inputProps, inputRef, onChange, onBlur }: {
  field: DashboardField
  disabled: boolean
  value: unknown
  inputProps: { id: string; 'aria-invalid': boolean | undefined; 'aria-required': boolean | undefined; 'aria-describedby': string | undefined }
  inputRef: (element: HTMLElement | null) => void
  onChange(value: string | null): void
  onBlur(): void
}) {
  const { t } = useTranslation('dashboard')
  const names = Object.keys(iconCatalog)
  const selected = typeof value === 'string' ? value : ''
  const catalogName = contentIconName(selected)
  const Glyph = Object.hasOwn(iconCatalog, catalogName) ? iconCatalog[catalogName as keyof typeof iconCatalog] : undefined
  return <div className="flex min-w-0 items-center gap-2">
    <Combobox.Root items={names} value={names.includes(catalogName) ? catalogName : null} disabled={disabled}
      itemToStringLabel={name => name} itemToStringValue={name => name}
      filter={(name, query) => name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())}
      onValueChange={name => { if (name) onChange(name) }}>
      <Combobox.Trigger {...inputProps} data-editorial-control ref={inputRef} onBlur={onBlur}
        aria-labelledby={`${inputProps.id}-label ${inputProps.id}-selected`} className="min-w-0">
        <span id={`${inputProps.id}-selected`} className="flex min-w-0 items-center gap-2"><span className="shrink-0">{Glyph && <Glyph aria-hidden="true" />}</span><span className={selected ? 'truncate' : 'truncate text-ui-fg-subtle'}>{selected || t('editor.fields.selectPlaceholder')}</span></span>
      </Combobox.Trigger>
      <Combobox.Content><Combobox.Input aria-label={t('editor.fields.searchOptions')} />
        <Combobox.Empty>{t('editor.fields.noMatchingOptions')}</Combobox.Empty><Combobox.List>
          <Combobox.Collection>{name => { const Icon = iconCatalog[name as keyof typeof iconCatalog]; return <Combobox.Item key={name} value={name}><Icon aria-hidden="true" />{name}</Combobox.Item> }}</Combobox.Collection>
        </Combobox.List>
      </Combobox.Content>
    </Combobox.Root>
    {!field.required && <Button type="button" size="sm" variant="ghost" disabled={disabled || !selected} onClick={() => onChange(null)}>{t('editor.fields.clearDate')}</Button>}
  </div>
}
