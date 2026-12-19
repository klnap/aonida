import { dashboardActions } from 'aonida/contracts/dashboard'
import { useModelContributions } from '../../extensions/model-contributions.js'
import { Icon } from '../../components/ui/icon.js'
import { dashboardRoutes } from '../../navigation/dashboard-routes.js'
import { icons } from '../../components/icons.js'
import { useId, useRef, useState } from 'react'
import { Link, useBlocker } from '@tanstack/react-router'
import { Badge } from '../../components/ui/badge.js'
import { Button } from '../../components/ui/button.js'
import { CurrencyInput } from '../../components/ui/currency-input.js'
import { Input } from '../../components/ui/input.js'
import { Label } from '../../components/ui/label.js'
import { Checkbox } from "../../components/ui/checkbox.js"
import { Select } from "../../components/ui/select.js"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible.js'
import { Text } from '../../components/ui/typography.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import { Drawer } from '../../components/ui/drawer.js'
import type { DashboardBootstrap, DashboardField, DashboardModel } from 'aonida/contracts/dashboard'
import type { DashboardClient } from '../../api/client.js'
import { replaceableText, supportsTrash } from 'aonida/contracts/dashboard'
import type { CollectionChange, CollectionChangePreview, CollectionChangeRecord, CollectionOutcome } from 'aonida/contracts/dashboard'
import type { JsonValue } from '@aonida/modules/browser'
import { LocaleLabel, localeName } from '../../components/locale-label.js'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { DashboardMessageError, dashboardErrorCode, dashboardErrorReason, fieldIssueMessage, fieldValidationMessage, message, messageText, operationMessageText } from '../../i18n/errors.js'
import type { DashboardMessage } from '../../i18n/errors.js'

export const collectionEditable = (field: DashboardField) => !field.admin?.condition && !field.unique && !field.hasMany && field.trackChanges !== false
  && ['text', 'number', 'checkbox', 'select', 'date', 'datetime'].includes(field.type)

export type CollectionInputMessages = { chooseBoolean: DashboardMessage; finiteNumber: DashboardMessage; enterValue: DashboardMessage; validDateTime: DashboardMessage }
function inputError(value: DashboardMessage): Error {
  return new DashboardMessageError(value)
}
export function valueFromInput(field: DashboardField, input: string, messages: CollectionInputMessages): JsonValue {
  if (field.type === 'checkbox') {
    if (input !== 'true' && input !== 'false') throw inputError(messages.chooseBoolean)
    return input === 'true'
  }
  if (field.type === 'number') {
    if (!input.trim() || !Number.isFinite(Number(input))) throw inputError(messages.finiteNumber)
    return Number(input)
  }
  if (!input && field.type !== 'text') throw inputError(messages.enterValue)
  if (field.type === 'datetime') {
    const parsed = new Date(input)
    if (!Number.isFinite(parsed.getTime())) throw inputError(messages.validDateTime)
    return parsed.toISOString()
  }
  return input
}

function CollectionValueInput({ field, value, onChange }: {
  field: DashboardField; value: string; onChange(value: string): void
}) {
  const { t } = useTranslation('dashboard')
  const label = field.label ?? field.name
  if (field.type === 'select' || field.type === 'checkbox') {
    const options = field.type === 'checkbox' ? [{ value: 'true', label: t('collections.filters.yes') }, { value: 'false', label: t('collections.filters.no') }] : field.options ?? []
    return <Select size="small" value={value} onValueChange={onChange}>
      <Select.Trigger aria-label={label}><Select.Value placeholder={t('collections.bulk.selectValue')} /></Select.Trigger>
      <Select.Content>{options.map(item => <Select.Item key={item.value} value={item.value}>{item.label}</Select.Item>)}</Select.Content>
    </Select>
  }
  if (field.type === 'number' && field.admin?.currency) return <CurrencyInput code={field.admin.currency} aria-label={label}
    value={value} min={field.min} max={field.max} onChange={event => onChange(event.currentTarget.value)} />
  const type = field.type === 'datetime' ? 'datetime-local' : field.type === 'date' ? 'date' : field.type === 'number' ? 'number' : 'text'
  return <Input aria-label={label} type={type} value={value} onChange={event => onChange(event.target.value)} />
}

