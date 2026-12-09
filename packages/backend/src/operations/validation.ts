import { normalizeKebabCase } from '../kebab-case.js'
import { isSafeRichTextUrl } from '../rich-text/url.js'
import { conditionValue, matchesCondition } from './field-condition.js'
import { normalizeAssetUsage } from '../media/usage.js'
import { OperationError } from '../errors.js'
import type { FieldValidation } from '../errors.js'
import { createArrayItemId, createBlockInstanceId, createTableColumnId, createTableRowId } from '../identity.js'
import type { CompiledField } from '../schema.js'
import type { JsonValue } from '../types.js'
import type { RichTextFeatureRegistry } from '../rich-text/features.js'
import { isRichTextRequiredValue, validateAndNormalizeRichText } from '../rich-text/validation.js'
import { normalizeMediaFraming } from '../media/framing.js'

const protectedKeys = new Set(['id', 'localeId', 'locale', 'parentId', 'documentId', 'createdAt', 'updatedAt', 'singletonKey'])

export interface SplitDocumentData {
  readonly document: Record<string, JsonValue>
  readonly locale: Record<string, JsonValue>
}

interface ValidationOptions {
  readonly complete: boolean
  readonly defaults: boolean
  readonly generateIdentifiers?: boolean
  readonly richText?: RichTextFeatureRegistry | undefined
  readonly normalizeRichTextIds?: boolean | undefined
  readonly normalizeRichTextAnchors?: boolean | undefined
  readonly conditionRoot?: Readonly<Record<string, unknown>> | undefined
  readonly validateCustomField?: ((field: CompiledField, value: JsonValue, path: string) => import('../errors.js').OperationMessage | undefined) | undefined
}

export function splitAndValidateDocument(fields: readonly CompiledField[], input: unknown, options: ValidationOptions & {
  scopes?: readonly ('document' | 'localized')[]
  respectConditions?: boolean
}): SplitDocumentData {
  const record = asRecord(input, 'Document data')
  assertKnownFields(fields, record, 'Document data')
  const validation = options.respectConditions ? { ...options, conditionRoot: record } : options
  const document = options.scopes && !options.scopes.includes('document') ? {} : projectFields(fields, record, 'document', validation, 'document')
  const locale = options.scopes && !options.scopes.includes('localized') ? {} : projectFields(fields, record, 'localized', validation, 'document')
  return { document, locale }
}

export function assertInputScope(fields: readonly CompiledField[], input: unknown, scope: 'document' | 'localized'): void {
  const record = asRecord(input, 'Document data')
  assertKnownFields(fields, record, 'Document data')
  for (const field of fields) {
    if (!Object.hasOwn(record, field.name)) continue
    const value = record[field.name]
    if (field.type === 'group') {
      if (value !== null && isRecord(value)) assertInputScope(field.fields ?? [], value, scope)
    } else if (field.localized !== (scope === 'localized')) {
      throw invalid(`document.${field.name}`, `field belongs to the ${field.localized ? 'localized' : 'parent'} scope`, { reason: 'wrongScope' })
    }
  }
}

