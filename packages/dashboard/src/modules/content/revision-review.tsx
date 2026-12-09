import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { Button } from '../../components/ui/button.js'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible.js'
import { Select } from "../../components/ui/select.js"
import { Heading } from '../../components/ui/typography.js'
import { Text } from '../../components/ui/typography.js'
import { useState } from 'react'
import { FocusModal } from '../../components/ui/focus-modal.js'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { ReactNode } from 'react'
import { diffContent, equalContent } from '@aonida/backend/browser'
import type { ContentChange, DiffPathSegment } from '@aonida/backend/browser'
import type { LocalizationWorkspace } from '@aonida/backend/browser'
import type { JsonValue } from '@aonida/backend/browser'
import { messageText } from '../../i18n/errors.js'
import { LocaleLabel } from '../../components/locale-label.js'
import type { DashboardBootstrap, DashboardField, DashboardModel } from '@aonida/backend/dashboard-contract'

type Data = Readonly<Record<string, unknown>>
export interface RevisionScope {
  readonly key: string
  readonly locale?: string
  readonly shared?: boolean
}

export function revisionScopes(workspace?: LocalizationWorkspace, locale?: string, all = true): RevisionScope[] {
  return workspace ? [
    { key: 'shared', shared: true },
    ...workspace.locales.flatMap((item, index) => all || item.locale === locale ? [{ key: `translations.l${index}`, locale: item.locale }] : []),
  ] : [{ key: '' }]
}

export function workspaceValues(layout: LocalizationWorkspace, source?: LocalizationWorkspace): Data {
  return {
    shared: source?.shared ?? {},
    translations: Object.fromEntries(layout.locales.map((item, index) =>
      [`l${index}`, source?.locales.find(variant => variant.locale === item.locale)?.values ?? {}])),
  }
}

export function revisionValue(value: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((current, segment) => {
    if (Array.isArray(current)) {
      if (!segment.startsWith('@')) return undefined
      return current.find(item => item && typeof item === 'object' && item.id === segment.slice(1))
    }
    return current && typeof current === 'object' && Object.hasOwn(current, segment) ? (current as Data)[segment] : undefined
  }, value)
}

export interface RevisionChange {
  readonly field: DashboardField
  readonly path: readonly string[]
  readonly scope: RevisionScope
  readonly name: string
  readonly key: string
  readonly before: unknown
  readonly after: unknown
  readonly details: readonly ContentChange[]
  readonly redacted?: boolean
}

export function revisionChanges(model: DashboardModel, before: Data, after: Data, scopes: readonly RevisionScope[], includeUntracked = false): RevisionChange[] {
  return scopes.flatMap(scope => {
    const prefix = scope.key ? scope.key.split('.') : []
    const left = (revisionValue(before, prefix) ?? {}) as Record<string, JsonValue>
    const right = (revisionValue(after, prefix) ?? {}) as Record<string, JsonValue>
    const details = diffContent(model, left, right, { stage: 'draft', ...(scope.shared ? { shared: true } : {}), ...(scope.locale ? { locale: scope.locale } : {}) }).changes
    const visit = (fields: readonly DashboardField[], parent: readonly string[], tracked = true): RevisionChange[] => fields.flatMap(field => {
      const path = [...parent, field.name]
      const visible = tracked && field.trackChanges !== false
      if (field.type === 'group') return visit(field.fields ?? [], path, visible)
      if (!visible && !includeUntracked || scope.shared && field.localized || scope.locale && !field.localized) return []
      const old = revisionValue(left, path)
      const next = revisionValue(right, path)
      const matches = details.filter(change => path.every((name, i) => {
        const segment = change.path[i]
        return segment?.type === 'field' && segment.name === name
      }))
      if (!matches.length && (!includeUntracked || equalContent(old, next))) return []
      return [{
        field, path, scope, name: [...prefix, ...path].join('.'),
        key: JSON.stringify([scope.locale ?? null, ...path]), before: old, after: next, details: matches, ...(!visible ? { redacted: true } : {}),
      }]
    })
    return visit(model.fields, [])
  })
}

