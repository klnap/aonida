import { FieldEditing } from './field-editing.js'
import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { useDashboardPrompt } from '../../components/dashboard-prompt.js'
import { useEffect, useId, useRef, useState } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { focusAdjacentGridElement, gridCellSurfaceClassName } from '../../components/data-grid-primitives.js'
import { Button } from '../../components/ui/button.js'
import { IconButton } from '../../components/ui/button.js'
import { CurrencyInput } from '../../components/ui/currency-input.js'
import { Input } from '../../components/ui/input.js'
import { Select } from "../../components/ui/select.js"
import { Tooltip } from '../../components/ui/tooltip.js'
import { TruncatedText } from "../../components/truncated-text.js"
import { Text } from '../../components/ui/typography.js'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { DashboardDocument, DashboardField, DashboardModel } from 'aonida/contracts/dashboard'
import type { DashboardClient } from '../../api/client.js'
import type { JsonValue } from '@aonida/modules/browser'
import { collectionEditable, valueFromInput } from './collection-editing.js'
import type { CollectionInputMessages } from './collection-editing.js'
import { displayValue, formatDate } from '../../components/dashboard-format.js'
import { getDocumentTitle } from './editorial-components.js'
import { useTranslation } from 'react-i18next'
import { DashboardMessageError, message, messageText } from '../../i18n/errors.js'
import type { DashboardMessage } from '../../i18n/errors.js'

type Cell = { key: string; document: DashboardDocument; field: DashboardField; locale?: string }
type Draft = { cell: Cell; base?: DashboardDocument; initial: string; value: string; invalid: boolean; previous?: CellChange }
type CellChange = {
  draft: Draft
  value?: JsonValue
  error?: unknown
  pending?: boolean | undefined
  review?: boolean | undefined
}
type DocumentQueue = { versions: Set<number>; version: number; tail: Promise<void>; review: boolean }

