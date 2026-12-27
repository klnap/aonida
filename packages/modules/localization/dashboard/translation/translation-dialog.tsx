import { useAppForm, useField } from 'aonida/dashboard/models/form-hooks.js'
import { useEditorInstance } from 'aonida/dashboard/models/editor-form.js'
import { Icon, Button, Label, Checkbox, Select, Heading, Text, FocusModal } from 'aonida/ui'
import { icons } from 'aonida/dashboard/components/icons.js'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TranslationSuggestion } from '@aonida/modules/browser'
import type { LocalizationWorkspace } from '@aonida/modules/browser'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import { message as uiMessage } from 'aonida/dashboard/i18n/errors.js'
import { LocaleLabel, localeName } from 'aonida/dashboard/components/locale-label.js'
import { useBootstrap } from 'aonida/dashboard/api/dashboard-queries.js'
import { useDashboardToast } from 'aonida/dashboard/components/dashboard-toast.js'
import type { DashboardBootstrap, DashboardField, DashboardModel } from 'aonida/contracts/dashboard'

/** Visible text of a value, for review only. Never rendered as markup. */
function previewText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(previewText).filter(Boolean).join('\n')
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    return Object.entries(record).filter(([key]) => key !== 'id' && key !== 'type' && key !== 'attrs' && key !== 'marks').map(([, child]) => previewText(child)).filter(Boolean).join(' ')
  }
  return ''
}

/**
 * Document-level translation. It requests a suggestion for saved content, lets the editor choose fields, and
 * applies the choice to unsaved form state only. Saving and publication remain the editor's separate actions.
 */
