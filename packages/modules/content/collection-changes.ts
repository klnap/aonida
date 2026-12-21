import { requireLifecycleAction } from 'aonida/models/lifecycle'
import { isDocumentId } from 'aonida/models/identity'
import { createHmac, randomBytes } from 'node:crypto'
import { OperationError } from "aonida/errors"
import type { OperationErrorReason } from "aonida/errors"
import type { CompiledSchema } from "aonida/models/schema"
import type { JsonValue } from 'aonida/models'
import { collectionBatchLimit, replaceableText } from "aonida/contracts/dashboard"
import type { CollectionChange, CollectionChangeRecord } from "aonida/contracts/dashboard"
import type { DashboardModel } from "aonida/contracts/dashboard"
import type { ProjectAPI } from '../localization/localization.js'
import { effectiveModelLocales } from '../localization/localization.js'
import { diffContent } from './diff.js'
import type { ImpactResult } from './integrity-types.js'
import type { RichTextFeatureRegistry } from './rich-text/features.js'
import type { LocalAPI, LocalDocument, OperationContext } from './types.js'
import { validateValue } from './validation.js'

interface CollectionServices {
  readonly schema: Pick<CompiledSchema, 'models'>
  readonly project: Pick<ProjectAPI, 'get'>
  readonly api: Pick<LocalAPI, 'find' | 'getLifecycleMetadata' | 'previewImpact' | 'update' | 'publishAll' | 'unpublish' | 'delete' | 'publish'>
  readonly richText: RichTextFeatureRegistry
}

const textLimit = 12_000
const simpleTypes = new Set(['text', 'number', 'checkbox', 'select', 'date', 'datetime'])
const proseContainers = new Set(['doc', 'paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'listItem',
  'taskList', 'taskItem', 'table', 'tableRow', 'tableCell', 'tableHeader'])
const proseMarks = new Set(['bold', 'italic', 'strike', 'underline'])

function isObject(value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } {
  return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value)
}

function replaceRichText(value: JsonValue, replace: (value: string) => string): JsonValue {
  if (!isObject(value) || value.type !== 'doc') return value
  function visit(node: JsonValue): JsonValue | undefined {
    if (!isObject(node)) return node
    if (node.type === 'text' && typeof node.text === 'string') {
      if (Array.isArray(node.marks) && node.marks.some(mark => !isObject(mark) || typeof mark.type !== 'string' || !proseMarks.has(mark.type))) return node
      const text = replace(node.text)
      return text === node.text ? node : text ? { ...node, text } : undefined
    }
    if (typeof node.type !== 'string' || !proseContainers.has(node.type) || !Array.isArray(node.content)) return node
    const original = node.content
    const children = original.map(visit)
    if (children.every((child, index) => child === original[index])) return node
    return { ...node, content: children.filter((child): child is JsonValue => child !== undefined) }
  }
  return visit(value) ?? value
}