function projectFields(fields: readonly CompiledField[], input: Readonly<Record<string, unknown>>, scope: 'document' | 'localized', options: ValidationOptions, path: string): Record<string, JsonValue> {
  const output: Record<string, JsonValue> = {}
  for (const field of fields) {
    const condition = field.admin?.condition
    const active = scope !== 'localized' || !options.conditionRoot || !condition || matchesCondition(conditionValue(condition, input, options.conditionRoot), condition)
    const fieldOptions = active ? options : { ...options, complete: false }
    const supplied = Object.hasOwn(input, field.name)
    if (field.type === 'group') {
      const defaultValue = options.defaults && isRecord(field.defaultValue) ? field.defaultValue : undefined
      const raw = supplied ? input[field.name] : defaultValue
      if (supplied && raw === null) throw invalid(`${path}.${field.name}`, 'group cannot be null', { reason: 'invalidObject' })
      if (raw !== undefined && !isRecord(raw)) throw invalid(`${path}.${field.name}`, 'group value must be an object', { reason: 'invalidObject' })
      if (field.required && fieldOptions.complete && raw === undefined && hasFieldsInScope(field.fields ?? [], scope)) throw invalid(`${path}.${field.name}`, 'required group is missing', { reason: 'required' })
      if (hasFieldsInScope(field.fields ?? [], scope)) {
        const merged = mergeRecords(defaultValue, isRecord(raw) ? raw : undefined)
        assertKnownFields(field.fields ?? [], merged, `${path}.${field.name}`)
        const nested = projectFields(field.fields ?? [], merged, scope, fieldOptions, `${path}.${field.name}`)
        if (Object.keys(nested).length > 0) output[field.name] = nested
      }
      continue
    }
    if (field.localized !== (scope === 'localized')) continue
    let value = supplied ? input[field.name] : undefined
    if (!supplied && options.generateIdentifiers && field.identifierFrom) {
      const source = fields.find(candidate => candidate.name === field.identifierFrom)
      value = Object.hasOwn(input, field.identifierFrom) ? input[field.identifierFrom] : source?.defaultValue
      if (typeof value !== 'string') throw invalid(`${path}.${field.name}`, 'provide an identifier or fill in its source field', { reason: 'identifierSourceMissing' })
    }
    if (!supplied && options.defaults && field.defaultValue !== undefined) value = field.defaultValue
    if (value === undefined) {
      if (fieldOptions.complete && field.required) throw invalid(`${path}.${field.name}`, 'required value is missing', { reason: 'required' })
      continue
    }
    if (value === null && field.required && fieldOptions.complete) throw invalid(`${path}.${field.name}`, 'required value cannot be null', { reason: 'required' })
    if (fieldOptions.complete && field.required && field.type === 'richText' && !isRichTextRequiredValue(value)) throw invalid(`${path}.${field.name}`, 'required rich text content is empty', { reason: 'required' })
    output[field.name] = validateValue(field, value, `${path}.${field.name}`, fieldOptions)
  }
  return output
}

