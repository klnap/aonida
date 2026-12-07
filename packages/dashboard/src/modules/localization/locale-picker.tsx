import { Button } from '../../components/ui/button.js'
import { Input } from '../../components/ui/input.js'
import { Label } from '../../components/ui/label.js'
import { Text } from '../../components/ui/typography.js'
import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

const languageChoices = [
  'ar', 'bg', 'cs', 'da', 'de', 'el', 'en', 'en-GB', 'en-US', 'es', 'fi', 'fr', 'he', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'ko', 'lt', 'lv', 'nl', 'no', 'pl', 'pt', 'pt-BR', 'ro', 'ru', 'sk', 'sl', 'sr', 'sv', 'th', 'tr', 'uk', 'vi', 'zh-Hans', 'zh-Hant',
] as const

export function localeIdentityKey(value: string): string {
  const trimmed = value.trim()
  try { return (Intl.getCanonicalLocales(trimmed)[0] ?? trimmed).toLowerCase() }
  catch { return trimmed.toLowerCase() }
}

export function suggestedLocaleCode(registered: readonly string[]): string {
  const existing = new Set(registered.map(localeIdentityKey))
  return languageChoices.find(value => !existing.has(localeIdentityKey(value))) ?? 'en'
}

export function LocalePicker({ code, onChange, disabled = false, registered = [] }: { code: string; onChange(code: string): void; disabled?: boolean; registered?: readonly string[] }) {
  const { t } = useTranslation('dashboard')
  const searchId = useId()
  const codeId = useId()
  const [search, setSearch] = useState('')
  const labels = useMemo(() => new Intl.DisplayNames(['en'], { type: 'language' }), [])
  const options = languageChoices.map(value => ({ value, label: labels.of(value) ?? value }))
  const registeredCodes = new Set(registered.map(localeIdentityKey))
  const query = search.trim().toLocaleLowerCase()
  const visible = options.filter(option => !query || `${option.label} ${option.value}`.toLocaleLowerCase().includes(query)).slice(0, 10)
  return <div className="grid gap-2">
    <div className="grid gap-1"><Label htmlFor={searchId}>{t('settings.locales.searchLanguages')}</Label>
      <Input id={searchId} value={search} disabled={disabled} onChange={event => setSearch(event.target.value)} placeholder={t('settings.locales.searchPlaceholder')} autoComplete="off" />
    </div>
    <div className="max-h-44 overflow-auto rounded-md border border-border" role="group" aria-label={t('settings.locales.suggestions')}>
      {visible.length ? visible.map(option => {
        const alreadyRegistered = registeredCodes.has(localeIdentityKey(option.value))
        return <Button key={option.value} type="button" variant={code === option.value ? 'default' : 'ghost'} className="flex w-full justify-start rounded-none" disabled={disabled || alreadyRegistered} aria-pressed={code === option.value} onClick={() => onChange(option.value)}>
          {option.label} <span className="ms-2 text-muted-foreground">{option.value}{alreadyRegistered ? ` · ${t('settings.locales.alreadyRegisteredShort')}` : ''}</span>
        </Button>
      }) : <Text size="small" className="block p-3 text-muted-foreground">{t('settings.locales.noSuggestions')}</Text>}
    </div>
    <div className="grid gap-1"><Label htmlFor={codeId}>{t('settings.locales.code')}</Label>
      <Input id={codeId} value={code} disabled={disabled} maxLength={128} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={event => onChange(event.target.value)} placeholder={t('settings.locales.codePlaceholder')} />
    </div>
    <Text size="xsmall" className="text-muted-foreground">{t('settings.locales.bcp47Help')}</Text>
  </div>
}
