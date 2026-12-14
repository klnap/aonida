import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { localeFlagCodes } from 'aonida/dashboard/components/locale-flag.js'
import { CataloguePicker } from './catalogue-picker.js'

export function FlagPicker({ flag, disabled = false, label, onChange }: {
  flag: string | null; disabled?: boolean; onChange(flag: string | null): void
  label?: string
}) {
  const { t, i18n } = useTranslation('dashboard')
  const language = i18n.language
  const noFlag = { id: '', flag: null, label: t('settings.locales.noFlag') }
  const countries = useMemo(() => {
    const names = new Intl.DisplayNames(language, { type: 'region' })
    const collator = new Intl.Collator(language)
    return localeFlagCodes.map(code => ({ id: code, flag: code, code, label: names.of(code) ?? code }))
      .sort((left, right) => collator.compare(left.label, right.label))
  }, [language])
  const selected = flag ? countries.find(country => country.id === flag.toUpperCase()) ?? { id: flag, label: flag, flag } : noFlag
  return <CataloguePicker label={label ?? t('settings.locales.flag')} optional searchLabel={t('settings.locales.searchFlags')}
    empty={t('settings.locales.noFlags')} options={[noFlag, ...countries]} selected={selected} disabled={disabled}
    onPick={option => onChange(option.flag)} />
}