export function validateValue(field: CompiledField, value: unknown, path: string, options: ValidationOptions): JsonValue {
  if (field.type === 'identifier') {
    const identifier = typeof value === 'string' ? normalizeKebabCase(value) : ''
    if (!identifier || [...identifier].length > 128) {
      throw invalid(path, 'identifier must contain letters or numbers and be at most 128 characters after normalization', { reason: 'invalidIdentifier' })
    }
    return identifier
  }
  if (value === null) return null
  if (field.type === 'group') {
    const record = asRecord(value, path)
    assertKnownFields(field.fields ?? [], record, path)
    return projectFields(field.fields ?? [], record, field.localized ? 'localized' : 'document', options, path)
  }
  if (field.type === 'array') {
    if (!Array.isArray(value)) throw invalid(path, 'expected an array', { reason: 'invalidList' })
    assertRows(field, value.length, path)
    const ids = new Set<string>()
    return value.map((item, index) => {
      const record = asRecord(item, `${path}[${index}]`)
      const id = typeof record.id === 'string' ? record.id : createArrayItemId()
      assertPrefixedId(id, 'itm', `${path}[${index}].id`)
      if (ids.has(id)) throw invalid(path, `duplicate array item id "${id}"`, { reason: 'duplicateItem' })
      ids.add(id)
      const content = withoutKeys(record, new Set(['id']))
      assertKnownFields(field.fields ?? [], content, `${path}[${index}]`)
      const values = projectFields(field.fields ?? [], content, field.localized ? 'localized' : 'document', options, `${path}[${index}]`)
      return { id, ...values }
    })
  }
  if (field.type === 'blocks') {
    if (!Array.isArray(value)) throw invalid(path, 'expected an array of blocks', { reason: 'invalidList' })
    assertRows(field, value.length, path)
    const ids = new Set<string>()
    return value.map((item, index) => {
      const record = asRecord(item, `${path}[${index}]`)
      if (typeof record.type !== 'string') throw invalid(`${path}[${index}].type`, 'block type is required', { reason: 'invalidBlock' })
      const block = field.blocks?.find(candidate => candidate.id === record.type)
      if (!block) throw invalid(`${path}[${index}].type`, `unknown block type "${record.type}"`, { reason: 'invalidBlock' })
      const id = typeof record.id === 'string' ? record.id : createBlockInstanceId()
      assertPrefixedId(id, 'blk', `${path}[${index}].id`)
      if (ids.has(id)) throw invalid(path, `duplicate block instance id "${id}"`, { reason: 'duplicateItem' })
      ids.add(id)
      const content = withoutKeys(record, new Set(['id', 'type']))
      assertKnownFields(block.fields, content, `${path}[${index}]`)
      const values = projectFields(block.fields, content, field.localized ? 'localized' : 'document', options, `${path}[${index}]`)
      return { id, type: block.id, ...values }
    })
  }
  if (field.type === 'table') return validateTableValue(field, value, path, options)

  switch (field.dataType) {
    case 'string':
      if (typeof value !== 'string') throw invalid(path, 'expected a string', { reason: 'expectedText' })
      if (field.minLength !== undefined && value.length < field.minLength) throw invalid(path, `must have at least ${field.minLength} characters`, { reason: 'minLength', limit: field.minLength })
      if (field.maxLength !== undefined && value.length > field.maxLength) throw invalid(path, `must have at most ${field.maxLength} characters`, { reason: 'maxLength', limit: field.maxLength })
      if (field.type === 'link' && value !== '' && !isSafeRichTextUrl(value)) throw invalid(path, 'link must be a safe URL or a supported content reference', { reason: 'invalidLink' })
      if (field.type === 'select' && !field.options?.some(option => option.value === value)) throw invalid(path, 'value is not a configured select option', { reason: 'invalidOption' })
      break
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid(path, 'expected a finite number', { reason: 'expectedNumber' })
      if (field.min !== undefined && value < field.min) throw invalid(path, `must be at least ${field.min}`, { reason: 'minValue', limit: field.min })
      if (field.max !== undefined && value > field.max) throw invalid(path, `must be at most ${field.max}`, { reason: 'maxValue', limit: field.max })
      break
    case 'boolean':
      if (typeof value !== 'boolean') throw invalid(path, 'expected a boolean', { reason: 'expectedBoolean' })
      break
    case 'date':
      if (typeof value !== 'string' || !isDate(value)) throw invalid(path, 'expected a valid YYYY-MM-DD date', { reason: 'invalidDate' })
      break
    case 'datetime':
      if (typeof value !== 'string' || !isDateTime(value)) throw invalid(path, 'expected an ISO date-time with a timezone', { reason: 'invalidDateTime' })
      break
    case 'json':
      if (field.type === 'assetUsage') {
        try {
          const usage = normalizeAssetUsage(value)
          if (usage.model !== field.relationTo) throw new TypeError('Asset belongs to a different upload collection.')
          return usage as unknown as JsonValue
        } catch (error) {
          throw invalid(path, error instanceof Error ? error.message : 'invalid asset usage', { reason: 'invalidMediaUsage' })
        }
      }
      if (field.type === 'mediaFraming') {
        try { return normalizeMediaFraming(value) as JsonValue }
        catch (error) { throw invalid(path, error instanceof Error ? error.message : 'invalid media framing', { reason: 'invalidMediaFraming' }) }
      }
      if (!isJsonValue(value)) throw invalid(path, 'expected a JSON value', { reason: 'invalidJson' })
      break
    case 'richText':
      try {
        return validateCustomValue(field,
          validateAndNormalizeRichText(value, options.richText?.resolve(field.richTextFeatures, field.excludedRichTextFeatures) ?? [], { normalizeIds: options.normalizeRichTextIds !== false, ...(options.normalizeRichTextAnchors === undefined ? {} : { normalizeAnchors: options.normalizeRichTextAnchors }) }) as JsonValue,
          path, options)
      } catch (error) {
        throw invalid(path, error instanceof Error ? error.message : 'invalid ProseMirror document', { reason: 'invalidRichText' })
      }
    case 'relationship':
      if (value === null && !field.hasMany) return null
      if (field.hasMany) {
        if (!Array.isArray(value) || !value.every(target => typeof target === 'string')) throw invalid(path, 'expected an array of document IDs', { reason: 'invalidReferenceShape' })
        const ids = value as string[]
        for (const [index, id] of ids.entries()) assertPrefixedId(id, 'doc', `${path}[${index}]`)
        if (new Set(ids).size !== ids.length) throw invalid(path, 'relationship target IDs must be unique', { reason: 'duplicateReference' })
        return validateCustomValue(field, ids, path, options)
      }
      if (typeof value !== 'string') throw invalid(path, 'expected a document ID or null', { reason: 'invalidReferenceShape' })
      assertPrefixedId(value, 'doc', path)
      break
    case 'group': case 'array': case 'blocks':
      throw invalid(path, `unsupported value type "${field.dataType}"`, { reason: 'unsupportedValue' })
  }
  return validateCustomValue(field, value as JsonValue, path, options)
}

