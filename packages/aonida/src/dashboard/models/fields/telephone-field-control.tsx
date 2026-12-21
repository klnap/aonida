import { useId, useMemo, useState } from 'react'
import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { parseTelephone } from '../../../contracts/dashboard/telephone.js'
import { Combobox } from '../../components/ui/combobox.js'
import { Input } from '../../components/ui/input.js'
import type { DashboardField } from '../../../contracts/dashboard/types.js'
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/max'

type Props = {
  field: DashboardField
  disabled: boolean
  value: string
  inputProps: Omit<ComponentProps<typeof Input>, 'value' | 'onChange' | 'onBlur' | 'disabled'>
  inputRef: (element: HTMLInputElement | null) => void
  onBlur: () => void
  onChange: (value: string | null) => void
}
type Country = { code: CountryCode; label: string; dial: string; name: string }
const flags = (code: CountryCode) => String.fromCodePoint(...[...code].map(character => 127397 + character.charCodeAt(0)))

export function TelephoneFieldControl({ field, disabled, value, inputProps, inputRef, onBlur, onChange }: Props) {
  const errorId = useId()
  const { t, i18n } = useTranslation('dashboard')
  const options = field.telephone ?? {}
  const presentation = field.admin ?? {}
  const countries = useMemo<Country[]>(() => {
    const displayNames = new Intl.DisplayNames(i18n.resolvedLanguage, { type: 'region' })
    const preferred = presentation.preferredCountries ?? []
    const rank = (code: CountryCode) => preferred.includes(code) ? preferred.indexOf(code) : preferred.length
    const supported = options.countries ?? getCountries()
    return supported.map(code => ({ code, label: `${presentation.showFlags ? flags(code) + ' ' : ''}${displayNames.of(code) ?? code} (+${getCountryCallingCode(code)})`,
      dial: '+' + getCountryCallingCode(code), name: displayNames.of(code) ?? code }))
      .sort((a, b) => rank(a.code) - rank(b.code) || a.name.localeCompare(b.name, i18n.resolvedLanguage))
  }, [options.countries, presentation.showFlags, presentation.preferredCountries, i18n.resolvedLanguage])
  const [country, setCountry] = useState(options.defaultCountry)
  const [draft, setDraft] = useState<{ raw: string; emitted: string }>()
  const editing = draft?.emitted === value ? draft : undefined
  const parsed = value && value.length <= 250 ? parsePhoneNumberFromString(value, { extract: false }) : undefined
  const active = countries.find(item => item.code === (editing ? country : parsed?.country ?? country)) ?? null
  const formatted = parsed?.isValid() && (!parsed.ext || options.extension)
    ? presentation.format === 'national' && parsed.country ? parsed.formatNational() : parsed.formatInternational()
    : value
  const invalid = Boolean(value && !parseTelephone(value, options, parsePhoneNumberFromString))
  function edit(raw: string, code?: CountryCode) {
    const canonical = parseTelephone(raw, { ...options, ...(code && { defaultCountry: code }) }, parsePhoneNumberFromString)
    const emitted = canonical ?? raw
    setDraft({ raw, emitted })
    if (canonical) setCountry(parsePhoneNumberFromString(canonical, { extract: false })?.country)
    onChange(emitted || null)
  }
  return <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(10rem,0.42fr)_minmax(0,1fr)]">
    <Combobox.Root items={countries} itemToStringLabel={item => item.label} itemToStringValue={item => item.code}
      value={active} disabled={disabled} onValueChange={item => {
        if (!item) return
        setCountry(item.code)
        const raw = editing?.raw ?? (parsed?.isValid() ? parsed.formatNational() : value)
        if (raw) edit(raw, item.code)
      }}>
      <Combobox.Trigger aria-label={t('editor.fields.telephoneCountry')} data-editorial-control>
        <span className="truncate">{active?.label ?? t('editor.fields.telephoneCountry')}</span>
      </Combobox.Trigger>
      <Combobox.Content><Combobox.Input aria-label={t('editor.fields.searchTelephoneCountries')} /><Combobox.Empty>{t('editor.fields.noTelephoneCountries')}</Combobox.Empty>
        <Combobox.List><Combobox.Collection>{item => <Combobox.Item key={item.code} value={item}>{item.label}</Combobox.Item>}</Combobox.Collection></Combobox.List>
      </Combobox.Content>
    </Combobox.Root>
    <Input {...inputProps} ref={inputRef} onBlur={() => { setDraft(undefined); onBlur() }} type="tel" inputMode="tel" autoComplete="tel" disabled={disabled}
      aria-invalid={invalid || inputProps['aria-invalid']} aria-describedby={[inputProps['aria-describedby'], invalid && errorId].filter(Boolean).join(' ') || undefined}
      value={editing?.raw ?? formatted} onChange={event => edit(event.target.value, active?.code)} />
    {invalid && <span id={errorId} className="text-sm text-ui-fg-error sm:col-span-2">{t('editor.fields.invalidTelephone')}</span>}
  </div>
}