export function CollectionOperations({ model, client, mode, initialKind, ids, scope, locales, activeLocale, localeMetadata, onClose, onResults, openDocument, restoreFocus }: {
  model: DashboardModel; client: DashboardClient; mode: 'bulk' | 'replace'
  initialKind?: 'trash' | undefined
  ids: readonly string[]; scope: 'selection' | 'matching'; locales: readonly string[]; activeLocale: string | undefined
  localeMetadata: DashboardBootstrap['localeMetadata']
  onClose(): void; onResults(records: readonly CollectionChangeRecord[], change: CollectionChange): void; openDocument(id: string): void; restoreFocus(): void
}) {
  const { RevisionValue } = useModelContributions('content')
  const { t } = useTranslation('dashboard')
  const formId = useId()
  const actions = dashboardActions(model)
  const fields = model.fields.filter(field => actions.update && field.name !== model.manualOrderField && (mode === 'replace' ? replaceableText(field) : collectionEditable(field)))
  const kinds = [
    ...(fields.length ? ['set'] : []),
    ...(actions.publish ? model.localization === 'none' ? ['publish'] : ['publish', 'publish-all'] : []),
    ...(actions.unpublish ? ['unpublish'] : []),
    ...(actions.delete && supportsTrash(model) ? ['trash'] : []),
  ]
  const [kind, setKind] = useState(initialKind ?? kinds[0] ?? '')
  const [fieldName, setField] = useState('')
  const [locale, setLocale] = useState(activeLocale ?? '')
  const [value, setValue] = useState('')
  const [find, setFind] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [clear, setClear] = useState(false)
  const [confirmShared, setConfirmShared] = useState(false)
  const [review, setReview] = useState<{ change: CollectionChange; preview: CollectionChangePreview }>()
  const [results, setResults] = useState<readonly CollectionChangeRecord[]>()
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  useBlocker({ disabled: !busy, enableBeforeUnload: () => pending.current, shouldBlockFn: () => pending.current })
  const editable = mode === 'replace' || kind === 'set'
  const field = fields.find(item => item.name === fieldName)
  const requiresLocale = editable ? field?.localized : model.localization !== 'none' && kind !== 'publish-all' && kind !== 'trash'
  const title = mode === 'replace' ? t('collections.findReplace.title') : t('collections.bulk.title')
  const operationLabel = (change: CollectionChange) => change.kind === 'set' && change.value === null ? t('collections.findReplace.field') : operationLabelFor(t, change.kind)
  const available = review?.preview.records.some(row => row.status === 'ready')
  const sharedImpact = review?.preview.records.some(row => row.status === 'ready' && row.sharedImpact)
  const overLimit = mode === 'bulk' && (kind === 'trash' || kind === 'unpublish') && ids.length > 10
  const onOpenChange = (open: boolean) => { if (!open && !pending.current) onClose() }
  const onCloseAutoFocus = (event: Event) => { event.preventDefault(); restoreFocus() }
  const run = async (execute: boolean) => {
    if (!kinds.includes(kind) || pending.current || overLimit || execute && (!available || sharedImpact && !confirmShared)) return
    pending.current = true
    setBusy(true); setError(undefined)
    try {
      if (execute && review) {
        try {
          const outcome = await client.changeCollection(model.id, ids, review.change, { token: review.preview.token, confirmShared })
          setResults(outcome.records); onResults(outcome.records, review.change)
        } catch (cause) {
          if (cause instanceof DashboardRequestError && cause.code === 'CONCURRENCY_CONFLICT') {
            const skipped: CollectionChangeRecord[] = review.preview.records.map(record => record.status === 'ready'
              ? { ...record, status: 'not-processed', reason: 'reviewStale', issues: [] } : record)
            setResults(skipped); onResults(skipped, review.change)
            return
          }
          if (cause instanceof DashboardRequestError && cause.status >= 400 && cause.status < 500 &&
            ['INVALID_OPERATION', 'OPERATION_NOT_FOUND', 'REQUEST_TOO_LARGE', 'METHOD_UNAVAILABLE'].includes(cause.code)) throw cause
          const unresolved: CollectionChangeRecord[] = review.preview.records.map(record => record.status === 'ready'
            ? { ...record, status: 'unknown', reason: 'executionInterrupted', issues: [] } : record)
          setResults(unresolved); onResults(unresolved, review.change)
        }
        return
      }
      if (requiresLocale && !locale) throw new DashboardMessageError('collections.bulk.chooseLocaleError')
      const target = requiresLocale && locale ? { locale } : {}
      let change: CollectionChange
      if (mode === 'replace' && field) change = { kind: 'replace', field: field.name, find, replacement: value, caseSensitive, ...target }
      else if (kind === 'set' && field) change = { kind: 'set', field: field.name, value: clear ? null : valueFromInput(field, value, {
        chooseBoolean: message('collections.editCells.chooseBoolean'), finiteNumber: message('collections.editCells.finiteNumber'),
        enterValue: message('collections.editCells.enterValue'), validDateTime: message('collections.editCells.validDateTime'),
      }), ...target }
      else if (kind === 'publish' || kind === 'publish-all' || kind === 'unpublish' || kind === 'trash') change = { kind, ...target }
      else throw new DashboardMessageError('collections.bulk.chooseFieldError')
      const preview = await client.changeCollection(model.id, ids, change)
      setConfirmShared(false); setReview({ change, preview })
    } catch (cause) { setError(cause instanceof Error ? cause : message('collections.bulk.previewUnavailable')) }
    finally { pending.current = false; setBusy(false) }
  }
  if (results) return <Drawer open onOpenChange={onOpenChange}>
    <Drawer.Content onCloseAutoFocus={onCloseAutoFocus}><Drawer.Header><Drawer.Title>{t('collections.bulk.resultsTitle', { operation: review ? operationLabel(review.change) : title })}</Drawer.Title></Drawer.Header>
      <Drawer.Body>
        <Drawer.Description className="mb-4">{t(scope === 'selection' ? 'collections.bulk.selectedResults' : 'collections.bulk.matchingResults', { count: results.length, collection: model.label })}</Drawer.Description>
        <OutcomeCounts records={results} />
        <ul className="mt-3 divide-y divide-ui-border-base">
          {results.map(record => <li key={record.id} className="py-2">
            <Collapsible>
              <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" />}
                className="group min-h-9 w-full justify-start gap-1 px-1 text-start text-sm">
                <Icon icon={icons.control.caretDown} size={14} className="transition-transform -rotate-90 group-data-panel-open:rotate-0" />
                <span className="inline-flex max-w-full items-center gap-2 align-middle">
                  <span className="truncate">{record.title}</span><OutcomeBadge status={record.status} />
                </span>
              </CollapsibleTrigger>
              <CollapsibleContent keepMounted><div className="grid justify-items-start gap-2 py-2">
                <Text size="xsmall" className="wrap-anywhere text-ui-fg-subtle">{record.id}
                  {record.locales?.length ? ` · ${record.locales.map(code => localeName(code, localeMetadata)).join(', ')}` : review?.change.locale ? ` · ${localeName(review.change.locale, localeMetadata)}` : ''}
                </Text>
                <RecordMessage record={record} />
                  {review?.change.kind === 'trash' && record.status === 'completed'
                  ? <Button nativeButton={false} render={<Link to={dashboardRoutes.trash} search={{ stage: 'draft', model: model.id, q: record.id }}><Icon icon={icons.navigation.trash} />{t('collections.bulk.viewInTrash')}</Link>} size="sm" variant="secondary" />
                  : <Button type="button" size="sm" variant="secondary" onClick={() => openDocument(record.id)}><Icon icon={icons.action.openExternal} />{t('collections.bulk.openDocument')}</Button>}
              </div></CollapsibleContent>
            </Collapsible>
          </li>)}
        </ul>
      </Drawer.Body>
      {results.some(record => record.status === 'not-processed') && results.every(record => record.status !== 'unknown' && record.status !== 'completed') && (
        <Drawer.Footer>
          <Button type="button" size="sm" onClick={() => { setResults(undefined); setReview(undefined) }}>
            <Icon icon={icons.action.preview} />{t('collections.bulk.reviewCurrent')}
          </Button>
        </Drawer.Footer>
      )}
    </Drawer.Content>
  </Drawer>
  return <Drawer open onOpenChange={onOpenChange}>
    <Drawer.Content onCloseAutoFocus={onCloseAutoFocus}>
      <Drawer.Header><Drawer.Title className="wrap-anywhere">{review ? t('collections.bulk.reviewTitle', { operation: operationLabel(review.change) }) : title}</Drawer.Title></Drawer.Header>
      <Drawer.Body className="grid grid-cols-1 content-start gap-4">
        <Drawer.Description>{t(scope === 'selection' ? 'collections.bulk.selectedDescription' : 'collections.bulk.matchingDescription', { collection: model.label, count: ids.length })}</Drawer.Description>
        {error !== undefined && <Text size="small" role="alert" className="text-ui-fg-error">{messageText(t, error)}</Text>}
        {review ? <>
          <Text size="small">{'field' in review.change && `${field?.label ?? review.change.field} · `}{review.change.locale ? localeName(review.change.locale, localeMetadata)
            : review.change.kind === 'publish-all' ? t('collections.bulk.allExistingLocales') : review.change.kind === 'trash' || model.localization === 'none' ? t('collections.bulk.wholeDocument') : t('collections.bulk.sharedField')}</Text>
          <OutcomeCounts records={review.preview.records} />
          {review.change.kind === 'replace' && <>
            <dl className="grid gap-2 sm:grid-cols-2">
              <div className="min-w-0"><dt className="text-xs text-ui-fg-subtle">{t('collections.findReplace.find')}</dt>
                <dd><RevisionValue value={review.change.find} /></dd></div>
              <div className="min-w-0"><dt className="text-xs text-ui-fg-subtle">{t('collections.findReplace.replaceWith')}</dt>
                <dd><RevisionValue value={review.change.replacement} /></dd></div>
            </dl>
            <div className="flex flex-wrap gap-x-3 gap-y-1"><Text size="small">{t('collections.bulk.documentsWithMatches', { count: review.preview.records.filter(item => (item.matches ?? 0) > 0).length })}</Text><Text size="small">{t('collections.bulk.occurrences', { count: review.preview.records.reduce((sum, item) => sum + (item.matches ?? 0), 0) })}</Text></div>
            {review.preview.records.some(item => item.matches === undefined) && <Text size="small" className="text-ui-fg-subtle">{t('collections.findReplace.partialMatchCount')}</Text>}
          </>}
          {review.change.kind === 'trash' && <Text size="small">{t('collections.bulk.trashConsequence')}</Text>}
          {sharedImpact && <label className="flex items-center gap-2"><Checkbox checked={confirmShared} onCheckedChange={checked => setConfirmShared(checked === true)} /> {t('collections.bulk.confirmShared')}</label>}
          <ul className="divide-y divide-ui-border-base">
            {review.preview.records.map(record => <li key={record.id} className="py-2"><Collapsible>
              <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" />}
                className="group min-h-9 w-full justify-start gap-1 px-1 text-start text-sm">
                <Icon icon={icons.control.caretDown} size={14} className="transition-transform -rotate-90 group-data-panel-open:rotate-0" />
                <span className="inline-flex max-w-full items-center gap-2 align-middle"><span className="truncate">{record.title}</span><OutcomeBadge status={record.status} /></span>
              </CollapsibleTrigger>
              <CollapsibleContent keepMounted><div className="grid gap-2 py-2">
                <RecordMessage record={record} />
                {record.matches !== undefined && <Text size="small">{t('collections.bulk.occurrences', { count: record.matches })}</Text>}
                {record.locales?.length ? <Text size="small">{record.locales.map(code => localeName(code, localeMetadata)).join(', ')}</Text> : null}
                {'field' in review.change && (record.before !== undefined || record.after !== undefined) &&
                  <div className="grid gap-2 sm:grid-cols-2"><div className="min-w-0"><Text size="xsmall">{t('collections.bulk.before')}</Text><RevisionValue value={record.before} {...(field ? { field } : {})} /></div>
                    <div className="min-w-0"><Text size="xsmall">{t('collections.bulk.after')}</Text><RevisionValue value={record.after} {...(field ? { field } : {})} /></div></div>}
              </div></CollapsibleContent>
            </Collapsible></li>)}
          </ul>
        </> : <>
          {mode === 'bulk' && <div className="grid gap-1">
            <Label htmlFor={`${formId}-operation`}>{t('collections.bulk.operation')}</Label>
            <Select value={kind} onValueChange={setKind}>
              <Select.Trigger id={`${formId}-operation`}><Select.Value /></Select.Trigger>
              <Select.Content>
                {fields.length > 0 && <Select.Item value="set">{t('collections.bulk.editField')}</Select.Item>}
                {actions.publish && <Select.Item value="publish">{t('collections.bulk.publish')}</Select.Item>}
                {actions.unpublish && <Select.Item value="unpublish">{t('collections.bulk.unpublish')}</Select.Item>}
                {actions.publish && model.localization !== 'none' && <Select.Item value="publish-all">{t('collections.bulk.publishAll')}</Select.Item>}
                {actions.delete && supportsTrash(model) && <Select.Item value="trash">{t('collections.bulk.moveToTrash')}</Select.Item>}
              </Select.Content>
            </Select>
          </div>}
          {overLimit && <Text size="small" role="status" className="text-ui-fg-subtle">{t('collections.bulk.limit')}</Text>}
          {editable && <div className="grid gap-1">
            <Label htmlFor={`${formId}-field`}>{t('collections.bulk.field')}</Label>
            <Select value={fieldName} onValueChange={next => { setField(next); setValue(''); setClear(false) }}>
              <Select.Trigger id={`${formId}-field`}><Select.Value placeholder={t('collections.bulk.chooseField')} /></Select.Trigger>
              <Select.Content>{fields.map(item => <Select.Item key={item.name} value={item.name}>{item.label ?? item.name}</Select.Item>)}</Select.Content>
            </Select>
          </div>}
          {requiresLocale && <div className="grid gap-1">
            <Label htmlFor={`${formId}-locale`}>{t('collections.bulk.targetLocale')}</Label>
            <Select value={locale} onValueChange={setLocale}>
              <Select.Trigger id={`${formId}-locale`}><Select.Value placeholder={t('collections.bulk.chooseLocale')} /></Select.Trigger>
              <Select.Content>{locales.map(code => <Select.Item value={code} key={code} textValue={localeName(code, localeMetadata)}>
                <LocaleLabel locale={code} metadata={localeMetadata} />
              </Select.Item>)}</Select.Content>
            </Select>
          </div>}
          {editable && field && !field.localized && model.localization !== 'none' && <Text size="small" className="text-ui-fg-subtle">{t('collections.bulk.sharedField')}</Text>}
          {mode === 'replace' ? <>
            {field?.type === 'richText' && <Text size="small" className="text-ui-fg-subtle">{t('collections.findReplace.richTextScope')}</Text>}
            <div className="grid gap-1"><Label htmlFor={`${formId}-find`}>{t('collections.findReplace.find')}</Label>
              <Input id={`${formId}-find`} maxLength={200} value={find} onChange={event => setFind(event.target.value)} />
            </div>
            <div className="grid gap-1"><Label htmlFor={`${formId}-replacement`}>{t('collections.findReplace.replaceWith')}</Label>
              <Input id={`${formId}-replacement`} maxLength={2000} value={value} onChange={event => setValue(event.target.value)} />
            </div>
            <label className="flex items-center gap-2"><Checkbox checked={caseSensitive} onCheckedChange={checked => setCaseSensitive(checked === true)} /> {t('collections.findReplace.matchCase')}</label>
          </> : kind === 'set' && field && <>
            {!field.required && <label className="flex items-center gap-2"><Checkbox checked={clear} onCheckedChange={checked => setClear(checked === true)} /> {t('collections.findReplace.clearOptional')}</label>}
            {!clear && <CollectionValueInput field={field} value={value} onChange={setValue} />}
          </>}
        </>}
      </Drawer.Body>
      <Drawer.Footer>
        {review && <Button type="button" variant="secondary" disabled={busy} onClick={() => { setReview(undefined); setError(undefined) }}><Icon icon={icons.navigation.back} />{t('collections.bulk.back')}</Button>}
        <Button type="button" variant={review?.change.kind === 'trash' ? "destructive" : "default"} loading={busy} disabled={busy || overLimit || (!review && (editable && !field || requiresLocale && !locale || mode === 'replace' && !find))
          || Boolean(review && (!available || sharedImpact && !confirmShared))}
          onClick={() => void run(Boolean(review))}>{review?.change.kind === "trash" ? <Icon icon={icons.action.delete} /> : <Icon icon={icons.action.preview} />}{review ? review.change.kind === 'trash' ? t('collections.bulk.moveToTrash') : t('collections.bulk.apply', { operation: operationLabel(review.change) }) : t('collections.bulk.preview')}</Button>
      </Drawer.Footer>
    </Drawer.Content>
  </Drawer>
}