export function useSpreadsheet({ model, client, open, onClose, refresh }: {
  model: DashboardModel; client: DashboardClient; open: boolean; onClose(): void; refresh(ids: readonly string[]): void
}) {
  const prompt = useDashboardPrompt()
  const draft = useRef<Draft | undefined>(undefined)
  const [active, setActive] = useState<Draft>()
  const [uncommitted, setUncommitted] = useState(false)
  const edits = useRef(new Map<string, CellChange>())
  const [changes, setChanges] = useState<ReadonlyMap<string, CellChange>>(edits.current)
  const editors = useRef(new Map<string, FieldEditing>())
  const release = (key: string) => {
    const editor = editors.current.get(key)
    editors.current.delete(key)
    return editor?.close()
  }
  useEffect(() => () => {
    for (const editor of editors.current.values()) void editor.close()
    editors.current.clear()
  }, [model.id, open])
  const lease = (cell: Cell) => {
    if (!open || model.lifecycle?.actions?.update === false) return Promise.reject(new DashboardMessageError('errors.methodUnavailable'))
    let editor = editors.current.get(cell.key)
    if (!editor) {
      editor = new FieldEditing(client, model.id, cell.document.id, cell.field.localized ? cell.locale : undefined,
        undefined, undefined, () => (values.current.get(scopeKey(cell)) ?? cell.document).version)
      editors.current.set(cell.key, editor)
    }
    return editor.proof([[cell.field.name]])
  }
  const queues = useRef(new Map<string, DocumentQueue>())
  const values = useRef(new Map<string, DashboardDocument>())
  const touched = useRef(new Set<string>())
  const leaving = useRef(false)
  const pending = useRef(0)
  const [saving, setSaving] = useState(false)
  const hasFailedEdits = () => [...edits.current.values()].some(entry => entry.error && entry.draft.base)
  const hasWork = () => Boolean(pending.current || hasFailedEdits() || draft.current && (draft.current.invalid || draft.current.initial !== draft.current.value))
  const change = (key: string, entry?: CellChange) => {
    const next = new Map(edits.current)
    if (entry) {
      const { previous, ...draft } = entry.draft
      next.set(key, previous ? { ...entry, draft } : entry)
    }
    else next.delete(key)
    edits.current = next
    setChanges(next)
  }
  const end = () => { draft.current = undefined; setActive(undefined); setUncommitted(false) }
  const leave = async () => {
    if (!open) return true
    if (leaving.current) return false
    leaving.current = true
    try {
      if (pending.current) {
        const accepted = await prompt(t => ({ title: t('collections.editCells.waitTitle'), description: t('collections.editCells.waitDescription'),
          confirmText: t('collections.editCells.wait'), cancelText: t('collections.editCells.keepEditing') }))
        if (!accepted) return false
        await Promise.all([...queues.current.values()].map(queue => queue.tail))
      }
      if (hasWork() && !await prompt(t => ({ title: t('collections.editCells.discardTitle'),
        description: t('collections.editCells.discardDescription'),
        confirmText: t('collections.editCells.discard'), confirmIcon: icons.action.discard, cancelText: t('collections.editCells.keepEditing'), variant: 'danger' }))) return false
      end()
      edits.current = new Map()
      setChanges(edits.current)
      queues.current.clear()
      values.current.clear()
      const ids = [...touched.current]
      touched.current.clear()
      onClose()
      if (ids.length) refresh(ids)
      return true
    } finally { leaving.current = false }
  }
  useBlocker({ disabled: !open, enableBeforeUnload: () => open && hasWork(), shouldBlockFn: async ({ current, next }) => {
    const listContext = ({ page, sort, ...search }: Record<string, unknown>) => JSON.stringify(search)
    if (current.pathname === next.pathname && listContext(current.search) === listContext(next.search)) return !commit()
    return !(await leave())
  } })

  const scopeKey = (cell: Cell) => JSON.stringify([cell.document.id, cell.locale ?? null])
  const sourceFor = (cell: Cell, referenceLocale?: string) =>
    values.current.get(scopeKey(cell)) ?? (!cell.field.localized || cell.locale === referenceLocale ? cell.document : undefined)

  const save = (entry: CellChange & { value: JsonValue }) => {
    const { cell, base } = entry.draft
    const id = cell.document.id
    if (base?.version === undefined) return
    const expected = base.version
    let row = queues.current.get(id)
    if (!row) {
      row = { version: expected, versions: new Set([expected]), tail: Promise.resolve(), review: false }
      queues.current.set(id, row)
    }
    const queue = row
    const queued = { ...entry, pending: true }
    change(cell.key, queued)
    pending.current++
    setSaving(true)
    queue.tail = queue.tail.then(async () => {
      try {
        if (queue.review || !queue.versions.has(expected)) {
          queue.review = true
          change(cell.key, { ...entry, error: message('collections.editCells.reviewLatest'), review: true })
          return
        }
        const edit = await lease(cell)
        const result = await client.updateDocument(model.id, id, {
          edit: { ...edit, releaseOnSave: true },
          ...(cell.locale ? { locale: cell.locale } : {}),
          ...(model.localization === 'none' ? {} : { scope: cell.field.localized ? 'localized' as const : 'shared' as const }),
          expectedVersion: queue.version,
          data: { [cell.field.name]: entry.value },
        })
        editors.current.get(cell.key)?.committed()
        if (result.document?.version === undefined) throw new DashboardMessageError('collections.editCells.saveUnconfirmed')
        queue.version = result.document.version
        queue.versions.add(queue.version)
        values.current.set(scopeKey(cell), result.document)
        touched.current.add(id)
        change(cell.key)
      } catch (error) {
        const review = !(error instanceof DashboardRequestError) || !error.status || error.status === 408 || error.status >= 500 ||
          ['CONCURRENCY_CONFLICT', 'REFERENCE_BUSY', 'INVALID_RESPONSE', 'OPERATION_NOT_FOUND'].includes(error.code)
        queue.review ||= review
        if (review) touched.current.add(id)
        change(cell.key, { ...entry, error: error instanceof Error ? error : message('collections.editCells.saveFailed'), review })
      } finally {
        await release(cell.key)
        pending.current--
        if (!pending.current) setSaving(false)
      }
    })
  }
  const commit = () => {
    if (leaving.current) return false
    const current = draft.current
    if (!current) return true
    if (!current.base || current.value === current.initial && !current.invalid) {
      const previous = edits.current.get(current.cell.key)
      void release(current.cell.key)
      if (current.base && previous && !previous.review) change(current.cell.key)
      end()
      return true
    }
    try {
      if (current.invalid) throw new DashboardMessageError('collections.editCells.validValue')
      const value = spreadsheetValue(current.cell.field, current.value, {
        ...inputMessages(), required: message('collections.editCells.required'), numberRange: message('collections.editCells.numberRange'), textLength: message('collections.editCells.textLength'),
      })
      const found = edits.current.get(current.cell.key)
      if (found?.review || queues.current.get(current.cell.document.id)?.review) {
        change(current.cell.key, { draft: current, value, error: found?.error ?? message('collections.editCells.reviewLatest'), review: true })
      } else {
        save({ draft: current, value })
      }
      end()
      return true
    } catch (error) {
      change(current.cell.key, { draft: current, error: error instanceof Error ? error : message('collections.editCells.validValue') })
      return false
    }
  }
  const start = async (cell: Cell, referenceLocale?: string) => {
    if (leaving.current || draft.current?.cell.key === cell.key) return
    if (!commit()) end()
    const previous = edits.current.get(cell.key)
    if (previous?.pending) return
    const source = previous?.draft.base ?? sourceFor(cell, referenceLocale)
    const current: Draft = { cell, initial: formatInput(cell.field, source?.[cell.field.name]),
      value: previous?.draft.value ?? formatInput(cell.field, source?.[cell.field.name]), invalid: previous?.draft.invalid ?? false,
      ...(source ? { base: source } : {}), ...(previous ? { previous } : {}) }
    draft.current = current
    setActive(current)
    setUncommitted(current.invalid || current.value !== current.initial)
    if (source) return
    try {
      const result = await client.getDocument(model.id, cell.document.id, cell.locale)
      if (draft.current !== current) return
      if (!result.document?.localeId || result.document.version === undefined) throw new DashboardMessageError('collections.editCells.translationRequired')
      values.current.set(scopeKey(cell), result.document)
      const next = { ...current, base: result.document, initial: formatInput(cell.field, result.document[cell.field.name]), value: formatInput(cell.field, result.document[cell.field.name]) }
      draft.current = next
      setActive(next)
    } catch (error) {
      if (draft.current !== current) return
      change(cell.key, { draft: current, error: error instanceof Error ? error : message('collections.editCells.translationLoadFailed') })
      end()
    }
  }
  const cancel = () => {
    const current = draft.current
    if (!current) return
    void release(current.cell.key)
    const prior = edits.current.get(current.cell.key)
    if (prior && !prior.pending) change(current.cell.key, current.previous)
    end()
  }
  const review = async (cell: Cell) => {
    const entry = edits.current.get(cell.key)
    const queue = queues.current.get(cell.document.id)
    if (!entry?.review || entry.value === undefined || !queue || leaving.current || !commit()) return
    // A dedicated review is required before rebasing a rejected or unknown-outcome write.
    leaving.current = true
    pending.current++
    setSaving(true)
    try {
      await queue.tail
      const result = await client.getDocument(model.id, cell.document.id, cell.locale ?? cell.document.locale, undefined, 'draft', !cell.locale && model.localization !== 'none')
      const base = !cell.locale && result.workspace?.shared && result.workspace.version !== undefined ? {
        ...cell.document, ...result.workspace.shared, version: result.workspace.version,
      } : result.document
      if (base?.version === undefined || cell.locale && !base.localeId) throw new DashboardMessageError('collections.editCells.scopeUnavailable')

      if (!await prompt(t => ({ title: t('collections.editCells.retryTitle', { field: cell.field.label ?? cell.field.name }),
        description: t('collections.editCells.retryDescription', { latest: displayValue(base[cell.field.name], t) || t('collections.editCells.emptyValue'), edit: displayValue(entry.value, t) || t('collections.editCells.emptyValue') }),
        confirmText: t('collections.editCells.retry'), confirmIcon: icons.action.refresh, cancelText: t('collections.editCells.keepEditing') }))) return
      await release(cell.key)
      queue.version = base.version
      queue.versions = new Set([base.version])
      queue.review = false
      save({ draft: { ...entry.draft, base }, value: entry.value })
    } catch (error) {
      change(cell.key, { ...entry, error: error instanceof Error ? error : message('collections.editCells.reviewFailed') })
    } finally {
      leaving.current = false
      pending.current--
      if (!pending.current) setSaving(false)
    }
  }
  return { active, changes, saving, uncommitted, hasErrors: [...changes.values()].some(entry => entry.error && entry.draft.base), leave, start, commit, cancel, review, sourceFor,
    update(value: string, invalid: boolean) {
      if (!draft.current) return
      const current = draft.current
      if (value !== current.initial && !editors.current.has(current.cell.key)) {
        void lease(current.cell).catch(error => {
          if (draft.current === current) change(current.cell.key, { draft: current, error, review: true })
        })
      }
      draft.current.value = value
      draft.current.invalid = invalid
      setUncommitted(invalid || value !== draft.current.initial)
    } }
}