const tableColumnTypes = new Set(['text', 'textarea', 'number', 'checkbox', 'select', 'date', 'datetime', 'link'])
const tableColumnConfigKeys = new Set(['id', 'label', 'type', 'required', 'min', 'max', 'minLength', 'maxLength', 'options'])

function validateTableValue(field: CompiledField, value: unknown, path: string, options: ValidationOptions): JsonValue {
  const record = asRecord(value, path)
  const dynamic = field.columns === undefined
  for (const key of Object.keys(record)) if (key !== 'rows' && (dynamic ? key !== 'columns' : true)) {
    throw invalid(`${path}.${key}`, 'unknown table property', { reason: 'unknownField' })
  }
  const columns = dynamic ? validateDynamicColumns(field, record.columns, path, options) : field.columns!
  const rawRows = record.rows
  if (!Array.isArray(rawRows)) throw invalid(`${path}.rows`, 'expected a table row list', { reason: 'invalidList' })
  const maxRows = field.maxRows ?? 1000
  const maxColumns = field.maxColumns ?? 100
  if (rawRows.length > maxRows) throw invalid(`${path}.rows`, `must contain at most ${maxRows} rows`, { reason: 'maxRows', limit: maxRows })
  if (columns.length > maxColumns || columns.length > 100) throw invalid(`${path}.columns`, `must contain at most ${maxColumns} columns`, { reason: 'maxColumns', limit: maxColumns })
  if (rawRows.length * columns.length > 10_000) throw invalid(path, 'table exceeds the 10,000 cell limit', { reason: 'payloadTooLarge' })
  const columnIds = new Set(columns.map(column => column.name))
  const rowIds = new Set<string>()
  const rows = rawRows.map((raw, index) => {
    const rowPath = `${path}.rows[${index}]`
    const row = asRecord(raw, rowPath)
    for (const key of Object.keys(row)) if (key !== 'id' && key !== 'cells') throw invalid(`${rowPath}.${key}`, 'unknown table row property', { reason: 'unknownField' })
    const id = typeof row.id === 'string' ? row.id : options.generateIdentifiers ? createTableRowId() : ''
    assertTableId(id, 'row', `${rowPath}.id`)
    if (rowIds.has(id)) throw invalid(`${rowPath}.id`, `duplicate row identity "${id}"`, { reason: 'duplicateItem' })
    rowIds.add(id)
    const rawCells = asRecord(row.cells, `${rowPath}.cells`)
    for (const key of Object.keys(rawCells)) if (!columnIds.has(key)) throw invalid(`${rowPath}.cells.${key}`, 'unknown table column identity', { reason: 'unknownField' })
    const cells: Record<string, JsonValue> = {}
    for (const column of columns) {
      const cellPath = `${rowPath}.cells.${column.name}`
      const cell = rawCells[column.name] === undefined && options.defaults && !dynamic
        ? column.defaultValue
        : rawCells[column.name]
      if (cell === undefined) {
        if (column.required) throw invalid(cellPath, 'required cell value is missing', { reason: 'required' })
        continue
      }
      if (cell === null && column.required) throw invalid(cellPath, 'required cell value cannot be null', { reason: 'required' })
      cells[column.name] = validateValue(column, cell, cellPath, options)
    }
    return { id, cells }
  })
  const normalized: Record<string, JsonValue> = { rows }
  if (dynamic) normalized.columns = columns.map(column => ({
    id: column.name, label: column.label ?? column.name, type: column.type,
    ...(column.required ? { required: true } : {}),
    ...(column.min !== undefined ? { min: column.min } : {}), ...(column.max !== undefined ? { max: column.max } : {}),
    ...(column.minLength !== undefined ? { minLength: column.minLength } : {}), ...(column.maxLength !== undefined ? { maxLength: column.maxLength } : {}),
    ...(column.options ? { options: column.options.map(option => ({ value: option.value, label: typeof option.label === 'string' ? option.label : option.value })) } : {}),
  } as unknown as JsonValue))
  const size = Buffer.byteLength(JSON.stringify(normalized), 'utf8')
  if (size > 2_000_000) throw invalid(path, 'table content exceeds the 2 MB field limit', { reason: 'payloadTooLarge' })
  return normalized
}