const operationLabelFor = (t: TFunction<'dashboard'>, kind: CollectionChange['kind']) => ({
  set: t('collections.bulk.editField'), replace: t('collections.findReplace.title'), publish: t('collections.bulk.publish'),
  'publish-all': t('collections.bulk.publishAll'), unpublish: t('collections.bulk.unpublish'), trash: t('collections.bulk.moveToTrash'),
})[kind]
const outcomeColors = { ready: 'blue', completed: 'green', unchanged: 'grey', failed: 'red',
  conflict: 'orange', blocked: 'red', 'not-processed': 'grey', unknown: 'orange' } as const

function OutcomeBadge({ status }: { status: CollectionOutcome }) {
  const { t } = useTranslation('dashboard')
  const labels: Record<CollectionOutcome, string> = {
    ready: t('collections.results.ready'), completed: t('collections.results.completed'), unchanged: t('collections.results.unchanged'),
    failed: t('collections.results.failed'), conflict: t('collections.results.conflict'), blocked: t('collections.results.blocked'),
    'not-processed': t('collections.results.notProcessed'), unknown: t('collections.results.unknown'),
  }
  return <Badge size="2xsmall" color={outcomeColors[status]}>{labels[status]}</Badge>
}

function RecordMessage({ record }: { record: CollectionChangeRecord }) {
  const { t } = useTranslation('dashboard')
  if (record.outcome === 'committed') return <Text size="small">{t('errors.committed')}</Text>
  if (record.issues?.length) {
    return <ul className="list-disc ps-4">{record.issues.map((issue, index) => (
      <li key={index}><Text size="small">{[issue.locale, issue.field, fieldIssueMessage(t, issue)].filter(Boolean).join(' · ')}</Text></li>
    ))}</ul>
  }
  const feedback = record.validation ? fieldValidationMessage(t, record.validation)
    : record.reason ? t(`collections.results.${record.reason}`)
      : dashboardErrorReason(t, record.errorReason, record.params) ?? (record.errorCode ? dashboardErrorCode(t, record.errorCode) : undefined)
  const detail = record.presentation ? operationMessageText(t, record.presentation, feedback ?? t('errors.unexpected')) : feedback
  return detail ? <Text size="small">{detail}</Text> : null
}

