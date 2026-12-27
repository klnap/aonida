import { resolveDashboardText } from 'aonida/models/i18n'
import { createHash } from 'node:crypto'
import type { CompiledField } from "aonida/models/schema"
import type { JsonValue } from 'aonida/models'
import { OperationError } from "aonida/errors"
import type { FieldIssue } from "aonida/errors"
import type { RichTextFeatureRegistry } from './rich-text/features.js'
import { isRichTextRequiredValue } from './rich-text/validation.js'
import { validateValue } from './validation.js'
import { conditionValue, evaluateCondition } from './field-condition.js'

export function fieldRecord(value: unknown): Readonly<Record<string, JsonValue>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, JsonValue>> : {}
}

export function fieldValue(data: unknown, path: string): JsonValue | undefined {
  return path.split('.').reduce<JsonValue | undefined>((value, segment) => {
    return Array.isArray(value) ? value[Number(segment)] : fieldRecord(value)[segment]
  }, data as JsonValue)
}

/** Convert validator indexes to persisted row identities before returning editorial issues. */
export function stableFieldPath(data: unknown, path: string): string {
  let value = data
  let result = ''
  for (const match of path.matchAll(/([A-Za-z][A-Za-z0-9]*)|\[(\d+)\]|\[([^\]]+)\]/g)) {
    if (match[1]) {
      result += result ? `.${match[1]}` : match[1]
      value = fieldRecord(value)[match[1]]
    } else {
      const row = match[2] ? (Array.isArray(value) ? value[Number(match[2])] : undefined)
        : Array.isArray(value) ? value.find(item => fieldRecord(item).id === match[3]) : undefined
      const id = fieldRecord(row).id
      if (typeof id !== 'string') return result
      result += `[${id}]`
      value = row
    }
  }
  return result
}

/** Arrays and blocks own their locale-specific structure, including stable row identities. */
export function localizedFields(fields: readonly CompiledField[], reviewable = false): readonly CompiledField[] {
  return fields.flatMap(field => {
    if (field.type === 'computed' || field.type === 'generated') return []
    if (reviewable && (field.encrypted || !field.trackChanges || field.type !== 'group' && !canReview(field))) return []
    if (field.type === 'group') return localizedFields(field.fields ?? [], reviewable)
    return field.localized ? [field] : []
  })
}

function canReview(field: CompiledField): boolean {
  if (!field.trackChanges) return false
  return (field.fields ?? []).every(child => child.trackChanges && canReview(child)) &&
    (field.blocks ?? []).every(block => block.fields.every(child => child.trackChanges && canReview(child)))
}

export function meaningful(field: CompiledField, value: JsonValue | undefined): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'boolean' || typeof value === 'number') return true
  if (field.type === 'richText') return isRichTextRequiredValue(value)
  if (Array.isArray(value)) {
    if (field.type !== 'array' && field.type !== 'blocks') return value.length > 0
    return value.some(item => {
      const row = fieldRecord(item)
      const children = field.type === 'blocks' ? field.blocks?.find(block => block.id === row.type)?.fields : field.fields
      return (children ?? []).some(child => meaningful(child, row[child.name]))
    })
  }
  if (field.type === 'group') return (field.fields ?? []).some(child => meaningful(child, fieldRecord(value)[child.name]))
  return Object.keys(value).length > 0
}

export function hasLocalizedContent(fields: readonly CompiledField[], data: Readonly<Record<string, JsonValue>>): boolean {
  return localizedFields(fields).some(field => meaningful(field, fieldValue(data, field.path)))
}

export function overlayFields(shared: Readonly<Record<string, JsonValue>>, localized: Readonly<Record<string, JsonValue>>, fields: readonly CompiledField[]): Record<string, JsonValue> {
  const values: Record<string, JsonValue> = {}
  for (const field of fields) {
    const value = field.type === 'group' ? overlayFields(fieldRecord(shared[field.name]), fieldRecord(localized[field.name]), field.fields ?? [])
      : (field.localized ? localized : shared)[field.name]
    if (value !== undefined && (field.type !== 'group' || Object.keys(fieldRecord(value)).length)) values[field.name] = value
  }
  return values
}