function validateDynamicColumns(field: CompiledField, value: unknown, path: string, options: ValidationOptions): CompiledField[] {
  if (!Array.isArray(value)) throw invalid(`${path}.columns`, 'dynamic table schema must include a columns list', { reason: 'invalidList' })
  const max = field.maxColumns ?? 100
  if (value.length > max) throw invalid(`${path}.columns`, `must contain at most ${max} columns`, { reason: 'maxColumns', limit: max })
  const ids = new Set<string>()
  return value.map((raw, index) => {
    const columnPath = `${path}.columns[${index}]`
    const column = asRecord(raw, columnPath)
    for (const key of Object.keys(column)) if (!tableColumnConfigKeys.has(key)) throw invalid(`${columnPath}.${key}`, 'unsupported dynamic column configuration', { reason: 'unknownField' })
    const id = typeof column.id === 'string' ? column.id : options.generateIdentifiers ? createTableColumnId() : ''
    assertTableId(id, 'col', `${columnPath}.id`)
    if (ids.has(id)) throw invalid(`${columnPath}.id`, `duplicate column identity "${id}"`, { reason: 'duplicateItem' })
    ids.add(id)
    const type = column.type
    if (typeof type !== 'string' || !tableColumnTypes.has(type) || field.allowedColumnTypes && !field.allowedColumnTypes.includes(type as import('../types.js').TableColumnType)) {
      throw invalid(`${columnPath}.type`, `unsupported table column type "${String(type)}"`, { reason: 'invalidColumnType' })
    }
    if (typeof column.label !== 'string' || !column.label.trim() || column.label.length > 120) throw invalid(`${columnPath}.label`, 'column label must contain 1 to 120 characters', { reason: 'invalidColumnLabel' })
    if (column.required !== undefined && typeof column.required !== 'boolean') throw invalid(`${columnPath}.required`, 'required must be a boolean', { reason: 'invalidColumnConfig' })
    const stringType = type === 'text' || type === 'textarea'
    const numericType = type === 'number'
    if (column.min !== undefined && (!numericType || typeof column.min !== 'number' || !Number.isFinite(column.min)) ||
        column.max !== undefined && (!numericType || typeof column.max !== 'number' || !Number.isFinite(column.max)) ||
        typeof column.min === 'number' && typeof column.max === 'number' && column.min > column.max) {
      throw invalid(columnPath, 'min and max must be valid number constraints', { reason: 'invalidColumnConfig' })
    }
    for (const key of ['minLength', 'maxLength'] as const) if (column[key] !== undefined && (!stringType || !Number.isSafeInteger(column[key]) || (column[key] as number) < 0)) {
      throw invalid(`${columnPath}.${key}`, `${key} is only supported as a non-negative integer for text columns`, { reason: 'invalidColumnConfig' })
    }
    if (typeof column.minLength === 'number' && typeof column.maxLength === 'number' && column.minLength > column.maxLength) throw invalid(columnPath, 'minLength cannot exceed maxLength', { reason: 'invalidColumnConfig' })
    let compiledOptions: CompiledField['options']
    if (type === 'select') {
      if (!Array.isArray(column.options) || !column.options.length || column.options.length > 100) throw invalid(`${columnPath}.options`, 'select columns require 1 to 100 options', { reason: 'invalidColumnConfig' })
      const seen = new Set<string>()
      compiledOptions = column.options.map((rawOption, optionIndex) => {
        const option = asRecord(rawOption, `${columnPath}.options[${optionIndex}]`)
        if (Object.keys(option).some(key => key !== 'value' && key !== 'label') || typeof option.value !== 'string' || !option.value.trim() || option.value.length > 120 || seen.has(option.value) || typeof option.label !== 'string' || !option.label.trim() || option.label.length > 120) {
          throw invalid(`${columnPath}.options[${optionIndex}]`, 'select options need unique, non-empty values and labels', { reason: 'invalidColumnConfig' })
        }
        seen.add(option.value)
        return { value: option.value, label: option.label }
      })
    } else if (column.options !== undefined) throw invalid(`${columnPath}.options`, 'options are only supported for select columns', { reason: 'invalidColumnConfig' })
    const dataType = type === 'number' ? 'number' : type === 'checkbox' ? 'boolean' : type === 'date' ? 'date' : type === 'datetime' ? 'datetime' : 'string'
    return { name: id, path: `${field.path}.columns.${id}`, label: column.label, type, dataType, localized: field.localized, required: column.required === true, unique: false, trackChanges: true,
      ...(column.min !== undefined ? { min: column.min as number } : {}), ...(column.max !== undefined ? { max: column.max as number } : {}),
      ...(column.minLength !== undefined ? { minLength: column.minLength as number } : {}), ...(column.maxLength !== undefined ? { maxLength: column.maxLength as number } : {}),
      ...(compiledOptions ? { options: compiledOptions } : {}) }
  })
}

