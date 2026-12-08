import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Input } from '../../components/ui/input.js'
import { Field, FieldDescription, FieldError, FieldLabel } from '../../components/ui/field.js'
import { Text } from '../../components/ui/typography.js'
import { localeName } from '../../components/locale-label.js'
import { CataloguePicker } from './catalogue-picker.js'
import type { CatalogueOption } from './catalogue-picker.js'
import { localeIdentityKey, searchKey, suggestLocaleFlag, validLocaleCode } from './locale-catalogue.js'

function describeLocale(code: string, language: string): CatalogueOption {
  const label = localeName(code, undefined, language)
  const native = localeName(code)
  return {
    id: code, label, code, flag: suggestLocaleFlag(code),
    ...(searchKey(native) === searchKey(label) ? {} : { native }),
  }
}

export function LocalePicker({ code, onChange, disabled = false, registered = [], error, preset, children }: {
  code: string
  onChange(code: string): void
  disabled?: boolean
  registered?: readonly string[]
  error?: string | undefined
  preset?: { selection: string | null; onSelect(code: string): void }
  children?: ReactNode
}) {
  const { t, i18n } = useTranslation('dashboard')
  const codeId = useId()
  const codeInput = useRef<HTMLInputElement>(null)
  const customFocus = useRef(false)
  const [requested, setRequested] = useState(false)
  const [codes, setCodes] = useState<readonly string[]>([])
  const [loadFailed, setLoadFailed] = useState(false)
  useEffect(() => {
    if (!requested) return
    let active = true
    void import('./locale-presets.js').then(
      module => { if (active) setCodes(module.default) },
      () => { if (active) setLoadFailed(true) },
    )
    return () => { active = false }
  }, [requested])

  const language = i18n.language
  const sorted = useMemo(() => {
    const collator = new Intl.Collator(language)
    return codes.map(value => describeLocale(value, language))
      .sort((left, right) => collator.compare(left.label, right.label) || collator.compare(left.id, right.id))
  }, [codes, language])
  const registeredCodes = new Set(registered.map(localeIdentityKey))
  const custom = { id: '', label: t('settings.locales.customLocale'), flag: null, alwaysVisible: true }
  const options = [custom, ...sorted.filter(option => !registeredCodes.has(localeIdentityKey(option.id)))]
  const canonical = validLocaleCode(code)
  const selectedCode = preset ? preset.selection : canonical
  const selected = selectedCode === null ? null
    : options.find(option => option.id === selectedCode) ?? (selectedCode ? describeLocale(selectedCode, language) : custom)
  const codeError = error ?? (code.trim() && !canonical ? t('settings.locales.invalidCode') : undefined)

  return <div className="grid gap-5">
    <CataloguePicker label={t('settings.locales.language')} searchLabel={t('settings.locales.searchPlaceholder')}
      empty={t('settings.locales.noSuggestions')} selected={selected} options={options} disabled={disabled}
      placeholder={t('settings.locales.chooseLanguage', { defaultValue: 'Choose a language' })}
      onOpen={() => { customFocus.current = false; setRequested(true) }}
      onPick={option => {
        customFocus.current = option.id === ''
        if (preset) preset.onSelect(option.id)
        else onChange(option.id)
      }}
      focusAfterPick={() => customFocus.current ? codeInput.current ?? undefined : undefined} />
    {loadFailed && <Text size="xsmall" role="status" className="text-muted-foreground">{t('settings.locales.presetUnavailable')}</Text>}
    {preset?.selection !== null && <div className={preset ? 'grid gap-5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150 motion-safe:ease-out' : undefined}>
      <Field data-invalid={Boolean(codeError)} className="gap-1">
        <FieldLabel htmlFor={codeId}>{t('settings.locales.code')}</FieldLabel>
        <Input id={codeId} ref={codeInput} value={code} disabled={disabled} maxLength={128} dir="ltr"
          autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={event => onChange(event.target.value)}
          placeholder={t('settings.locales.codePlaceholder')} aria-invalid={Boolean(codeError)}
          aria-describedby={codeError ? `${codeId}-help ${codeId}-error` : `${codeId}-help`} />
        <FieldDescription id={`${codeId}-help`}>{t('settings.locales.codeHelp')}</FieldDescription>
        {codeError && <FieldError id={`${codeId}-error`}>{codeError}</FieldError>}
      </Field>
      {children}
    </div>}
  </div>
}
