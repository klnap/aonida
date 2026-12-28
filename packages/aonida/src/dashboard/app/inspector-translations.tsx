import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { i18n } from 'i18next'
import { builtInDashboardTranslations } from '../i18n/config.js'
import type { DashboardI18nResources, TranslationMessages } from '../i18n/types.js'

function declares(messages: TranslationMessages | undefined, key: string) {
  let value: TranslationMessages | string | undefined = messages
  for (const part of key.split('.')) {
    if (!value || typeof value === 'string' || !Object.hasOwn(value, part)) return false
    value = value[part]
  }
  return typeof value === 'string' && value.length > 0
}

export function inspectTranslation(instance: i18n, resources: DashboardI18nResources, key: string, language: string) {
  if (!/^[\w-]+(?:\.[\w-]+)*$/.test(key) || !Object.hasOwn(resources.languages, language)) return
  const options = { ns: 'dashboard', lng: language } as const
  if (!instance.exists(key, options)) return
  const { usedLng, exactUsedKey } = instance.t(key, { ...options, returnDetails: true })
  const sources: string[] = []
  if (usedLng === 'en' && declares(builtInDashboardTranslations.en, exactUsedKey)) sources.push('aonida')
  if (declares(resources.moduleTranslations[usedLng], exactUsedKey)) sources.push(exactUsedKey.split('.')[1]!)
  if (declares(resources.translations[usedLng], exactUsedKey)) sources.push('app')
  if (sources.length) return { requested: language, resolved: usedLng, key: exactUsedKey, sources }
}

export function InspectorTranslations({ resources }: { resources: DashboardI18nResources }) {
  const { t, i18n } = useTranslation('dashboard')
  const [key, setKey] = useState('publishing.publish')
  const [notice, setNotice] = useState('')
  const languages = [i18n.language, ...Object.keys(resources.languages).filter(code => code !== i18n.language)]
  const results = languages.map(code => inspectTranslation(i18n, resources, key, code))
  return <details>
    <summary>{t('extensionInspector.translations')}</summary>
    <input aria-label={t('extensionInspector.messageKey')} value={key} onChange={event => {
      setKey(event.target.value)
      setNotice('')
    }} />
    <button type="button" disabled={!results.some(Boolean)} onClick={async () => {
      try { await navigator.clipboard.writeText(key); setNotice(t('extensionInspector.copied')) }
      catch { setNotice(t('extensionInspector.failed')) }
    }}>{t('extensionInspector.copyKey')}</button>
    <span role="status">{notice}</span>
    {results.map((result, index) => <p key={languages[index]}>
      {languages[index]} → {result
        ? [result.resolved, result.key, result.sources.join(' → ')].join(' · ')
        : t('extensionInspector.missing')}
    </p>)}
  </details>
}
