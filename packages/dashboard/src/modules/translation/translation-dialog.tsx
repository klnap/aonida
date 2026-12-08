import { Icon } from '../../components/ui/icon.js'
import { Button } from '../../components/ui/button.js'
import { Label } from '../../components/ui/label.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { Select } from "../../components/ui/select.js"
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { icons } from '../../components/icons.js'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { useRef, useState } from 'react'
import { useFormContext } from 'react-hook-form'
import type { FieldValues } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { TranslationSuggestion } from '@aonida/backend/browser'
import type { LocalizationWorkspace } from '@aonida/backend/browser'
import type { DashboardClient } from '../../core/api/client.js'
import { message as uiMessage } from '../../i18n/errors.js'
import { LocaleLabel, localeName } from '../../components/locale-label.js'
import { useBootstrap } from '../../core/api/dashboard-queries.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import type { DashboardBootstrap, DashboardField, DashboardModel } from '@aonida/backend/dashboard-contract'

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
export function TranslateDocumentControl({ workspace, model, client, metadata, singleLocale, readOnly, prepareValue, excludedTarget, preferredSource }: {
  workspace: LocalizationWorkspace
  model: DashboardModel
  client: DashboardClient
  metadata: DashboardBootstrap['localeMetadata'] | undefined
  singleLocale: string | undefined
  excludedTarget?: string
  preferredSource?: string
  readOnly: boolean
  prepareValue: (field: DashboardField, value: unknown) => Promise<unknown>
}) {
  const { t } = useTranslation('dashboard')
  const form = useFormContext<FieldValues>()
  const toast = useDashboardToast()
  const available = useBootstrap().data?.translationAvailable === true
  const started = workspace.locales.filter(variant => variant.values !== null).map(variant => variant.locale)
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState('')
  const [target, setTarget] = useState(singleLocale ?? '')
  const [replace, setReplace] = useState(false)
  const [busy, setBusy] = useState(false)
  const [suggestion, setSuggestion] = useState<TranslationSuggestion>()
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const request = useRef(0)
  if (!available || readOnly || workspace.locales.length < 2) return null

  const selectedTarget = singleLocale ?? target
  const effectiveTarget = selectedTarget === excludedTarget ? '' : selectedTarget
  const effectiveSource = source
    || (preferredSource && preferredSource !== effectiveTarget && started.includes(preferredSource) ? preferredSource : undefined)
    || started.find(locale => locale !== effectiveTarget)
    || ''
  const targetStarted = started.includes(effectiveTarget)
  const reset = () => { request.current++; setSuggestion(undefined); setSelected(new Set()); setBusy(false) }
  const close = () => { reset(); setOpen(false) }
  const proposed = suggestion?.fields.filter(item => item.status === 'proposed') ?? []

  const run = async () => {
    if (form.formState.isDirty) { toast.info(uiMessage('localization.translateSaveFirst')); return }
    const token = ++request.current
    setBusy(true)
    setSuggestion(undefined)
    try {
      const result = await client.translate(model.id, workspace.id, { mode: replace ? 'document' : 'missing', sourceLocale: effectiveSource, targetLocale: effectiveTarget, ...(replace ? { overwrite: true } : {}) })
      if (token !== request.current) return
      setSuggestion(result)
      setSelected(new Set(result.fields.filter(item => item.status === 'proposed').map(item => item.field)))
    } catch (error) {
      if (token === request.current) toast.error(error instanceof Error ? error : uiMessage("errors.unexpected"))
    } finally { if (token === request.current) setBusy(false) }
  }

  const apply = async () => {
    if (!suggestion) return
    const index = workspace.locales.findIndex(variant => variant.locale === suggestion.targetLocale)
    // Edits made while the suggestion was open, or a newer saved version, make it stale.
    if (index < 0 || form.formState.isDirty || (workspace.version !== undefined && suggestion.version !== undefined && suggestion.version !== workspace.version)) {
      toast.info(uiMessage('localization.translateStale'))
      reset()
      return
    }
    let count = 0
    for (const item of proposed) {
      const field = model.fields.find(candidate => candidate.name === item.field)
      if (!field || !selected.has(item.field)) continue
      const value = await prepareValue(field, suggestion.values[item.field])
      form.setValue(`translations.l${index}.${item.field}`, value, { shouldDirty: true, shouldValidate: true })
      count++
    }
    toast.success(uiMessage('localization.translateApplied', { count }))
    close()
  }

  const localeItem = (locale: string) => <Select.Item key={locale} value={locale} textValue={localeName(locale, metadata)}>
    <LocaleLabel locale={locale} metadata={metadata} />
  </Select.Item>

  return <>
    <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}><Icon icon={icons.localization.translation} />{t('localization.translateDocument')}</Button>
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
                  <Select.Content>{workspace.locales.map(variant => localeItem(variant.locale))}</Select.Content>
                </Select>
              </div>
              <div className="grid gap-1.5"><Label htmlFor="translate-target">{t('localization.translateTarget')}</Label>
                <Select value={effectiveTarget} disabled={Boolean(singleLocale)} onValueChange={value => { setTarget(value); reset() }}>
                  <Select.Trigger id="translate-target"><Select.Value /></Select.Trigger>
                  <Select.Content>{workspace.locales.filter(variant => variant.locale !== excludedTarget).map(variant => localeItem(variant.locale))}</Select.Content>
                </Select>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="translate-replace" checked={replace} onCheckedChange={value => { setReplace(value === true); reset() }} />
              <Label htmlFor="translate-replace">{t('localization.translateReplace')}</Label>
            </div>
            {!targetStarted && effectiveTarget && <Text size="small" className="text-muted-foreground">{t('localization.translateTargetMissing')}</Text>}
            <div><Button type="button" onClick={() => { void run() }} loading={busy} disabled={busy || !effectiveSource || !effectiveTarget || effectiveSource === effectiveTarget || !targetStarted}><Icon icon={icons.localization.translation} />{t('localization.translateRequest')}</Button></div>
            <div aria-live="polite" className="grid gap-4">
              {suggestion && proposed.length === 0 && <Text size="small">{t('localization.translateNoProposals')}</Text>}
              {proposed.map(item => {
                const field = model.fields.find(candidate => candidate.name === item.field)
                return <div key={item.field} className="grid gap-2 rounded-lg border border-border p-3">
                  <div className="flex items-center gap-2">
                    <Checkbox id={`translate-${item.field}`} checked={selected.has(item.field)} onCheckedChange={value => setSelected(current => { const next = new Set(current); if (value === true) next.add(item.field); else next.delete(item.field); return next })} />
                    <Label htmlFor={`translate-${item.field}`}>{field?.label ?? item.field}</Label>
                  </div>
                  <Text size="xsmall" className="text-muted-foreground">{t('localization.translateSourceValue')}</Text>
                  <Text size="small" className="whitespace-pre-wrap wrap-anywhere" lang={suggestion?.sourceLocale}>{previewText(item.source)}</Text>
                  {item.current !== undefined && previewText(item.current) && <><Text size="xsmall" className="text-muted-foreground">{t('localization.translateCurrent')}</Text>
                    <Text size="small" className="whitespace-pre-wrap wrap-anywhere" lang={suggestion?.targetLocale}>{previewText(item.current)}</Text></>}
                  <Text size="xsmall" className="text-muted-foreground">{t('localization.translateProposed')}</Text>
                  <Text size="small" className="whitespace-pre-wrap wrap-anywhere" lang={suggestion?.targetLocale}>{previewText(item.proposed)}</Text>
                </div>
              })}
              {suggestion?.fields.filter(item => item.status === 'skipped').map(item => <Text key={item.field} size="xsmall" className="text-muted-foreground">{t('localization.translateSkipped', { field: model.fields.find(candidate => candidate.name === item.field)?.label ?? item.field, reason: item.reason })}</Text>)}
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