function OutcomeCounts({ records }: { records: readonly CollectionChangeRecord[] }) {
  const { t } = useTranslation('dashboard')
  const counts = new Map<CollectionOutcome, number>()
  for (const { status } of records) counts.set(status, (counts.get(status) ?? 0) + 1)
  return <ul className="flex flex-wrap gap-2" aria-label={t('collections.results.summary')}>
    {(Object.keys(outcomeColors) as CollectionOutcome[]).map(status => {
      const count = counts.get(status)
      return count ? <li key={status}><Badge size="small" color={outcomeColors[status]}>{outcomeCountLabel(t, status, count)}</Badge></li> : null
    })}
  </ul>
}

function outcomeCountLabel(t: TFunction<'dashboard'>, status: CollectionOutcome, count: number): string {
  switch (status) {
    case 'ready': return t('collections.results.readyCount', { count })
    case 'completed': return t('collections.results.completedCount', { count })
    case 'unchanged': return t('collections.results.unchangedCount', { count })
    case 'failed': return t('collections.results.failedCount', { count })
    case 'conflict': return t('collections.results.conflictCount', { count })
    case 'blocked': return t('collections.results.blockedCount', { count })
    case 'not-processed': return t('collections.results.notProcessedCount', { count })
    case 'unknown': return t('collections.results.unknownCount', { count })
  }
}