function formatInput(field: DashboardField, value: unknown): string {
  if (field.type === 'datetime' && typeof value === 'string') {
    const date = new Date(value)
    if (Number.isFinite(date.getTime())) return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 23)
  }
  return value == null ? '' : String(value)
}

type SpreadsheetMessages = CollectionInputMessages & { required: DashboardMessage; numberRange: DashboardMessage; textLength: DashboardMessage }
function inputMessages(): CollectionInputMessages {
  return { chooseBoolean: message('collections.editCells.chooseBoolean'), finiteNumber: message('collections.editCells.finiteNumber'),
    enterValue: message('collections.editCells.enterValue'), validDateTime: message('collections.editCells.validDateTime') }
}
function spreadsheetValue(field: DashboardField, value: string, messages: SpreadsheetMessages): JsonValue {
  if (!value.trim() && field.required) throw new DashboardMessageError(messages.required)
  if (!value && field.type !== 'text') return null
  const parsed = valueFromInput(field, value, messages)
  if (typeof parsed === 'number' && (field.min !== undefined && parsed < field.min || field.max !== undefined && parsed > field.max)) {
    throw new DashboardMessageError(messages.numberRange)
  }
  if (field.type === 'text' && (field.minLength !== undefined && value.length < field.minLength || field.maxLength !== undefined && value.length > field.maxLength)) {
    throw new DashboardMessageError(messages.textLength)
  }
  return parsed
}

