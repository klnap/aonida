import { isDocumentId } from "../../models/identity.js"
import type { OperationOutcome, ErrorCode, FieldIssue, FieldValidation, OperationErrorReason, OperationMessage, OperationParameters } from "../../errors.js"
import type { JsonValue } from "../../models/types.js"
import type { DashboardField, DashboardModel } from './types.js'

export function humanize(value: string): string { return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').replace(/^./, char => char.toUpperCase()) }

export function defaultCollectionSort(model: Pick<DashboardModel, 'timestamps'>) {
  if (model.timestamps?.updatedAt !== false) return '-updatedAt'
  return model.timestamps.createdAt !== false ? '-createdAt' : 'id'
}

export const collectionBatchLimit = 50
const numericFieldTypes = ['number', 'integer', 'percentage', 'slider', 'rating', 'duration']

export function isNumericCollectionField(field: DashboardField): boolean {
  return numericFieldTypes.includes(field.type)
}

const numericFilterOperators = ['eq', 'gt', 'gte', 'lt', 'lte'] as const
export type NumericFilterOperator = typeof numericFilterOperators[number]

export function readNumericCollectionFilter(raw: string, field: DashboardField) {
  const [operator, operand, extra] = raw.includes(':') ? raw.split(':') : ['eq', raw]
  if (!numericFilterOperators.some(item => item === operator) || !operand?.trim() || extra !== undefined) return
  const scale = field.type === 'duration' ? field.unit === 'hours' ? 3600 : field.unit === 'minutes' ? 60 : 1 : 1
  const value = Number(operand) * scale
  if (!Number.isFinite(value) || field.min !== undefined && value < field.min || field.max !== undefined && value > field.max) return
  if (field.type === 'integer' && !Number.isSafeInteger(value) || field.type === 'percentage' && (value < 0 || value > 100) || field.type === 'rating' && (!Number.isInteger(value) || value < 0 || value > (field.max ?? 5))) return
  return { operator: operator as NumericFilterOperator, value }
}

export function canFilterCollectionField(field: DashboardField): boolean {
  return !field.admin?.condition && !field.hasMany && field.trackChanges !== false &&
    (['text', 'textarea', 'identifier', 'email', 'telephone', 'url', 'slug', 'color', 'icon', 'checkbox', ...numericFieldTypes, 'date', 'datetime'].includes(field.type) ||
      field.type === 'select' && Boolean(field.options?.length) ||
      field.type === 'relationship' && Boolean(field.relationTo))
}

export function canSortCollectionField(field: DashboardField): boolean {
  return !field.admin?.condition && field.type !== 'computed' && !['json', 'richText'].includes(field.dataType) && !['group', 'blocks', 'array'].includes(field.type) &&
    !(field.type === 'relationship' && field.hasMany)
}

export function collectionSortFields(fields: readonly DashboardField[], prefix = ''): { id: string; label: string }[] {
  return fields.flatMap(field => {
    const label = prefix + (field.label ?? humanize(field.name))
    if (field.type === 'group') return collectionSortFields(field.fields ?? [], `${label} › `)
    return canSortCollectionField(field) ? [{ id: field.path, label }] : []
  })
}

export function isCollectionFilterValue(field: DashboardField, value: string): boolean {
  if (!value.trim()) return false
  if (isNumericCollectionField(field)) return Boolean(readNumericCollectionFilter(value, field))
  if (field.type === 'select') return Boolean(field.options?.some(option => option.value === value))
  if (field.type === 'checkbox') return value === 'true' || value === 'false'
  if (field.type === 'relationship') return isDocumentId(value)
  if (field.type === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const date = new Date(`${value}T00:00:00Z`)
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  }
  if (field.type === 'datetime') return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))
  return true
}

export function supportsTrash(model: Pick<DashboardModel, 'singleton' | 'upload'>): boolean {
  return !model.singleton && !model.upload
}

export function replaceableText(field: DashboardField): boolean {
  return !field.admin?.condition && !field.unique && !field.hasMany && field.trackChanges !== false &&
    ['text', 'textarea', 'email', 'telephone', 'url', 'markdown', 'richText'].includes(field.type) &&
    !/slug|url|password|secret|token|^(id|code)$|(?:external|technical|reference).*id$/i.test(field.name)
}

export type CollectionChange =
  | { kind: 'set'; field: string; value: JsonValue; locale?: string }
  | { kind: 'replace'; field: string; find: string; replacement: string; caseSensitive: boolean; locale?: string }
  | { kind: 'publish' | 'unpublish' | 'publish-all' | 'trash'; locale?: string }
export const collectionOutcomes = ['ready', 'completed', 'unchanged', 'failed', 'conflict', 'blocked', 'not-processed', 'unknown'] as const
export type CollectionOutcome = typeof collectionOutcomes[number]
export type CollectionOutcomeReason = 'draftUnavailable' | 'reviewStale' | 'translationRequired' | 'storedValueTooLarge' |
  'proposedValueTooLarge' | 'invalidProposedValue' | 'noLocaleDraft' | 'impactUnavailable' | 'executionInterrupted'

export interface CollectionChangeRecord {
  id: string
  title: string
  status: CollectionOutcome
  message?: string
  reason?: CollectionOutcomeReason
  outcome?: OperationOutcome
  errorCode?: ErrorCode
  errorReason?: OperationErrorReason
  params?: OperationParameters
  presentation?: OperationMessage
  validation?: FieldValidation
  issues?: readonly FieldIssue[]
  before?: JsonValue
  after?: JsonValue
  matches?: number
  locales?: readonly string[]
  sharedImpact?: boolean
}
export interface CollectionChangePreview { token: string; records: readonly CollectionChangeRecord[] }

/** Static model and actor restrictions. Document state and record grants still apply. */
export function dashboardActions(model: DashboardModel) {
  const { access, publishing, singleton, upload } = model
  const actions = model.lifecycle?.actions
  const create = actions?.create !== false && access?.create !== false && (!upload || access?.mediaUpload !== false)
  const update = actions?.update !== false && access?.update !== false
  return {
    create, update,
    delete: actions?.delete !== false && (upload ? access?.mediaDelete !== false : access?.trash !== false),
    duplicate: create && publishing && !singleton && !upload && actions?.duplicate !== false,
    publish: publishing && actions?.publish !== false && access?.publication !== false,
    unpublish: publishing && actions?.unpublish !== false && access?.unpublish !== false,
    discardDraft: publishing && actions?.discardDraft !== false && access?.discard !== false,
    restore: update && actions?.restore !== false,
  }
}