export function localizationReadiness(fields: readonly CompiledField[], data: Readonly<Record<string, JsonValue>>, options: {
  documentId: string; locale?: string; scope: 'localized' | 'shared'; richText?: RichTextFeatureRegistry | undefined
  validateCustomField?: ((field: CompiledField, value: JsonValue, path: string) => import("../../aonida/src/errors.js").OperationMessage | undefined) | undefined
}): { required: number; complete: number; issues: FieldIssue[] } {
  const issues: FieldIssue[] = []
  let required = 0
  let complete = 0
  const visit = (definitions: readonly CompiledField[], values: Readonly<Record<string, JsonValue>>, prefix: string, parentActive: boolean): void => {
    for (const field of definitions) {
      if (field.type === 'computed' || field.type === 'generated') continue
      const path = prefix ? `${prefix}.${field.name}` : field.name
      const value = values[field.name]
      const condition = field.admin?.condition
      const active = parentActive && (options.scope === 'shared' || !condition || evaluateCondition(condition, leaf => conditionValue(leaf, values, data)))
      if (field.type === 'group') {
        visit(field.fields ?? [], fieldRecord(value), path, active)
        continue
      }
      if (field.localized !== (options.scope === 'localized')) continue
      const label = resolveDashboardText(field.label, 'en') ?? field.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').replace(/^./, char => char.toUpperCase())
      const requiredHere = field.required && active
      if (requiredHere) required++
      let missing = value === undefined || value === null && !field.nullable
      if (field.dataType === 'string' || field.type === 'richText' || field.type === 'relationship' || field.type === 'array' || field.type === 'blocks') {
        missing ||= !(value === null && field.nullable) && !meaningful(field, value)
      }
      const issue = (at: string, code: FieldIssue['code'], message: string, validation?: import("../../aonida/src/errors.js").FieldValidation) => issues.push({
        documentId: options.documentId, field: at, scope: options.scope, ...(options.locale ? { locale: options.locale } : {}), code,
        ...(validation ? { validation: { ...validation, path: at } } : {}), message,
      })
      const before = issues.length
      if (requiredHere && missing) issue(path, 'REQUIRED_FIELD', `${label} is required.`, { path, reason: 'required' })
      if (value !== undefined) {
        try {
          validateValue(field, value, path, {
            complete: false, defaults: false, richText: options.richText, validateCustomField: options.validateCustomField, normalizeRichTextIds: false, conditionRoot: data,
          })
        } catch (error) {
          const validation = error instanceof OperationError ? error.validation : undefined
          const at = validation?.path ? stableFieldPath(data, validation.path) : path
          const message = error instanceof OperationError ? error.message.replace(/^\[[A-Z_]+\] /, '') : `${label} is invalid.`
          issue(at, validation?.reason === 'required' ? 'REQUIRED_FIELD' : 'INVALID_FIELD', message,
            validation ? { ...validation, path: at } : undefined)
          continue
        }
      }
      if (requiredHere && before === issues.length) complete++
      if (active && Array.isArray(value) && (field.type === 'array' || field.type === 'blocks')) {
        value.forEach(item => {
          const row = fieldRecord(item)
          const children = field.type === 'array' ? field.fields : field.blocks?.find(block => block.id === row.type)?.fields
          visit(children ?? [], row, typeof row.id === 'string' ? `${path}[${row.id}]` : path, true)
        })
      }
    }
  }
  visit(fields, data, '', true)
  return { required, complete, issues }
}

function canonical(value: JsonValue | undefined): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const record = fieldRecord(value)
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

/** Ignore editor identity metadata while retaining ordering and content semantics. */
function comparable(field: CompiledField, value: JsonValue): JsonValue {
  if (field.type === 'richText') return richTextContent(value)
  if (field.type === 'group') {
    const input = fieldRecord(value)
    const result: Record<string, JsonValue> = {}
    for (const child of field.fields ?? []) {
      const item = input[child.name]
      if (item !== undefined) result[child.name] = comparable(child, item)
    }
    return result
  }
  if (!Array.isArray(value) || (field.type !== 'array' && field.type !== 'blocks')) return value
  return value.map(value => {
    const row = fieldRecord(value)
    const block = field.blocks?.find(block => block.id === row.type)
    const result: Record<string, JsonValue> = block ? { type: block.id } : {}
    for (const child of block?.fields ?? field.fields ?? []) {
      const item = row[child.name]
      if (item !== undefined) result[child.name] = comparable(child, item)
    }
    return result
  })
}

function richTextContent(value: JsonValue): JsonValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const node = fieldRecord(value)
  const { id: _internalIdentity, ...attrs } = fieldRecord(node.attrs)
  const result = { ...node }
  if (node.attrs !== undefined) {
    if (Object.keys(attrs).length) result.attrs = attrs
    else delete result.attrs
  }
  if (Array.isArray(node.content)) result.content = node.content.map(richTextContent)
  return result
}

export function sourceBaseline(field: CompiledField, value: JsonValue | undefined): string | undefined {
  if (value === undefined || !meaningful(field, value)) return undefined
  return createHash('sha256').update(canonical(comparable(field, value))).digest('hex')
}

/** One unit per reviewable leaf, including a whole ordered array, block list or rich text value. */
export function translationCoverage(
  fields: readonly CompiledField[], data: Readonly<Record<string, JsonValue>>,
  baselines: ReadonlyMap<string, string | undefined>,
  reviews: Readonly<Record<string, import('./types.js').TranslationReviewState>>,
) {
  const eligible = new Set(localizedFields(fields, true))
  const result = { applicable: 0, translated: 0, reviewed: 0, outdated: 0, unreviewed: 0 }
  function visit(definitions: readonly CompiledField[], values: Readonly<Record<string, JsonValue>>) {
    for (const field of definitions) {
      const condition = field.admin?.condition
      if (condition && !evaluateCondition(condition, leaf => conditionValue(leaf, values, data))) continue
      const value = values[field.name]
      if (field.type === 'group') {
        visit(field.fields ?? [], fieldRecord(value))
        continue
      }
      if (!eligible.has(field)) continue
      const present = meaningful(field, value)
      if (!present && !field.required && !baselines.get(field.path)) continue
      result.applicable++
      if (!present) continue
      result.translated++
      switch (reviews[field.path]?.status) {
        case 'up-to-date': result.reviewed++; break
        case 'review-needed': result.outdated++; break
        case 'not-reviewed': result.unreviewed++; break
      }
    }
  }
  visit(fields, data)
  return result
}