export function SpreadsheetCell({ model, document, field, locale, referenceLocale, sheet, allowEdit, translationMissing }: {
  model: DashboardModel; document: DashboardDocument; field: DashboardField; locale?: string | undefined; referenceLocale?: string | undefined
  sheet: ReturnType<typeof useSpreadsheet>; allowEdit: boolean; translationMissing: boolean
}) {
  const { t, i18n } = useTranslation('dashboard')
  const local = field.localized ? locale : undefined
  const cell: Cell = { key: JSON.stringify([document.id, field.name, local ?? null]), document, field, ...(local ? { locale: local } : {}) }
  const source = sheet.sourceFor(cell, referenceLocale)
  const active = sheet.active?.cell.key === cell.key ? sheet.active : undefined
  const change = sheet.changes.get(cell.key)
  const element = useRef<HTMLDivElement>(null)
  const issueId = useId()
  const relatedValue = source?.[field.name]
  const editable = allowEdit && !translationMissing && !field.admin?.readOnly && !field.admin?.hidden && field.name !== model.manualOrderField && collectionEditable(field) && document.version !== undefined &&
    (!field.localized || Boolean(local && (local !== referenceLocale || document.localeId)))
  const value = change?.pending ? change.value : change?.draft.value ?? relatedValue
  const shown = field.type === 'checkbox' && (value === true || value === 'true') ? t('collections.filters.yes')
    : field.type === 'checkbox' && (value === false || value === 'false') ? t('collections.filters.no')
    : !change?.error && typeof value === 'string' && (field.type === 'date' || field.type === 'datetime') ? formatDate(value, i18n.language)
    : field.options?.find(option => option.value === value)?.label ?? displayValue(value, t)
  const label = t('collections.editCells.editField', { field: field.label ?? field.name, document: getDocumentTitle(model, document) ?? document.id })
  const errorText = change?.error ? messageText(t, change.error) : ''
  useEffect(() => {
    if (active && !active.base) element.current?.focus({ preventScroll: true })
  }, [active])
  const focusTrigger = () => requestAnimationFrame(() => element.current?.querySelector<HTMLElement>('[data-cell-trigger]')?.focus())
  const moveFocus = (direction: 1 | -1) => {
    const root = element.current?.closest('table')
    const current = element.current
    const moved = root && current && focusAdjacentGridElement(root, current, '[data-spreadsheet-cell]', direction,
      cell => cell.querySelector<HTMLButtonElement>('[data-cell-trigger]:not(:disabled)')?.click())
    if (!moved) focusTrigger()
  }
  return <div ref={element} tabIndex={active && !active.base ? -1 : undefined}
    data-active-spreadsheet-cell={active ? '' : undefined}
    data-spreadsheet-cell={editable && !change?.pending ? '' : undefined}
    className={`${gridCellSurfaceClassName} flex h-8 w-40 items-center gap-1 sm:w-48`}>
    {active?.base ? <CellInput key={active.base.version} draft={active} describedBy={change?.error ? issueId : undefined} sheet={sheet}
      onCommit={direction => { if (sheet.commit()) { if (direction) moveFocus(direction); else focusTrigger() } }}
      onCancel={() => { sheet.cancel(); focusTrigger() }} />
      : active ? <Text size="xsmall" role="status">{t('collections.editCells.loadingCell')}</Text>
      : editable ? <TruncatedText text={shown || '—'} render={props =>
        <Button data-slot="button" data-cell-trigger type="button" className="min-w-0 flex-1 justify-start" size="sm" variant="ghost"
          aria-label={label} {...(change?.error ? { 'aria-describedby': issueId } : {})}
          onClick={() => void sheet.start(cell, referenceLocale)} loading={change?.pending ?? false} disabled={change?.pending ?? false}>
          <span {...props} />
        </Button>} />
      : <TruncatedText text={shown || '—'} render={(props, truncated) =>
        <span {...props} tabIndex={truncated ? 0 : undefined}>
          {props.children}{translationMissing && <span className="sr-only"> {t('collections.editCells.translationRequired')}</span>}
        </span>} />}
    {change?.error !== undefined && <>
      <span className="sr-only" id={issueId} role="alert">{errorText}</span>
      <Tooltip content={change.review ? t('collections.editCells.reviewError', { error: errorText }) : errorText}>
        <IconButton type="button" size="small" variant="ghost" className="shrink-0 text-ui-fg-error" disabled={!allowEdit || translationMissing}
          aria-label={change.review ? t('collections.editCells.latestValue') : t('collections.editCells.editCellError')} aria-describedby={issueId}
          onClick={() => { if (change.review) void sheet.review(cell); else if (active) element.current?.querySelector<HTMLElement>('input, [role=combobox]')?.focus(); else void sheet.start(cell, referenceLocale) }}>
          <Icon icon={icons.status.unavailable} />
        </IconButton>
      </Tooltip>
    </>}
  </div>
}