export function collectionChanges(runtime: CollectionServices) {
  const signingKey = randomBytes(32)
  return async (model: DashboardModel, body: Record<string, unknown>, execute: boolean, context: OperationContext) => {
    if (model.singleton || !model.publishing) throw new OperationError('INVALID_OPERATION', 'Collection changes require versioned drafts.', { errorReason: 'bulkRequiresDrafts' })
    const compiled = runtime.schema.models.find(item => item.id === model.id)!
    const ids = body.ids
    if (!Array.isArray(ids) || !ids.length || ids.length > collectionBatchLimit || ids.some(id => typeof id !== 'string' || !isDocumentId(id)) || new Set(ids).size !== ids.length) {
      throw new OperationError('INVALID_OPERATION', `Select 1–${collectionBatchLimit} distinct documents.`, { errorReason: 'bulkSelectionLimit', params: { limit: collectionBatchLimit } })
    }
    const project = await runtime.project.get()
    const localeCodes = effectiveModelLocales(compiled, project)
    const change = parseChange(model, localeCodes, body.change)
    requireLifecycleAction(compiled, change.kind === 'trash' ? 'delete' : change.kind === 'publish-all' ? 'publish' :
      change.kind === 'publish' || change.kind === 'unpublish' ? change.kind : 'update')
    if ((change.kind === 'trash' || change.kind === 'unpublish') && ids.length > 10) {
      throw new OperationError('INVALID_OPERATION', 'Review up to 10 Trash or unpublication targets at a time.', { errorReason: 'bulkDestructiveLimit', params: { limit: 10 } })
    }
    const field = 'field' in change ? compiled.fields.find(item => item.name === change.field)! : undefined
    const locale = change.locale
    const readLocale = locale
    const documents = new Map<string, LocalDocument>()
    // Whole-document Trash and all-locale publication do not have a locale acquisition
    // scope. Their review uses lifecycle metadata and must work when the global default
    // is excluded by this model's Selected policy.
    if (change.kind !== 'trash' && change.kind !== 'publish-all') {
      const page = await runtime.api.find({ model: model.id, where: { id: { in: ids } }, pagination: { limit: ids.length }, context,
        ...(model.localization !== 'none' ? { ...(readLocale ? { locale: readLocale } : {}), allLocales: true } : {}) })
      for (const item of page.results) documents.set(item.id, item)
    }
    const lifecycle = await runtime.api.getLifecycleMetadata({ model: model.id, ids, context, ...(locale ? { locale } : {}) })
    const versions = new Map(lifecycle.map(item => [item.id, item]))
    const replacement = change.kind === 'replace' ? new RegExp(change.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), change.caseSensitive ? 'gu' : 'giu') : undefined
    const impacts = new Map<string, ImpactResult>()
    const records: CollectionChangeRecord[] = []
    for (const id of ids) records.push(await reviewTarget(id))
    async function reviewTarget(id: string): Promise<CollectionChangeRecord> {
      const row = documents.get(id)
      const metadata = versions.get(id)
      const titleValue = row && model.titleField ? row[model.titleField] : undefined
      const title = typeof titleValue === 'string' && titleValue.trim() ? titleValue : id
      const localeFreeOperation = change.kind === 'trash' || change.kind === 'publish-all'
      if ((!row && !localeFreeOperation) || !metadata) return { id, title, status: 'blocked', reason: 'draftUnavailable', message: 'Draft is unavailable.' }
      if (row && row.version !== metadata.version) return { id, title, status: 'conflict', reason: 'reviewStale', message: 'Draft changed during review. Preview again.' }
      const variant = metadata.locales.find(item => item.locale === locale)
      if (field && 'field' in change) {
        if (field.localized && !variant?.working) return { id, title, status: 'blocked', reason: 'translationRequired', message: 'Create this translation explicitly before editing it.' }
        const before = row?.[field.name] as JsonValue | undefined
        const richText = change.kind === 'replace' && field.type === 'richText'
        const length = typeof before === 'string' ? before.length : richText && before != null ? JSON.stringify(before).length : 0
        if (length > textLimit) return { id, title, status: 'blocked', reason: 'storedValueTooLarge', message: 'This value exceeds the collection operation size limit. Open the document to edit it.' }
        let matches = 0
        let projectedLength = length
        const replace = (text: string) => {
          if (change.kind !== 'replace' || !replacement) return text
          return text.replace(replacement, matched => {
            matches++
            projectedLength += change.replacement.length - matched.length
            return projectedLength <= textLimit ? change.replacement : matched
          })
        }
        const after = change.kind === 'set' ? change.value : richText && before != null ? replaceRichText(before, replace)
          : typeof before === 'string' ? replace(before) : before
        if (projectedLength > textLimit || (typeof after === 'string' ? after.length > textLimit : richText && after != null && JSON.stringify(after).length > textLimit)) {
          return { id, title, status: 'blocked', reason: 'proposedValueTooLarge', message: 'The proposed text exceeds the collection operation size limit.',
            ...(change.kind === 'replace' ? { matches } : {}) }
        }
        try {
          if (after !== undefined) validateValue(field, after, field.path, {
            complete: false, defaults: false, richText: runtime.richText, normalizeRichTextIds: false,
          })
        } catch (error) {
          return { id, title, status: 'blocked', reason: 'invalidProposedValue',
            ...(error instanceof OperationError ? { errorCode: error.code } : {}),
            ...(error instanceof OperationError && error.errorReason ? { errorReason: error.errorReason } : {}),
            ...(error instanceof OperationError && error.validation ? { validation: error.validation } : {}),
            ...(error instanceof OperationError && error.params ? { params: error.params } : {}),
            ...(error instanceof OperationError && error.presentation ? { presentation: error.presentation } : {}),
            message: 'The proposed value could not be validated.',
            ...(change.kind === 'replace' ? { matches } : {}) }
        }
        const differs = diffContent({ fields: [field] }, before === undefined ? {} : { [field.name]: before },
          after === undefined ? {} : { [field.name]: after }, { stage: 'draft' }).changes.length > 0
        return { id, title, status: differs ? 'ready' : 'unchanged', ...(before !== undefined ? { before } : {}),
          ...(after !== undefined ? { after } : {}), ...(change.kind === 'replace' ? { matches } : {}) }
      }
      if ('field' in change) throw new OperationError('INVALID_OPERATION', 'The selected field is unavailable.', { errorReason: 'bulkFieldUnavailable' })
      const status = variant?.status ?? metadata.status
      const includeShared = change.kind === 'publish-all' ? metadata.locales.some(item => item.hasSharedChanges)
        : change.kind === 'publish' && Boolean(locale) && metadata.locales.some(item => item.hasSharedChanges)
      const actionable = change.kind === 'trash' ||
        (change.kind === 'unpublish' ? (variant?.published ?? (status === 'published' || status === 'modified'))
          : change.kind === 'publish-all' ? metadata.locales.some(item => item.working && (!item.published || item.hasLocalizedChanges)) || includeShared
          : status === 'draft' || status === 'modified' || Boolean(variant?.hasLocalizedChanges) || includeShared)
      if (change.kind === 'publish' && locale && !variant?.working) return { id, title, status: 'blocked', reason: 'noLocaleDraft', message: 'There is no draft in this locale.' }
      if (!actionable) return { id, title, status: 'unchanged' }
      try {
        const impact = await runtime.api.previewImpact({ model: model.id, id, operation: change.kind, context, ...(locale ? { locale } : {}),
          ...(change.kind === 'publish' || change.kind === 'publish-all' ? { includeShared } : {}) })
        if (impact.version !== metadata.version) return { id, title, status: 'conflict', reason: 'reviewStale', message: 'Draft changed during review. Preview again.' }
        impacts.set(id, impact)
        const issues = [...impact.issues.filter(issue => issue.severity === 'blocking'),
          ...impact.issues.filter(issue => issue.severity !== 'blocking')]
        const reviewMessage = issues.slice(0, 3)
          .map(issue => [issue.locale, issue.field, issue.message].filter(Boolean).join(' · ')).join(' · ')
        return { id, title, status: impact.status === 'ready' || impact.status === 'warnings' ? 'ready' : 'blocked',
          locales: impact.locales, sharedImpact: impact.sharedImpact, ...(reviewMessage ? { message: reviewMessage, issues: issues.slice(0, 3) } : {}) }
      } catch {
        return { id, title, status: 'blocked', reason: 'impactUnavailable', message: 'The operation impact could not be evaluated.' }
      }
    }
    const token = createHmac('sha256', signingKey).update(JSON.stringify([model.id, ids, change, ids.map(id => versions.get(id)?.version),
      ids.map(id => impacts.get(id)?.token), records])).digest('hex')
    if (!execute) return { token, records }
    if (body.token !== token) throw new OperationError('CONCURRENCY_CONFLICT', 'One or more targets changed. Review the operation again.')
    if (records.some(row => row.status === 'ready' && row.sharedImpact) && body.confirmShared !== true) throw new OperationError('INVALID_OPERATION', 'Confirm shared publication effects before applying.', { errorReason: 'publicationNeedsSharedConfirmation' })
    const outcomes: CollectionChangeRecord[] = []
    for (const record of records) {
      if (record.status !== 'ready') { outcomes.push(record); continue }
      const version = versions.get(record.id)!.version
      const target = { model: model.id, id: record.id, expectedVersion: version, context, ...(locale ? { locale } : {}) }
      try {
        let changed: boolean
        if ('field' in change && field) {
          const saved = await runtime.api.update({ ...target, ...(model.localization !== 'none' ? { scope: field.localized ? 'localized' as const : 'shared' as const } : {}),
            data: { [field.name]: record.after ?? null } })
          changed = saved.version !== version
        } else {
          const impact = impacts.get(record.id)!
          const publicationTarget = { ...target, impactToken: impact.token }
          if (change.kind === 'publish-all') {
            changed = (await runtime.api.publishAll({ model: model.id, id: record.id, expectedVersion: version,
              context, confirmShared: record.sharedImpact === true && body.confirmShared === true, impactToken: impact.token })).publishedLocales.length > 0
          } else if (change.kind === 'unpublish') changed = await runtime.api.unpublish(publicationTarget)
          else if (change.kind === 'trash') changed = await runtime.api.delete(publicationTarget)
          else changed = (await runtime.api.publish({ ...publicationTarget, includeShared: record.sharedImpact === true })).version !== version
        }
        outcomes.push({ ...record, status: changed ? 'completed' : 'unchanged' })
      } catch (error) {
        const code = error instanceof OperationError ? error.code : undefined
        const outcome = error instanceof OperationError ? error.outcome : undefined
        const status = outcome === 'unknown' ? 'unknown'
          : outcome === 'committed' ? 'failed' // The follow-up failed. The write must not be replayed.
          : code === 'CONCURRENCY_CONFLICT' || code === 'IMPACT_CHANGED' || code === 'REFERENCE_BUSY' ? 'conflict'
          : code === 'OPERATION_NOT_FOUND' || code === 'RELATIONSHIP_CONFLICT' || code === 'PUBLICATION_VALIDATION_ERROR' ? 'blocked'
          : outcome === 'rolled_back' || outcome === 'not_started' || code === 'VALIDATION_FAILED' || code === 'INVALID_OPERATION' ||
              code === 'INVALID_FIELD' || code === 'UNIQUE_CONFLICT' || code === 'INVALID_LOCALIZATION' ? 'failed' : 'unknown'
        const { issues: _reviewIssues, ...reviewed } = record
        outcomes.push({ ...reviewed, status, ...(outcome ? { outcome } : {}),
          ...(status === 'unknown' ? { reason: 'executionInterrupted' as const } : code ? { errorCode: code } : {}),
          ...(error instanceof OperationError && status !== 'unknown' && error.errorReason ? { errorReason: error.errorReason } : {}),
          ...(error instanceof OperationError && status !== 'unknown' && error.validation ? { validation: error.validation } : {}),
          ...(error instanceof OperationError && status !== 'unknown' && error.issues?.length ? { issues: error.issues } : {}),
          ...(error instanceof OperationError && status !== 'unknown' && error.params ? { params: error.params } : {}),
          ...(error instanceof OperationError && status !== 'unknown' && error.presentation ? { presentation: error.presentation } : {}),
          message: status === 'unknown' ? 'Confirm the current document state before attempting another operation.'
            : outcome === 'committed' ? 'The change committed but a follow-up action failed.' : 'The change could not be applied.' })
      }
    }
    return { token, records: outcomes }
  }
}