function describePath(path: readonly DiffPathSegment[], t: TFunction<'dashboard'>): string {
  return path.map(segment => {
    if (segment.type === 'field') return segment.name
    if (segment.type === 'richTextNode') return segment.nodeType
    if (segment.type === 'richTextText') return t('history.values.textRun', { count: segment.index + 1 })
    if (segment.type === 'tableColumn') return t('history.values.tableColumn', { id: segment.id })
    if (segment.type === 'tableCell') return t('history.values.tableCell', { row: segment.rowId, column: segment.columnId })
    return t('history.values.item', { id: segment.id })
  }).join(' / ')
}

function richTextSummary(value: unknown, t: TFunction<'dashboard'>): string {
  if (!value || typeof value !== 'object') return ''
  const node = value as { type?: string; text?: string; attrs?: Record<string, unknown>; content?: unknown[]; marks?: { type: string; attrs?: Record<string, unknown> }[] }
  if (typeof node.text === 'string') {
    const marks = node.marks?.map(mark => mark.type === 'link' && typeof mark.attrs?.href === 'string' ? t('history.values.linkTarget', { url: mark.attrs.href }) : mark.type)
    return marks?.length ? `${node.text} [${marks.join(', ')}]` : node.text
  }
  const children = Array.isArray(node.content) ? node.content.map(child => richTextSummary(child, t)).filter(Boolean) : []
  if (node.type === 'doc') return children.join('\n')
  if (node.type === 'paragraph') return children.join('')
  if (node.type === 'heading') return `[${t('history.values.heading', { level: typeof node.attrs?.level === 'number' ? node.attrs.level : '' })}] ${children.join('')}`
  return [node.type ? `[${node.type}]` : '', ...children].filter(Boolean).join(' ')
}

export function RevisionValue({ value, field }: { value: unknown; field?: DashboardField }) {
  const { t } = useTranslation('dashboard')
  if (value === undefined || value === null || value === '') return <Text size="small" className="text-muted-foreground">{value === undefined ? t('history.values.missing') : value === null ? t('history.values.null') : t('history.values.emptyText')}</Text>
  if (field?.type === 'richText') return <div className="grid gap-1">
    <Text size="small" className="whitespace-pre-wrap wrap-anywhere">{richTextSummary(value, t) || t('history.values.emptyRichText')}</Text>
    <Collapsible>
      <CollapsibleTrigger render={<Button type="button" size="xs" variant="ghost" />}
        className="group w-fit justify-start gap-1 px-1 text-xs text-muted-foreground">
        <Icon icon={icons.control.caretDown} size={14} className="transition-transform -rotate-90 group-data-panel-open:rotate-0" />
        {t('history.values.richTextStructure')}
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted><pre className="mt-2 whitespace-pre-wrap wrap-anywhere text-xs">{JSON.stringify(value, null, 2)}</pre></CollapsibleContent>
    </Collapsible>
  </div>
  if (typeof value !== 'object') return <Text size="small" className="whitespace-pre-wrap wrap-anywhere">{String(value)}</Text>
  if (Array.isArray(value) && !value.length) return <Text size="small" className="text-muted-foreground">{t('history.values.emptyList')}</Text>
  return <Collapsible>
    <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" />}
      className="group w-fit justify-start gap-1 px-1 text-sm">
      <Icon icon={icons.control.caretDown} size={14} className="transition-transform -rotate-90 group-data-panel-open:rotate-0" />
      {Array.isArray(value) ? t('history.values.items', { count: value.length }) : t('history.values.structuredValue')}
    </CollapsibleTrigger>
    <CollapsibleContent keepMounted><pre className="mt-2 whitespace-pre-wrap wrap-anywhere text-xs">{JSON.stringify(value, null, 2)}</pre></CollapsibleContent>
  </Collapsible>
}

