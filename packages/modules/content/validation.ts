import { measurementKey } from 'aonida/models/measurement'
import { normalizeKebabCase } from 'aonida/models/kebab-case'
import { isSafeRichTextUrl, parseContentLink } from './rich-text/url.js'
import { conditionValue, evaluateCondition } from './field-condition.js'
import { normalizeAssetUsage } from '../media/usage.js'
import { OperationError } from "aonida/errors"
import type { FieldValidation } from "aonida/errors"
import { createArrayItemId, createBlockInstanceId, createTableColumnId, createTableRowId, isDocumentId } from 'aonida/models/identity'
import type { CompiledField } from "aonida/models/schema"
import type { JsonValue } from 'aonida/models'
import type { RichTextFeatureRegistry } from './rich-text/features.js'
import { isRichTextRequiredValue, validateAndNormalizeRichText } from './rich-text/validation.js'
import { normalizeMediaFraming } from '../media/framing.js'
import { hasFlag } from 'country-flag-icons'
import { compareDecimals, normalizeBigInteger, normalizeDecimal } from 'aonida/models/exact-number'
import { canonicalTelephone, validDate, validDateTime } from 'aonida/models/validation'

const protectedKeys = new Set(['id', 'localeId', 'locale', 'parentId', 'documentId', 'createdAt', 'updatedAt', 'singletonKey'])

export interface SplitDocumentData {
  readonly document: Record<string, JsonValue>
  readonly locale: Record<string, JsonValue>
}

