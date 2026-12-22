import { useQuery } from '@tanstack/react-query'
import { useDeferredValue, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/ui/button.js'
import { Text } from '../../components/ui/typography.js'
import { useBootstrap, useDashboardClient } from '../../api/dashboard-queries.js'
import { glossaryAdvice } from './glossary.js'

interface Props {
  documentId: string
  version: number | undefined
  model: string
  field: string
  sourceLocale: string
  locale: string
  source: unknown
  target: unknown
  apply?: ((term: string) => void) | undefined
}

export function GlossaryHints(props: Props) {
  const { t } = useTranslation('dashboard')
  const [open, setOpen] = useState(false)
  const bootstrap = useBootstrap().data
  const glossary = bootstrap?.models.find(model => model.id === 'translationGlossary')
  const locales = glossary?.effectiveLocales ?? bootstrap?.locales
  if (!glossary || glossary.access?.read === false || !locales?.includes(props.locale) ||
    !locales.includes(props.sourceLocale) || props.sourceLocale === props.locale ||
    !['title', 'sourceLocale', 'preferred', 'modelScope', 'fieldScope', 'caseSensitive', 'doNotTranslate'].every(name =>
      glossary.fields.some(field => field.name === name))) return null
  return <div className="my-1 txt-small">
    <Button size="sm" type="button" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
      {t('localization.glossary.title')}
    </Button>
    {open && <Advice key={props.locale + props.sourceLocale} {...props} scope={JSON.stringify([bootstrap?.workspaceIdentity, bootstrap?.accessScope])} />}
  </div>
}

function Advice(props: Props & { scope: string | undefined }) {
  const { t } = useTranslation('dashboard')
  const client = useDashboardClient()
  const [copied, setCopied] = useState('')
  const target = useDeferredValue(props.target)
  const result = useQuery({
    queryKey: ['dashboard', 'collection', 'translationGlossary', 'advice', props.scope, props.model, props.documentId,
      props.version, props.sourceLocale, props.locale],
    queryFn: ({ signal }) => client.glossaryMatches(props.model, props.documentId, props.sourceLocale, props.locale, signal),
    refetchOnWindowFocus: true, retry: false, staleTime: 5000, gcTime: 30000,
  })
  if (result.isError) return <Text role="alert">{t('localization.glossary.unavailable')}</Text>
  if (!result.data || result.isFetching) return <Text role="status">{t('localization.glossary.loading')}</Text>
  const advice = glossaryAdvice(result.data.results, { ...props, target })
  return <div className="space-y-2 rounded-md border border-ui-border-base p-3">
    <Text size="small">{t('localization.glossary.scope', { source: props.sourceLocale, target: props.locale })}</Text>
    {!advice.length && <Text size="small">{t('localization.glossary.empty')}</Text>}
    {advice.map(entry => <div key={entry.id} className="space-y-1 wrap-anywhere">
      <strong>{entry.title} → {entry.preferred || '—'}</strong>
      {entry.protectedName && <Text size="small">{t('localization.glossary.keep')}</Text>}
      {[entry.context, entry.notes].filter(Boolean).map((value, i) => <Text key={i} size="small">{value}</Text>)}
      {!!entry.alternatives.length && <Text size="small">{t('localization.glossary.alternatives', { terms: entry.alternatives.join(', ') })}</Text>}
      {!!entry.discouraged.length && <Text size="small">{t('localization.glossary.avoid', { terms: entry.discouraged.join(', ') })}</Text>}
      {entry.warning && <Text size="small" className="text-ui-fg-subtle">{entry.warning === 'protected'
        ? t('localization.glossary.protected') : entry.warning === 'missing' ? t('localization.glossary.missing') : t('localization.glossary.discouraged')}</Text>}
      {entry.preferred && (props.apply && !props.target
        ? <Button size="sm" variant="secondary" type="button" onClick={() => props.apply?.(entry.preferred)}>{t('localization.glossary.apply')}</Button>
        : <Button size="sm" variant="secondary" type="button" onClick={async () => {
          try { await navigator.clipboard.writeText(entry.preferred); setCopied(entry.id) }
          catch { setCopied('error') }
        }}>{copied === entry.id ? t('localization.glossary.copied') : t('localization.glossary.copy')}</Button>)}
    </div>)}
    {copied === 'error' && <Text role="alert">{t('localization.glossary.copyError')}</Text>}
    {result.data.truncated && <Text role="status">{t('localization.glossary.truncated')}</Text>}
    <Button size="sm" type="button" variant="secondary" onClick={() => void result.refetch()}>{t('localization.glossary.refresh')}</Button>
  </div>
}