function historicalPresentation(field: DashboardField, value: unknown): unknown {
  if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
    return value.map(item => {
      if (!item || typeof item !== 'object') return item
      const row = item as Record<string, unknown>
      const fields = field.type === 'blocks' ? field.blocks?.find(block => block.id === row.type)?.fields : field.fields
      return { ...(typeof row.id === 'string' ? { id: row.id } : {}),
        ...(field.type === 'blocks' && typeof row.type === 'string' ? { type: row.type } : {}),
        ...Object.fromEntries((fields ?? []).filter(child => child.trackChanges !== false && Object.hasOwn(row, child.name))
          .map(child => [child.name, historicalPresentation(child, row[child.name])])),
      }
    })
  }
  if (field.type === 'group' && value && typeof value === 'object' && !Array.isArray(value)) {
    const values = value as Record<string, unknown>
    return Object.fromEntries((field.fields ?? []).filter(child => child.trackChanges !== false && Object.hasOwn(values, child.name))
      .map(child => [child.name, historicalPresentation(child, values[child.name])]))
  }
  return value
}

function changedWords(before: string, after: string) {
  const tokenize = (value: string) => value.match(/\s+|[^\s]+/g) ?? []
  const left = tokenize(before), right = tokenize(after)
  const width = right.length + 1
  if ((left.length + 1) * width > 250_000) return undefined
  const suffix = new Uint32Array((left.length + 1) * width)
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      suffix[i * width + j] = left[i] === right[j] ? 1 + suffix[(i + 1) * width + j + 1]!
        : Math.max(suffix[(i + 1) * width + j]!, suffix[i * width + j + 1]!)
    }
  }
  const tokens: { value: string; kind: 'same' | 'added' | 'removed' }[] = []
  let i = 0, j = 0
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) { tokens.push({ value: left[i++]!, kind: 'same' }); j++ }
    else if (i < left.length && (j >= right.length || suffix[(i + 1) * width + j]! >= suffix[i * width + j + 1]!)) tokens.push({ value: left[i++]!, kind: 'removed' })
    else tokens.push({ value: right[j++]!, kind: 'added' })
  }
  return tokens
}

export function RevisionChangeList({ changes, metadata, actions, before, after, renderValue }: {
  changes: readonly RevisionChange[]
  metadata?: DashboardBootstrap['localeMetadata']
  actions?(change: RevisionChange): ReactNode
  before?: string
  after?: string
  renderValue?: ((field: DashboardField, value: unknown, locale?: string) => ReactNode) | undefined
}) {
  const { t } = useTranslation('dashboard')
  return <div className="divide-y divide-border">{changes.map(change => {
    const kind = equalContent(change.before, change.after) ? 'unchanged' : change.before === undefined ? 'added' : change.after === undefined ? 'removed'
      : change.details.length && change.details.every(item => item.kind === 'moved') ? 'reordered' : 'modified'
    const words = !change.redacted && kind === 'modified' && (change.field.type === 'text' || change.field.type === 'textarea')
      && typeof change.before === 'string' && typeof change.after === 'string' && change.before && change.after
      ? changedWords(change.before, change.after) : undefined
    return <article key={change.key} className="grid gap-3 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text size="small">{change.field.label ?? change.path.join(' / ')}</Text>
        <div className="flex items-center gap-2">{change.scope.locale
          ? <LocaleLabel locale={change.scope.locale} metadata={metadata} />
          : change.scope.shared && <Text size="xsmall" className="text-muted-foreground">{t('history.values.shared')}</Text>}
          <Text size="xsmall" className={kind === 'added' ? 'text-success' : kind === 'removed' ? 'text-destructive' : 'text-muted-foreground'}>{t(`history.values.${kind}`)}</Text></div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">{[[before, change.before], [after, change.after]].map(([label, value], index) =>
        <div key={index} className="grid min-w-0 content-start gap-1 rounded-md bg-muted p-3">
          <Text size="xsmall" className="text-muted-foreground">{String(label ?? (index === 0 ? t('history.values.before') : t('history.values.after')))}</Text>
          {change.redacted ? <Text size="small" className="text-muted-foreground">{t('history.values.hiddenByPolicy')}</Text>
            : words ? <Text size="small" className="whitespace-pre-wrap wrap-anywhere">{words.filter(word => word.kind === 'same' || word.kind === (index === 0 ? 'removed' : 'added')).map((word, i) =>
            <span key={i} data-kind={word.kind} className="data-[kind=added]:bg-success/10 data-[kind=added]:text-success data-[kind=removed]:bg-destructive/10 data-[kind=removed]:text-destructive data-[kind=removed]:line-through">{word.value}</span>)}</Text>
            : value !== undefined && value !== null && value !== '' && ['relationship', 'media', 'upload'].includes(change.field.type) && renderValue
            ? renderValue(change.field, value, change.scope.locale) : <RevisionValue value={historicalPresentation(change.field, value)} field={change.field} />}
        </div>)}</div>
      {change.details.some(item => item.path.length > change.path.length) && <Collapsible>
        <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" />}
          className="group w-fit justify-start gap-1 px-1 text-sm text-muted-foreground">
          <Icon icon={icons.control.caretDown} size={14} className="transition-transform -rotate-90 group-data-panel-open:rotate-0" />
          {t('history.values.structuredChanges')}
        </CollapsibleTrigger>
        <CollapsibleContent keepMounted><ul className="mt-1 grid gap-1 text-xs text-muted-foreground">{change.details.map((item, i) =>
          <li key={i}>{t(`history.values.${item.kind === 'moved' ? 'reordered' : item.kind}`)} · {describePath(item.path, t)}</li>)}</ul></CollapsibleContent>
      </Collapsible>}
      {actions?.(change)}
    </article>
  })}</div>
}