interface ValidationOptions {
  readonly complete: boolean
  /** Group patches merge by key. Lists and blocks replace every row. */
  readonly partial?: boolean
  readonly publication?: boolean
  readonly defaults: boolean
  readonly generateIdentifiers?: boolean
  readonly requireRowIds?: boolean
  readonly allowGenerated?: boolean
  readonly richText?: Pick<RichTextFeatureRegistry, 'resolve'> | undefined
  readonly normalizeRichTextIds?: boolean | undefined
  readonly normalizeRichTextAnchors?: boolean | undefined
  readonly conditionRoot?: Readonly<Record<string, unknown>> | undefined
  readonly siblingValues?: Readonly<Record<string, unknown>> | undefined
  readonly validateCustomField?: ((field: CompiledField, value: JsonValue, path: string) => import("aonida/errors").OperationMessage | undefined) | undefined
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
    if (field.type === 'computed' || field.type === 'generated' && !options.allowGenerated) {
      if (Object.hasOwn(input, field.name)) throw invalid(`${path}.${field.name}`, 'computed values are read-only', { reason: 'invalid' })
      continue
    }
    if (field.type === 'generated' && !Object.hasOwn(input, field.name)) continue
    const condition = field.admin?.condition
    const active = scope !== 'localized' || !options.conditionRoot || !condition || evaluateCondition(condition, leaf => conditionValue(leaf, input, options.conditionRoot))
    const fieldOptions = active ? { ...options, siblingValues: input } : { ...options, complete: false, siblingValues: input }
    const supplied = Object.hasOwn(input, field.name)
    if (options.partial && !supplied) continue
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
    if (!supplied && options.defaults) {
      if (field.defaultFrom && Object.hasOwn(input, field.defaultFrom)) value = input[field.defaultFrom]
      if (value === undefined && field.defaultValue !== undefined) value = field.defaultValue
    }
    if (value === undefined) {
      if (fieldOptions.complete && field.required) throw invalid(`${path}.${field.name}`, 'required value is missing', { reason: 'required' })
      continue
    }
    if (value === null && !field.nullable && field.required && fieldOptions.complete) throw invalid(`${path}.${field.name}`, 'required value cannot be null', { reason: 'required' })
    if (fieldOptions.publication && fieldOptions.complete && field.required) {
      if ((field.type === 'relationship' || field.type === 'polymorphicRelationship') && Array.isArray(value) && !value.length) {
        throw invalid(`${path}.${field.name}`, 'required relationship cannot be empty', { reason: 'required' })
      }
      if (field.dataType === 'string' && typeof value === 'string' && !value.trim()) {
        throw invalid(`${path}.${field.name}`, 'required text cannot be blank', { reason: 'required' })
      }
    }
    if (fieldOptions.complete && field.required && field.type === 'richText' && !isRichTextRequiredValue(value)) throw invalid(`${path}.${field.name}`, 'required rich text content is empty', { reason: 'required' })
    output[field.name] = validateValue(field, value, `${path}.${field.name}`,
      options.partial && (field.type === 'array' || field.type === 'blocks') ? { ...fieldOptions, partial: false } : fieldOptions)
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
    const unique = field.uniqueBy && new Set<string>()
    const ids = new Set<string>()
    return value.map((item, index) => {
      const record = asRecord(item, `${path}[${index}]`)
      const id = typeof record.id === 'string' ? record.id : options.requireRowIds ? '' : createArrayItemId()
      assertPrefixedId(id, 'itm', `${path}[${index}].id`)
      if (ids.has(id)) throw invalid(path, `duplicate array item id "${id}"`, { reason: 'duplicateItem' })
      ids.add(id)
      const content = withoutKeys(record, new Set(['id']))
      assertKnownFields(field.fields ?? [], content, `${path}[${index}]`)
      const values = projectFields(field.fields ?? [], content, field.localized ? 'localized' : 'document', options, `${path}[${index}]`)
      if (unique && field.uniqueBy) {
        const tuple = field.uniqueBy.map(parts => parts.reduce<unknown>((node, part) =>
          isRecord(node) && Object.hasOwn(node, part) ? node[part] : undefined, values))
        if (tuple.every(component => component != null)) {
          const key = JSON.stringify(tuple)
          if (unique.has(key)) throw invalid(`${path}[${index}]`, 'duplicate array key', { reason: 'duplicateItem' })
          unique.add(key)
        }
      }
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
      const id = typeof record.id === 'string' ? record.id : options.requireRowIds ? '' : createBlockInstanceId()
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

  if (field.type === 'telephone' && typeof value === 'string') {
    value = canonicalTelephone(value, field.telephone)
    if (value === undefined) throw invalid(path, 'expected a valid telephone number for an allowed country and number type', { reason: 'invalid' })
  }
  switch (field.dataType) {
    case 'string':
      if (typeof value !== 'string') throw invalid(path, 'expected a string', { reason: 'expectedText' })
      if (field.minLength !== undefined && value.length < field.minLength) throw invalid(path, `must have at least ${field.minLength} characters`, { reason: 'minLength', limit: field.minLength })
      if (field.maxLength !== undefined && value.length > field.maxLength) throw invalid(path, `must have at most ${field.maxLength} characters`, { reason: 'maxLength', limit: field.maxLength })
      if (field.pattern !== undefined && !new RegExp(field.pattern).test(value)) throw invalid(path, 'value does not match the configured pattern', { reason: 'invalid' })
      if (field.type === 'link' && value !== '' && (!isSafeRichTextUrl(value) || field.linkTypes && !allowedLink(field, value))) throw invalid(path, 'link must be a safe URL or a supported content reference', { reason: 'invalidLink' })
      if (['select', 'radioGroup', 'segmentedControl', 'buttonGroup', 'cardSelect'].includes(field.type) && !field.resolveOptions && !choiceOptions(field, options).some(option => option.value === value)) throw invalid(path, 'value is not a configured choice', { reason: 'invalidOption' })
      if (field.type === 'alignment' && !['left', 'center', 'right', 'justify'].includes(value)) throw invalid(path, 'alignment must be left, center, right, or justify', { reason: 'invalid' })
      if (field.type === 'email' && value !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw invalid(path, 'expected a valid email address', { reason: 'invalid' })
      if (field.type === 'url' && value !== '') {
        try { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol)) throw new Error() }
        catch { throw invalid(path, 'expected an absolute HTTP or HTTPS URL', { reason: 'invalid' }) }
      }
      if (field.type === 'externalReference' && value !== '') {
        try {
          const url = new URL(value)
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || field.allowedHosts?.length && !field.allowedHosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) throw new Error()
        } catch { throw invalid(path, 'external reference must be an HTTP(S) URL on an allowed host', { reason: 'invalid' }) }
      }
      if (field.type === 'slug' && value !== '' && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) throw invalid(path, 'expected a lowercase slug using letters, numbers, and hyphens', { reason: 'invalid' })
      if (field.type === 'color') {
        const pattern = field.alpha ? /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i : /^#(?:[\da-f]{3}|[\da-f]{6})$/i
        if (!pattern.test(value) || field.palette && !field.palette.some(color => color.toLowerCase() === value.toLowerCase())) throw invalid(path, 'color is not supported by this field', { reason: 'invalid' })
      }
      if (field.type === 'icon' && value !== '' && !/^Icon[A-Z][A-Za-z0-9]*$/.test(value)) throw invalid(path, 'expected a registered icon name', { reason: 'invalid' })
      if (field.type === 'country' && (!/^[A-Z]{2}$/.test(value) || !hasFlag(value))) throw invalid(path, 'expected a supported uppercase ISO 3166-1 alpha-2 country code', { reason: 'invalid' })
      if (field.type === 'currency' && (!/^[A-Z]{3}$/.test(value) || new Intl.DisplayNames(['en'], { type: 'currency' }).of(value) === value)) throw invalid(path, 'expected a supported uppercase ISO 4217 currency code', { reason: 'invalid' })
      if (field.type === 'timezone') {
        try { new Intl.DateTimeFormat('en', { timeZone: value }) } catch { throw invalid(path, 'expected a supported IANA time zone', { reason: 'invalid' }) }
      }
      if (field.type === 'time' && !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) throw invalid(path, 'expected a 24-hour time such as HH:mm or HH:mm:ss', { reason: 'invalid' })
      if (field.type === 'language' || field.type === 'locale') {
        try { if (Intl.getCanonicalLocales(value).length !== 1) throw new RangeError() }
        catch { throw invalid(path, 'expected a valid BCP 47 language tag', { reason: 'invalid' }) }
      }
      if (field.type === 'code' && field.language === 'json' && value !== '') {
        try { JSON.parse(value) } catch { throw invalid(path, 'expected valid JSON source', { reason: 'invalid' }) }
      }
      break
    case 'bigInteger': {
      if (typeof value !== 'string') throw invalid(path, 'expected an exact integer string', { reason: 'expectedText' })
      const normalized = normalizeBigInteger(value, field.precision ?? 1000)
      if (normalized === undefined || field.minValue !== undefined && BigInt(normalized) < BigInt(field.minValue) || field.maxValue !== undefined && BigInt(normalized) > BigInt(field.maxValue)) throw invalid(path, 'integer is outside the configured precision or bounds', { reason: 'invalid' })
      return validateCustomValue(field, normalized, path, options)
    }
    case 'decimal': {
      if (typeof value !== 'string') throw invalid(path, 'expected an exact decimal string', { reason: 'expectedText' })
      const normalized = normalizeDecimal(value, field.precision ?? 38, field.scale ?? 18, field.roundingMode ?? 'reject')
      if (normalized === undefined || field.minValue !== undefined && compareDecimals(normalized, field.minValue) === -1 || field.maxValue !== undefined && compareDecimals(normalized, field.maxValue) === 1) throw invalid(path, 'decimal is outside the configured precision, scale, rounding, or bounds', { reason: 'invalid' })
      return validateCustomValue(field, normalized, path, options)
    }
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid(path, 'expected a finite number', { reason: 'expectedNumber' })
      if (field.min !== undefined && value < field.min) throw invalid(path, `must be at least ${field.min}`, { reason: 'minValue', limit: field.min })
      if (field.max !== undefined && value > field.max) throw invalid(path, `must be at most ${field.max}`, { reason: 'maxValue', limit: field.max })
      if (field.type === 'integer' && !Number.isSafeInteger(value)) throw invalid(path, 'expected a safe integer', { reason: 'invalid' })
      if (field.type === 'percentage' && (value < 0 || value > 100)) throw invalid(path, 'percentage must be between 0 and 100', { reason: 'invalid' })
      if (field.type === 'slider' && field.min !== undefined && field.step !== undefined && Math.abs((value - field.min) / field.step - Math.round((value - field.min) / field.step)) > 1e-9) throw invalid(path, `value must follow step ${field.step}`, { reason: 'invalid' })
      if (field.type === 'rating' && (!Number.isInteger(value) || value < 0 || value > (field.max ?? 5))) throw invalid(path, `rating must be a whole number from 0 to ${field.max ?? 5}`, { reason: 'invalid' })
      if (field.type === 'duration' && (!Number.isSafeInteger(value) || value < (field.min ?? 0) || field.max !== undefined && value > field.max)) throw invalid(path, 'duration must be a whole number of seconds inside its configured bounds', { reason: 'invalid' })
      if ((field.type === 'number' || field.type === 'percentage') && field.precision !== undefined && Math.abs(value - Number(value.toFixed(field.precision))) > Number.EPSILON * Math.max(1, Math.abs(value)) * 4) throw invalid(path, `value must have at most ${field.precision} decimal places`, { reason: 'invalid' })
      if ((field.type === 'number' || field.type === 'percentage') && field.step !== undefined && field.min !== undefined && Math.abs((value - field.min) / field.step - Math.round((value - field.min) / field.step)) > 1e-9) throw invalid(path, `value must follow step ${field.step}`, { reason: 'invalid' })
      if (field.type === 'integer' && field.step !== undefined && field.min !== undefined && (value - field.min) % field.step !== 0) throw invalid(path, `value must follow step ${field.step}`, { reason: 'invalid' })
      break
    case 'boolean':
      if (typeof value !== 'boolean') throw invalid(path, 'expected a boolean', { reason: 'expectedBoolean' })
      break
    case 'date':
      if (typeof value !== 'string' || !validDate(value)) throw invalid(path, 'expected a valid YYYY-MM-DD date', { reason: 'invalidDate' })
      break
    case 'datetime':
      if (typeof value !== 'string' || !validDateTime(value)) throw invalid(path, 'expected an ISO date-time with a timezone', { reason: 'invalidDateTime' })
      break
    case 'json':
      if (field.measurement) {
        try { measurementKey(value, field.measurement) }
        catch { throw invalid(path, 'expected an allowed measurement within bounds', { reason: 'invalid' }) }
        return value as JsonValue
      }
      if (field.type === 'union') {
        if (!isRecord(value) || Object.keys(value).some(key => key !== 'type' && key !== 'value') || typeof value.type !== 'string' || !field.variants?.some(variant => variant.id === value.type)) throw invalid(path, 'expected a configured tagged union value', { reason: 'invalidObject' })
        const variant = field.variants.find(candidate => candidate.id === value.type)!
        const valid = variant.valueType === 'string' ? typeof value.value === 'string' : variant.valueType === 'number' ? typeof value.value === 'number' && Number.isFinite(value.value) : typeof value.value === 'boolean'
        if (!valid) throw invalid(`${path}.value`, `expected a ${variant.valueType} union value`, { reason: 'invalidObject' })
        return validateCustomValue(field, { type: variant.id, value: value.value } as JsonValue, path, options)
      }
      if (field.type === 'polymorphicRelationship') {
        const values = field.hasMany ? value : [value]
        if (!Array.isArray(values) || values.length > 1000 || values.some(item => !isRecord(item) || Object.keys(item).some(key => key !== 'model' && key !== 'id') || typeof item.model !== 'string' || !field.targets?.includes(item.model) || typeof item.id !== 'string')) throw invalid(path, 'expected references to configured models and valid document IDs', { reason: 'invalidReferenceShape' })
        for (const [index, item] of values.entries()) assertPrefixedId((item as Record<string, unknown>).id as string, 'doc', `${path}[${index}]`)
        const unique = values.map(item => `${(item as Record<string, unknown>).model}/${(item as Record<string, unknown>).id}`)
        if (new Set(unique).size !== unique.length) throw invalid(path, 'polymorphic relationship targets must be unique', { reason: 'duplicateReference' })
        return validateCustomValue(field, (field.hasMany ? values : values[0] ?? null) as JsonValue, path, options)
      }
      if (field.type === 'assetUsage') {
        try {
          const usage = normalizeAssetUsage(value)
          const rule = field.usage
          if (rule && (rule.kind === 'file' || rule.kind === 'audio') && (usage.framing || usage.poster))
            throw new TypeError('Only visual assets support framing or posters.')
          if (rule && (rule.kind === 'image' || rule.kind === 'video')) {
            if (rule.requireAlt && !usage.alt?.trim()) throw new TypeError('Alternative text is required.')
            if (rule.focalPoint === false && usage.framing?.focalPoint || rule.crop === false && usage.framing?.crop)
              throw new TypeError('This field does not allow the supplied framing.')
          }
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
      if (field.type === 'multiSelect' || field.type === 'checkboxGroup') {
        if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && (field.resolveOptions !== undefined || choiceOptions(field, options).some(option => option.value === item))) || new Set(value).size !== value.length) throw invalid(path, 'expected a list of unique configured choices', { reason: 'invalidOption' })
        if ('minSelections' in field && field.minSelections !== undefined && value.length < field.minSelections) throw invalid(path, `select at least ${field.minSelections} choices`, { reason: 'invalid' })
        if ('maxSelections' in field && field.maxSelections !== undefined && value.length > field.maxSelections) throw invalid(path, `select no more than ${field.maxSelections} choices`, { reason: 'invalid' })
        break
      }
      if (field.type === 'primitiveList') {
        const validItem = (item: unknown) => field.itemType === 'string' ? typeof item === 'string' : field.itemType === 'number' ? typeof item === 'number' && Number.isFinite(item) : typeof item === 'boolean'
        if (!Array.isArray(value) || !value.every(validItem)) throw invalid(path, `expected a list of ${field.itemType} values`, { reason: 'invalidList' })
        if (value.length < (field.minItems ?? 0) || value.length > (field.maxItems ?? 1000)) throw invalid(path, 'list length is outside the configured bounds', { reason: 'invalidList' })
        if (field.uniqueItems && new Set(value).size !== value.length) throw invalid(path, 'list values must be unique', { reason: 'duplicateItem' })
        break
      }
      if (field.type === 'tags') {
        if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item.trim() !== '')) throw invalid(path, 'expected a list of non-empty tags', { reason: 'invalidList' })
        if (value.length < (field.minItems ?? 0) || value.length > (field.maxItems ?? 1000)) throw invalid(path, 'tag count is outside the configured bounds', { reason: 'invalidList' })
        if (new Set(value.map(item => (item as string).trim().toLocaleLowerCase())).size !== value.length) throw invalid(path, 'tags must be unique ignoring case', { reason: 'duplicateItem' })
        break
      }
      if (field.type === 'dictionary') {
        if (!isRecord(value)) throw invalid(path, 'expected a key-value object', { reason: 'invalidObject' })
        const entries = Object.entries(value)
        if (entries.length > 1000 || entries.some(([key, item]) => !key.trim() || (field.valueType === 'string' ? typeof item !== 'string' : field.valueType === 'number' ? typeof item !== 'number' || !Number.isFinite(item) : typeof item !== 'boolean'))) throw invalid(path, `expected at most 1000 entries with ${field.valueType} values`, { reason: 'invalidObject' })
        break
      }
      if (field.type === 'dateRange' || field.type === 'dateTimeRange' || field.type === 'timeRange') {
        if (!isRecord(value) || Object.keys(value).some(key => key !== 'start' && key !== 'end') || typeof value.start !== 'string' || typeof value.end !== 'string') throw invalid(path, 'expected a range with start and end values', { reason: 'invalidObject' })
        const valid = field.type === 'dateRange' ? validDate(value.start) && validDate(value.end)
          : field.type === 'dateTimeRange' ? validDateTime(value.start) && validDateTime(value.end)
            : isTime(value.start) && isTime(value.end)
        if (!valid) throw invalid(path, 'range values do not match the configured temporal type', { reason: 'invalid' })
        const start = field.type === 'dateTimeRange' ? Date.parse(value.start) : value.start
        const end = field.type === 'dateTimeRange' ? Date.parse(value.end) : value.end
        if (start > end) throw invalid(path, 'range start must not be after range end', { reason: 'invalid' })
        break
      }
      if (field.type === 'geolocation') {
        if (!isRecord(value) || Object.keys(value).some(key => key !== 'latitude' && key !== 'longitude') || typeof value.latitude !== 'number' || typeof value.longitude !== 'number' || !Number.isFinite(value.latitude) || !Number.isFinite(value.longitude) || value.latitude < -90 || value.latitude > 90 || value.longitude < -180 || value.longitude > 180) throw invalid(path, 'expected latitude and longitude within geographic bounds', { reason: 'invalidObject' })
        break
      }
      if (field.type === 'address') {
        const allowed = new Set(['line1', 'line2', 'locality', 'region', 'postalCode', 'country'])
        if (!isRecord(value) || Object.keys(value).length > allowed.size || Object.entries(value).some(([key, item]) => !allowed.has(key) || typeof item !== 'string' || item.length > 256) || typeof value.country === 'string' && value.country !== '' && (!/^[A-Z]{2}$/.test(value.country) || !hasFlag(value.country))) throw invalid(path, 'expected an address containing supported string properties and an optional ISO country code', { reason: 'invalidObject' })
        break
      }
      if (field.type === 'money') {
        if (!isRecord(value) || Object.keys(value).some(key => key !== 'amount' && key !== 'currency') || typeof value.amount !== 'string' || typeof value.currency !== 'string') throw invalid(path, 'expected an amount string and currency code', { reason: 'invalidObject' })
        const amount = normalizeDecimal(value.amount, field.precision ?? 38, field.scale ?? 2, field.roundingMode ?? 'reject')
        const currency = value.currency
        if (amount === undefined || !/^[A-Z]{3}$/.test(currency) || new Intl.DisplayNames(['en'], { type: 'currency' }).of(currency) === currency || field.currencies && !field.currencies.includes(currency)) throw invalid(path, 'money amount or currency is not supported', { reason: 'invalid' })
        return validateCustomValue(field, { amount, currency }, path, options)
      }
      if (field.type === 'numberRange') {
        if (!isRecord(value) || Object.keys(value).some(key => key !== 'start' && key !== 'end') || typeof value.start !== 'number' || typeof value.end !== 'number' || !Number.isFinite(value.start) || !Number.isFinite(value.end) || value.start > value.end || field.min !== undefined && value.start < field.min || field.max !== undefined && value.end > field.max) throw invalid(path, 'expected an ordered finite numeric range inside configured bounds', { reason: 'invalidObject' })
        break
      }
      if (field.type === 'decimalRange') {
        if (!isRecord(value) || Object.keys(value).some(key => key !== 'start' && key !== 'end') || typeof value.start !== 'string' || typeof value.end !== 'string') throw invalid(path, 'expected an exact decimal range', { reason: 'invalidObject' })
        const start = normalizeDecimal(value.start, field.precision ?? 38, field.scale ?? 18, field.roundingMode ?? 'reject')
        const end = normalizeDecimal(value.end, field.precision ?? 38, field.scale ?? 18, field.roundingMode ?? 'reject')
        if (start === undefined || end === undefined || compareDecimals(start, end) === 1 || field.minValue !== undefined && compareDecimals(start, field.minValue) === -1 || field.maxValue !== undefined && compareDecimals(end, field.maxValue) === 1) throw invalid(path, 'decimal range is outside configured precision, scale, or bounds', { reason: 'invalidObject' })
        return validateCustomValue(field, { start, end }, path, options)
      }
      if (!isJsonValue(value)) throw invalid(path, 'expected a JSON value', { reason: 'invalidJson' })
      break
    case 'richText':
      try {
        return validateCustomValue(field,
          validateAndNormalizeRichText(value, options.richText?.resolve(field.richTextFeatures, field.excludedRichTextFeatures) ?? [], { ...(field.richTextConstraints && { constraints: field.richTextConstraints, complete: options.complete }), normalizeIds: options.normalizeRichTextIds !== false, ...(options.normalizeRichTextAnchors === undefined ? {} : { normalizeAnchors: options.normalizeRichTextAnchors }) }) as JsonValue,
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
    if (typeof type !== 'string' || !tableColumnTypes.has(type) || field.allowedColumnTypes && !field.allowedColumnTypes.includes(type as import("../../aonida/src/models/types.js").TableColumnType)) {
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

function choiceOptions(field: CompiledField, options: ValidationOptions): readonly { readonly value: string; readonly label: import("../../aonida/src/models/i18n.js").LocalizedDashboardText }[] {
  if (!field.optionsFrom) return field.options ?? []
  const sourceValue = options.siblingValues?.[field.optionsFrom.field]
  if (sourceValue === undefined || sourceValue === null) return []
  const key = String(sourceValue)
  return Object.hasOwn(field.optionsFrom.choices, key) ? field.optionsFrom.choices[key] ?? [] : []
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
  if (prefix === 'doc' ? !isDocumentId(value) : !new RegExp(`^${prefix}_[0-9a-hjkmnp-tv-z]{26}$`).test(value)) throw invalid(path, `expected a TypeID using the "${prefix}" prefix`, { reason: 'invalidIdentity' })
}

function isTime(value: string): boolean { return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value) }


function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type ValidationReason<T = FieldValidation> = T extends FieldValidation ? Omit<T, 'path'> : never

function invalid(path: string, reason: string, validation: ValidationReason = { reason: 'invalid' }): OperationError {
  return new OperationError('INVALID_OPERATION', `Invalid value at "${path}": ${reason}.`, { validation: { ...validation, path } })
}


function allowedLink(field: CompiledField, href: string): boolean {
  const types = field.linkTypes!
  const reference = parseContentLink(href)
  if (reference) return field.linkUploads?.includes(reference.model) ? types.includes('media')
    : types.includes('internal') && (!field.linkModels || field.linkModels.includes(reference.model))
  if (href.startsWith('#')) return types.includes('anchor') && /^#[a-zA-Z0-9._:-]+$/.test(href)
  if (href.startsWith('tel:')) return types.includes('telephone') && canonicalTelephone(href.slice(4)) === href.slice(4)
  if (href.startsWith('mailto:')) return href.length <= 261 && types.includes('email') && /^mailto:[^@?%#\s]+@[^@?%#\s]+\.[^@?%#\s]+$/.test(href)
  if (!types.includes('external') || !/^https?:\/\//i.test(href)) return false
  const destination = new URL(href)
  return !destination.username && !destination.password
}