function assertTableId(value: string, prefix: 'row' | 'col', path: string): void {
  if (!new RegExp(`^${prefix}_[0-9a-hjkmnp-tv-z]{26}$`).test(value)) throw invalid(path, `must be a stable ${prefix} identity`, { reason: 'invalidIdentity' })
}

function validateCustomValue(field: CompiledField, value: JsonValue, path: string, options: ValidationOptions): JsonValue {
  const presentation = options.validateCustomField?.(field, value, path)
  if (presentation) throw new OperationError('INVALID_OPERATION', `Invalid value at "${path}".`, {
    validation: { path, reason: 'invalid', presentation },
  })
  return value
}

function assertKnownFields(fields: readonly CompiledField[], input: Readonly<Record<string, unknown>>, path: string): void {
  const known = new Set(fields.map(field => field.name))
  for (const key of Object.keys(input)) {
    if (protectedKeys.has(key)) throw new OperationError('RESERVED_FIELD', `System field "${key}" cannot be supplied at "${path}".`)
    if (!known.has(key)) throw invalid(`${path}.${key}`, 'unknown field', { reason: 'unknownField' })
  }
}

function hasFieldsInScope(fields: readonly CompiledField[], scope: 'document' | 'localized'): boolean {
  return fields.some(field => field.type === 'group'
    ? hasFieldsInScope(field.fields ?? [], scope)
    : field.localized === (scope === 'localized'))
}

function assertRows(field: CompiledField, count: number, path: string): void {
  if (field.minRows !== undefined && count < field.minRows) throw invalid(path, `must contain at least ${field.minRows} rows`, { reason: 'minRows', limit: field.minRows })
  if (field.maxRows !== undefined && count > field.maxRows) throw invalid(path, `must contain at most ${field.maxRows} rows`, { reason: 'maxRows', limit: field.maxRows })
}

function mergeRecords(base?: Readonly<Record<string, unknown>>, override?: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return { ...(base ?? {}), ...(override ?? {}) }
}

function withoutKeys(input: Readonly<Record<string, unknown>>, keys: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([key]) => !keys.has(key)))
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(path, 'expected an object', { reason: 'invalidObject' })
  return value as Record<string, unknown>
}

function isJsonValue(value: unknown, active = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object') return false
  if (active.has(value)) return false
  active.add(value)
  const valid = Array.isArray(value)
    ? value.every(child => isJsonValue(child, active))
    : Object.values(value).every(child => isJsonValue(child, active))
  active.delete(value)
  return valid
}

function assertPrefixedId(value: string, prefix: 'doc' | 'itm' | 'blk', path: string): void {
  if (!new RegExp(`^${prefix}_[0-9a-hjkmnp-tv-z]{26}$`).test(value)) throw invalid(path, `expected a TypeID using the "${prefix}" prefix`, { reason: 'invalidIdentity' })
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
}

function isDateTime(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type ValidationReason<T = FieldValidation> = T extends FieldValidation ? Omit<T, 'path'> : never

function invalid(path: string, reason: string, validation: ValidationReason = { reason: 'invalid' }): OperationError {
  return new OperationError('INVALID_OPERATION', `Invalid value at "${path}": ${reason}.`, { validation: { ...validation, path } })
}
