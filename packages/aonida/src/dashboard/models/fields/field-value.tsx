import { Suspense, useContext } from 'react'
import type { ReactNode } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import type { DashboardBootstrap, DashboardField } from 'aonida/contracts/dashboard'
import { useDashboardClient } from '../../api/dashboard-queries.js'
import { displayValue, formatDate, humanize, isRecord } from '../../components/dashboard-format.js'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { Icon } from '../../components/ui/icon.js'
import { Text } from '../../components/ui/typography.js'
import { useModelContributions } from '../../extensions/model-contributions.js'
import { SharedFieldIndicator } from '../components/editorial-components.js'
import { RelatedDocuments } from './relationship-picker.js'

function ReadOnlyRelationships({ field, value, locale }: { field: DashboardField; value: unknown; locale?: string | undefined }) {
  const { t, i18n } = useTranslation('dashboard')
  const editorial = useContext(RelatedDocuments)
  const ids = (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === 'string')
  if (!editorial || !field.relationTo || !ids.length) return formatField(field, value, t, i18n.language)
  const model = field.relationTo
  return <div className="flex flex-wrap gap-2">{ids.map(id => <Button key={id} type="button" size="sm" variant="secondary"
    onClick={event => editorial.open({ kind: 'peek', id, model, locale, opener: event.currentTarget })}><Icon icon={icons.action.preview} />{t('common.actions.peek')}<code>{id}</code></Button>)}</div>
}

export function FieldValue({ field, value, locale, metadata }: { field: DashboardField; value: unknown; locale?: string | undefined; metadata?: DashboardBootstrap['localeMetadata'] }): ReactNode {
  const { RichTextReadOnly } = useModelContributions('content')
  const { AssetUsagePreview, asUsage } = useModelContributions('media')
  const { t, i18n } = useTranslation('dashboard')
  const client = useDashboardClient()
  const label = <div className="flex min-w-0 items-center gap-2">
    <span className="min-w-0 wrap-anywhere text-sm">{field.label ?? humanize(field.name)}</span>
    {!field.localized && <SharedFieldIndicator />}
  </div>
  const description = field.description && <Text size="xsmall" className="text-ui-fg-subtle">{field.description}</Text>

  if (field.type === 'group') return <div className="grid gap-1 border-b border-ui-border-base py-3 last:border-b-0">
    {label}
    {description}
    <div className="min-w-0 border-s border-ui-border-base ps-3">
      {field.fields?.map(child => <FieldValue key={child.path} field={child} value={isRecord(value) ? value[child.name] : undefined} locale={locale} metadata={metadata} />)}
    </div>
  </div>
  if (field.type === 'array' || field.type === 'blocks') {
    const items = Array.isArray(value) ? value : []
    return <div className="grid min-w-0 gap-1 border-b border-ui-border-base py-3 last:border-b-0">
      {label}
      {description}
      {items.length > 0 ? <ol className="grid min-w-0 gap-2 border-s border-ui-border-base ps-3">
        {items.map((item, index) => {
          const record = isRecord(item) ? item : undefined
          const block = field.type === 'blocks' && record ? field.blocks?.find(candidate => candidate.id === record.type) : undefined
          const title = field.type === 'blocks'
            ? block?.label ?? (typeof record?.type === 'string' ? humanize(record.type) : t('editor.document.unlabeledBlock'))
            : t('editor.fields.array.itemNumber', { number: index + 1 })
          return <li key={typeof record?.id === 'string' ? record.id : index} className="min-w-0 border-b border-ui-border-base py-2 last:border-b-0">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <Text size="xsmall" className="wrap-anywhere">{title}</Text>
              {typeof record?.id === 'string' && <code className="min-w-0 wrap-anywhere text-xs text-ui-fg-subtle">{record.id}</code>}
            </div>
            {(field.type === 'blocks' ? block?.fields : field.fields)?.map(child =>
              <FieldValue key={child.path} field={child} value={record?.[child.name]} locale={locale} metadata={metadata} />)}
          </li>
        })}
      </ol> : <Text size="small" className="text-ui-fg-subtle">{t('editor.document.noItems')}</Text>}
    </div>
  }

  const usage = field.type === 'assetUsage' ? asUsage(value) : undefined
  return <div className="grid min-w-0 gap-1 border-b border-ui-border-base py-3 last:border-b-0">
    {label}
    {description}
    <div lang={field.localized ? locale : undefined} dir={field.localized && locale ? metadata?.[locale]?.direction : undefined} className="mt-1 min-w-0 wrap-anywhere text-ui-fg-base">
      {usage ? <AssetUsagePreview usage={usage} client={client} />
        : field.type === 'richText' && value !== undefined && value !== null
          ? <Suspense fallback={<span className="text-ui-fg-subtle">{t('editor.fields.loadingRichTextView')}</span>}>
            <RichTextReadOnly client={client} content={value} {...(field.richTextFeatures ? { featureNames: field.richTextFeatures } : {})} />
          </Suspense>
          : field.type === 'relationship' ? <ReadOnlyRelationships field={field} value={value} locale={locale} />
            : formatField(field, value, t, i18n.language)}
    </div>
  </div>
}

function formatField(field: DashboardField, value: unknown, t: TFunction<'dashboard'>, language: string): ReactNode {
  if (value === undefined || value === null) return <span className="text-ui-fg-subtle">—</span>
  if (field.type === 'checkbox') return <span className="inline-flex items-center gap-1">{value === true ? <><Icon icon={icons.control.selected} />{t('editor.fields.booleanYes')}</> : <><Icon icon={icons.control.close} />{t('editor.fields.booleanNo')}</>}</span>
  if (field.type === 'relationship') return Array.isArray(value) ? <span className="flex flex-wrap gap-1 [&>code]:rounded-sm [&>code]:bg-ui-bg-subtle [&>code]:px-1">{value.map(item => <code key={String(item)}>{String(item)}</code>)}</span> : <code className="font-mono text-xs">{String(value)}</code>
  if (field.type === 'json' || field.type === 'mediaFraming') return <pre className="max-h-64 overflow-auto rounded-md border border-ui-border-base bg-ui-bg-subtle p-2.5 font-mono text-xs">{JSON.stringify(value, null, 2)}</pre>
  if (field.type === 'textarea') return <p className="whitespace-pre-wrap">{String(value)}</p>
  if (field.type === 'select') return field.options?.find(option => option.value === value)?.label ?? String(value)
  if (field.type === 'date' || field.type === 'datetime') return formatDate(String(value), language)
  return displayValue(value, t)
}