function CellInput({ draft, sheet, describedBy, onCommit, onCancel }: {
  draft: Draft; sheet: ReturnType<typeof useSpreadsheet>; describedBy?: string | undefined
  onCommit(direction?: 1 | -1): void; onCancel(): void
}) {
  const { t } = useTranslation('dashboard')
  const [value, setValue] = useState(draft.value)
  const [menuOpen, setMenuOpen] = useState(false)
  const control = useRef<HTMLInputElement | HTMLButtonElement | null>(null)
  useEffect(() => { control.current?.focus({ preventScroll: true }) }, [])
  const { field } = draft.cell
  const label = field.label ?? field.name
  const keys = (event: React.KeyboardEvent<HTMLElement>) => {
    if (menuOpen || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key !== 'Enter' && event.key !== 'Tab' && event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') onCancel()
    else onCommit(event.key === 'Tab' ? event.shiftKey ? -1 : 1 : undefined)
  }
  const update = (next: string, invalid = false) => { setValue(next); sheet.update(next, invalid) }
  if (field.type === 'select' || field.type === 'checkbox') {
    const options = field.type === 'checkbox' ? [{ value: 'true', label: t('collections.filters.yes') }, { value: 'false', label: t('collections.filters.no') }] : field.options ?? []
    let empty = '__empty'
    while (options.some(item => item.value === empty)) empty += '_'
    return <Select size="small" open={menuOpen} onOpenChange={setMenuOpen}
      value={value || (!field.required ? empty : '')} onValueChange={next => update(next === empty ? '' : next)}>
      <Select.Trigger ref={node => { control.current = node }} aria-label={label} aria-describedby={describedBy} aria-invalid={Boolean(describedBy)}
        className="min-w-0 flex-1" onKeyDown={keys}><Select.Value placeholder={t('collections.bulk.selectValue')} /></Select.Trigger>
      <Select.Content>{!field.required && <Select.Item value={empty}>{t('collections.editCells.emptyValue')}</Select.Item>}
        {options.map(item => <Select.Item key={item.value} value={item.value}>{item.label}</Select.Item>)}
      </Select.Content>
    </Select>
  }
  if (field.type === 'number' && field.admin?.currency) return <CurrencyInput ref={node => { control.current = node }}
    aria-label={label} aria-describedby={describedBy} aria-invalid={Boolean(describedBy)} code={field.admin.currency} size="small"
    min={field.min} max={field.max} value={value} onChange={event => update(event.currentTarget.value, event.currentTarget.validity.badInput)} onKeyDown={keys} />
  const type = field.type === 'datetime' ? 'datetime-local' : field.type === 'date' ? 'date' : 'text'
  return <Input ref={node => { control.current = node }} aria-label={label} aria-describedby={describedBy} aria-invalid={Boolean(describedBy)} type={type} inputMode={field.type === 'number' ? 'decimal' : undefined} step={type === 'datetime-local' ? '0.001' : undefined}
    className="min-w-0 flex-1" value={value} onChange={event => update(event.target.value, event.target.validity.badInput)} onKeyDown={keys} />
}