function parseChange(model: DashboardModel, locales: readonly string[], input: unknown): CollectionChange {
  const invalid = (message: string, errorReason?: OperationErrorReason): never => {
    throw new OperationError('INVALID_OPERATION', message, errorReason ? { errorReason } : undefined)
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('Select an operation.')
  const source = input as Record<string, unknown>
  const locale = typeof source.locale === 'string' && locales.includes(source.locale) ? source.locale : undefined
  if (source.locale !== undefined && (!locale || model.localization === 'none')) return invalid('Choose a registered locale.', 'localeNotSupported')
  const target = locale ? { locale } : {}
  if (source.kind === 'trash') {
    if (source.locale !== undefined || model.upload || model.singleton) return invalid('Trash requires a logical collection document.', 'singletonTrashUnsupported')
    return { kind: 'trash' }
  }
  if (source.kind === 'publish' || source.kind === 'unpublish' || source.kind === 'publish-all') {
    if ((source.kind === 'publish-all') !== (model.localization !== 'none' && !locale)) return invalid('Specify the intended publication scope.')
    return { kind: source.kind, ...target }
  }
  const field = model.fields.find(item => item.name === source.field)
  if (!field || field.readOnly || field.trackChanges === false || field.unique || field.hasMany || Boolean(locale) !== field.localized || field.name === model.manualOrderField) return invalid('Choose a compatible field and editing scope.', 'bulkFieldUnavailable')
  if (source.kind === 'replace') {
    if (!replaceableText(field) ||
        typeof source.find !== 'string' || !source.find.length || source.find.length > 200 ||
        typeof source.replacement !== 'string' || source.replacement.length > 2_000) return invalid('Choose an editorial text field and a literal search term.', 'bulkReplaceInvalid')
    return { kind: 'replace', field: field.name, find: source.find, replacement: source.replacement, caseSensitive: source.caseSensitive === true, ...target }
  }
  const value = source.value
  if (source.kind !== 'set' || !simpleTypes.has(field.type) ||
      !(value === null && !field.required || typeof value === 'string' && value.length <= 8_000 && ['text', 'select', 'date', 'datetime'].includes(field.type) ||
      typeof value === 'number' && Number.isFinite(value) && field.type === 'number' || typeof value === 'boolean' && field.type === 'checkbox')) {
    return invalid('Enter a supported value or explicitly clear an optional field.', 'bulkValueInvalid')
  }
  return { kind: 'set', field: field.name, value: value as JsonValue, ...target }
}