export function ConflictResolution({ changes, remote, remoteOnly, metadata, authorize, blocked, recoveryVersion, latestVersion, onClose, onResolve, onRetry, onManual, title }: {
  changes: readonly RevisionChange[]
  remote: Data
  remoteOnly: readonly RevisionChange[]
  recoveryVersion: number | undefined
  latestVersion: number | undefined
  metadata?: DashboardBootstrap['localeMetadata']
  authorize(change: RevisionChange): boolean
  blocked?: string | undefined
  onClose(): void
  onResolve(keep: ReadonlySet<string>): Promise<void>
  title?: string | undefined
  onRetry?: (() => void) | undefined
  onManual?: ((change: RevisionChange) => void) | undefined
}) {
  const { t } = useTranslation('dashboard')
  const [choices, setChoices] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const visible = changes.filter(change => !equalContent(change.after, revisionValue(remote, change.name.split('.'))))
  const choiceFor = (change: RevisionChange) => choices[change.key]
    ?? (recoveryVersion !== undefined && recoveryVersion === latestVersion && authorize(change) ? 'keep' : '')
  const comparison = visible.map(change => ({ ...change, before: revisionValue(remote, change.name.split('.')), details: [] }))
  return <FocusModal open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <FocusModal.Content>
      <FocusModal.Header><FocusModal.Title asChild><Heading level="h2" className="wrap-anywhere">{title ?? t('conflicts.title')}</Heading></FocusModal.Title></FocusModal.Header>
      <FocusModal.Body className="min-h-0">
        <div className="mx-auto max-w-[920px] px-6 py-5">
          <FocusModal.Description className="text-muted-foreground">{t('conflicts.description')}</FocusModal.Description>
          {blocked && <div className="mt-3 flex items-center gap-2"><Text role="alert" size="small" className="text-destructive">{blocked}</Text>
            {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}><Icon icon={icons.action.refresh} />{t('conflicts.retry')}</Button>}</div>}
          {recoveryVersion !== undefined && latestVersion !== undefined && <Text size="small" className="mt-3 text-muted-foreground">
            {recoveryVersion === latestVersion ? t('conflicts.recoveryMatchesVersion', { version: latestVersion }) : t('conflicts.recoveryStartedAtVersion', { recoveryVersion, latestVersion })}
          </Text>}
          {changes.length > visible.length && <Text size="small" className="mt-3 text-muted-foreground">{t('conflicts.localChangesAlreadyMatch', { count: changes.length - visible.length })}</Text>}
          {remoteOnly.length > 0 && <Collapsible className="mt-3">
            <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" />}
              className="group w-fit justify-start gap-1 px-1 text-sm">
              <Icon icon={icons.control.caretDown} size={14} className="transition-transform -rotate-90 group-data-panel-open:rotate-0" />
              {t('conflicts.serverOnlyFields', { count: remoteOnly.length })}
            </CollapsibleTrigger>
            <CollapsibleContent keepMounted><RevisionChangeList changes={remoteOnly} metadata={metadata} before={t('history.values.earlierSaved')} after={t('history.values.latestSaved')} /></CollapsibleContent>
          </Collapsible>}
          {!comparison.length && !changes.length && !blocked && <Text size="small" className="mt-3">{t('conflicts.noLocalValues')}</Text>}
          <RevisionChangeList changes={comparison} metadata={metadata} before={t('history.values.latestSavedShort')} after={t('history.values.myValue')} actions={change => {
            const original = visible.find(item => item.key === change.key)!
            const remoteChanged = !equalContent(change.before, original.before)
            const incompatible = remoteChanged && Array.isArray(change.before) !== Array.isArray(change.after)
            return <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="grid gap-1">
                <Text size="xsmall" className="text-muted-foreground">{incompatible ? t('conflicts.differentValueStructures') : remoteChanged ? t('conflicts.changedBoth') : t('conflicts.changedLocallyOnly')}</Text>
                {remoteChanged && !change.redacted && <Collapsible>
                  <CollapsibleTrigger render={<Button type="button" size="xs" variant="ghost" />}
                    className="group w-fit justify-start gap-1 px-1 text-xs text-muted-foreground">
                    <Icon icon={icons.control.caretDown} size={14} className="transition-transform -rotate-90 group-data-panel-open:rotate-0" />
                    {t('history.values.earlierSaved')}
                  </CollapsibleTrigger>
                  <CollapsibleContent keepMounted><RevisionValue value={historicalPresentation(change.field, original.before)} field={change.field} /></CollapsibleContent>
                </Collapsible>}
              </div>
              <Select value={choiceFor(change)} onValueChange={choice => setChoices(previous => ({ ...previous, [change.key]: choice }))}>
                <Select.Trigger aria-label={t('conflicts.resolutionFor', { field: change.field.label ?? change.path.join(' / ') })}><Select.Value placeholder={t('conflicts.chooseValue')} /></Select.Trigger>
                <Select.Content><Select.Item value="latest">{t('conflicts.useLatest')}</Select.Item>
                  <Select.Item value="keep" disabled={!authorize(change)}>{t('conflicts.keepMine')}</Select.Item></Select.Content>
              </Select>
              {onManual && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onManual(change)}><Icon icon={icons.action.edit} />{t('conflicts.editManually')}</Button>}
            </div>
          }} />
          {error !== undefined && <Text role="alert" size="small" className="text-destructive">{messageText(t, error)}</Text>}
        </div>
      </FocusModal.Body>
      <FocusModal.Footer>
        <Button type="button" disabled={Boolean(blocked) || busy || visible.some(change => !choiceFor(change) || choiceFor(change) === 'keep' && !authorize(change))} loading={busy}
          onClick={async () => {
            setBusy(true); setError(undefined)
            try { await onResolve(new Set(visible.filter(change => choiceFor(change) === 'keep').map(change => change.key))) }
            catch (cause) { setError(cause) }
            finally { setBusy(false) }
          }}>{recoveryVersion !== undefined ? <Icon icon={icons.action.restore} /> : <Icon icon={icons.control.selected} />}{recoveryVersion !== undefined ? t('conflicts.restoreDraft') : t('conflicts.applyResolution')}</Button>
      </FocusModal.Footer>
    </FocusModal.Content>
  </FocusModal>
}