export function TranslateDocumentControl({ translationRequest, workspace, model, client, metadata, singleLocale, readOnly, prepareValue, excludedTarget, preferredSource, fieldRequest }: {
  translationRequest?: number | undefined
  workspace: LocalizationWorkspace
  model: DashboardModel
  client: DashboardClient
  metadata: DashboardBootstrap['localeMetadata'] | undefined
  singleLocale: string | undefined
  excludedTarget?: string
  preferredSource?: string
  fieldRequest?: { readonly id: number; readonly field: string; readonly sourceLocale: string; readonly targetLocale: string } | undefined
  readOnly: boolean
  prepareValue: (field: DashboardField, value: unknown) => Promise<unknown>
}) {
  const { t } = useTranslation('dashboard')
  const form = useEditorInstance()
  const toast = useDashboardToast()
  const available = useBootstrap().data?.translationAvailable === true
  const started = workspace.locales.filter(variant => variant.values !== null).map(variant => variant.locale)
  const eligible = model.fields.filter(field => field.localized && field.admin?.translate !== false && !field.unique && field.name !== 'slug' && field.type !== 'select' &&
    (['text', 'textarea', 'richText', 'group', 'array', 'blocks', 'table'].includes(field.type) || field.dataType === 'string' && field.admin?.translate === true))
  const [open, setOpen] = useState(false)
  const sourceLocale = preferredSource && started.includes(preferredSource) ? preferredSource : started[0]
  const firstTarget = workspace.locales.find(variant => variant.locale !== sourceLocale && variant.locale !== excludedTarget)?.locale
  const options = useAppForm({ defaultValues: {
    source: '', replace: false,
    targets: new Set(singleLocale ? [singleLocale] : firstTarget ? [firstTarget] : []),
    requestedFields: new Set(eligible.map(field => field.name)),
    selected: new Set<string>(),
  } })
  const { state: { value: source }, handleChange: setSource } = useField({ form: options, name: 'source' })
  const { state: { value: replace }, handleChange: setReplace } = useField({ form: options, name: 'replace' })
  const { state: { value: targets }, handleChange: setTargets } = useField({ form: options, name: 'targets' })
  const { state: { value: requestedFields }, handleChange: setRequestedFields } = useField({ form: options, name: 'requestedFields' })
  const { state: { value: selected }, handleChange: setSelected } = useField({ form: options, name: 'selected' })
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<readonly { readonly locale: string; readonly suggestion?: TranslationSuggestion; readonly error?: string }[]>([])
  const request = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const effectiveTargets = [...targets].filter(locale => locale !== excludedTarget && locale !== source)
  const effectiveSource = source
    || (preferredSource && started.includes(preferredSource) ? preferredSource : undefined)
    || started[0]
    || ''
  const reset = () => { request.current++; controller.current?.abort(); controller.current = null; setResults([]); setSelected(new Set()); setBusy(false) }
  useEffect(() => {
    if (!fieldRequest) return
    reset()
    setSource(fieldRequest.sourceLocale)
    setTargets(new Set([fieldRequest.targetLocale]))
    setRequestedFields(new Set([fieldRequest.field]))
    setReplace(false)
    setOpen(true)
  }, [fieldRequest?.id])
  useEffect(() => {
    if (translationRequest) setOpen(true)
  }, [translationRequest])
  if (!available || readOnly || workspace.locales.length < 2) return null
  const close = () => { reset(); setOpen(false) }
  const outcomes = results.flatMap(result => result.suggestion ? result.suggestion.fields.filter(item => item.status === 'proposed').map(item => ({ locale: result.locale, suggestion: result.suggestion!, item })) : [])
  const selectionKey = (locale: string, field: string) => `${locale}:${field}`

  const run = async () => {
    if (!form.control.state.isDefaultValue) { toast.info(uiMessage('localization.translateSaveFirst')); return }
    if (requestedFields.size === 0 || effectiveTargets.length === 0) return
    const token = ++request.current
    const active = new AbortController()
    controller.current = active
    setBusy(true)
    setResults([])
    setSelected(new Set())
    const next: { locale: string; suggestion?: TranslationSuggestion; error?: string }[] = []
    for (const locale of effectiveTargets) {
      try {
        const suggestion = await client.translate(model.id, workspace.id, {
          mode: replace ? 'document' : 'missing', sourceLocale: effectiveSource, targetLocale: locale,
          fields: [...requestedFields], ...(replace ? { overwrite: true } : {}),
        }, active.signal)
        if (token !== request.current) return
        next.push({ locale, suggestion })
      } catch (error) {
        if (token !== request.current) return
        if (active.signal.aborted) break
        next.push({ locale, error: error instanceof Error ? error.message : t('errors.unexpected') })
      }
      setResults([...next])
    }
    if (token === request.current) {
      setResults(next)
      setSelected(new Set(next.flatMap(result => result.suggestion?.fields.filter(item => item.status === 'proposed').map(item => selectionKey(result.locale, item.field)) ?? [])))
      setBusy(false)
      controller.current = null
    }
  }

  const apply = async () => {
    if (!outcomes.length) return
    // A changed source invalidates the batch as a whole; no target values are partially applied.
    if (!form.control.state.isDefaultValue || results.some(({ locale, suggestion }) => !workspace.locales.some(variant => variant.locale === locale) ||
      suggestion && workspace.version !== undefined && suggestion.version !== undefined && suggestion.version !== workspace.version)) {
      toast.info(uiMessage('localization.translateStale')); reset(); return
    }
    let count = 0
    for (const { locale, suggestion, item } of outcomes) {
      const index = workspace.locales.findIndex(variant => variant.locale === locale)
      const field = model.fields.find(candidate => candidate.name === item.field)
      if (index < 0 || !field || !selected.has(selectionKey(locale, item.field))) continue
      const value = await prepareValue(field, suggestion.values[item.field])
      form.write(`translations.l${index}.${item.field}`, value)
      count++
    }
    if (count === 0) return
    toast.success(uiMessage('localization.translateApplied', { count }))
    close()
  }

  const localeItem = (locale: string) => <Select.Item key={locale} value={locale} textValue={localeName(locale, metadata)}>
    <LocaleLabel locale={locale} metadata={metadata} />
  </Select.Item>

  return <>
    <FocusModal open={open} onOpenChange={next => { if (!next) close() }}>
      <FocusModal.Content>
        <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{t('localization.translateDialogTitle')}</Heading></FocusModal.Title></FocusModal.Header>
        <FocusModal.Body className="p-6">
          <div className="mx-auto grid max-w-2xl gap-4">
            <FocusModal.Description>{t('localization.translateDialogDescription')}</FocusModal.Description>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5"><Label htmlFor="translate-source">{t('localization.translateSource')}</Label>
                <Select value={effectiveSource} onValueChange={value => { setSource(value); reset() }}>
                  <Select.Trigger id="translate-source"><Select.Value /></Select.Trigger>
                  <Select.Content>{workspace.locales.filter(variant => started.includes(variant.locale)).map(variant => localeItem(variant.locale))}</Select.Content>
                </Select>
              </div>
              <div className="grid gap-1.5"><Label>{t('localization.translateTarget')}</Label>
                <div className="grid gap-2 rounded-lg border border-ui-border-base p-3" role="group" aria-label={t('localization.translateTarget')}>
                  {workspace.locales.filter(variant => variant.locale !== excludedTarget && (!singleLocale || variant.locale === singleLocale)).map(variant => <div key={variant.locale} className="flex items-center gap-2">
                    <Checkbox id={`translate-target-${variant.locale}`} checked={targets.has(variant.locale)} disabled={variant.locale === effectiveSource}
                      onCheckedChange={value => { setTargets(current => { const next = new Set(current); if (value === true) next.add(variant.locale); else next.delete(variant.locale); return next }); reset() }} />
                    <Label htmlFor={`translate-target-${variant.locale}`}><LocaleLabel locale={variant.locale} metadata={metadata} /></Label>
                    {variant.values === null && <Text size="xsmall" className="text-ui-fg-subtle">{t('localization.translateTargetNew')}</Text>}
                  </div>)}
                </div>
              </div>
            </div>
            <div className="grid gap-2">
              <Label>{t('localization.translateFields')}</Label>
              {eligible.map(field => <div key={field.name} className="flex items-center gap-2">
                <Checkbox id={`translate-field-${field.name}`} checked={requestedFields.has(field.name)}
                  onCheckedChange={value => { setRequestedFields(current => { const next = new Set(current); if (value === true) next.add(field.name); else next.delete(field.name); return next }); reset() }} />
                <Label htmlFor={`translate-field-${field.name}`}>{field.label ?? field.name}</Label>
              </div>)}
              {eligible.length === 0 && <Text size="small" className="text-ui-fg-subtle">{t('localization.translateNoEligibleFields')}</Text>}
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="translate-replace" checked={replace} onCheckedChange={value => { setReplace(value === true); reset() }} />
              <Label htmlFor="translate-replace">{t('localization.translateReplace')}</Label>
            </div>
            <div><Button type="button" onClick={() => { void run() }} loading={busy} disabled={busy || !effectiveSource || effectiveTargets.length === 0 || requestedFields.size === 0}><Icon icon={icons.localization.translation} />{t('localization.translateRequest')}</Button></div>
            <div aria-live="polite" className="grid gap-4">
              {results.map(result => result.error ? <Text key={result.locale} size="small" role="status" className="text-ui-fg-error">{t('localization.translateFailed', { locale: localeName(result.locale, metadata), message: result.error })}</Text>
                : <div key={result.locale} className="grid gap-3">
                  <Text size="small" className="font-medium"><LocaleLabel locale={result.locale} metadata={metadata} /></Text>
                  {result.suggestion?.fields.filter(item => item.status === 'proposed').length === 0 && <Text size="small" className="text-ui-fg-subtle">{t('localization.translateNoProposals')}</Text>}
                  {result.suggestion?.fields.filter(item => item.status === 'proposed').map(item => {
                const field = model.fields.find(candidate => candidate.name === item.field)
                const key = selectionKey(result.locale, item.field)
                return <div key={key} className="grid gap-2 rounded-lg border border-ui-border-base p-3">
                  <div className="flex items-center gap-2">
                    <Checkbox id={`translate-${key}`} checked={selected.has(key)} onCheckedChange={value => setSelected(current => { const next = new Set(current); if (value === true) next.add(key); else next.delete(key); return next })} />
                    <Label htmlFor={`translate-${key}`}>{field?.label ?? item.field}</Label>
                  </div>
                  <Text size="xsmall" className="text-ui-fg-subtle">{t('localization.translateSourceValue')}</Text>
                  <Text size="small" className="whitespace-pre-wrap wrap-anywhere" lang={result.suggestion?.sourceLocale}>{previewText(item.source)}</Text>
                  {item.current !== undefined && previewText(item.current) && <><Text size="xsmall" className="text-ui-fg-subtle">{t('localization.translateCurrent')}</Text>
                    <Text size="small" className="whitespace-pre-wrap wrap-anywhere" lang={result.locale}>{previewText(item.current)}</Text></>}
                  <Text size="xsmall" className="text-ui-fg-subtle">{t('localization.translateProposed')}</Text>
                  <Text size="small" className="whitespace-pre-wrap wrap-anywhere" lang={result.locale}>{previewText(item.proposed)}</Text>
                </div>
                  })}
                  {result.suggestion?.fields.filter(item => item.status === 'skipped').map(item => <Text key={item.field} size="xsmall" className="text-ui-fg-subtle">{t('localization.translateSkipped', { field: model.fields.find(candidate => candidate.name === item.field)?.label ?? item.field, reason: item.reason })}</Text>)}
                </div>)}
            </div>
          </div>
        </FocusModal.Body>
        <FocusModal.Footer>
          <Button type="button" variant="secondary" onClick={close}>{t('common.actions.cancel')}</Button>
          <Button type="button" onClick={() => { void apply() }} disabled={!selected.size}><Icon icon={icons.control.selected} />{t('localization.translateApply')}</Button>
        </FocusModal.Footer>
      </FocusModal.Content>
    </FocusModal>
  </>
}
