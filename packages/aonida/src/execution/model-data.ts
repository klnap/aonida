import { equalContent } from '../contracts/dashboard/compare-values.js'
import { OperationError } from '../errors.js'
import type { CompiledField, CompiledModel } from '../models/schema.js'
import type { JsonValue } from '../models/types.js'
import type { StoredDocumentResult } from '../../../modules/content/persistence.js'
import type { LifecycleMetadata, LocalDocument } from '../../../modules/content/types.js'

export function composeDocument(
  model: CompiledModel,
  result: StoredDocumentResult,
  version?: number,
): LocalDocument {
  const data = mergeFieldData(model.fields, result.document.data, result.localeDocument?.data ?? {})
  const base = {
    ...data,
    id: result.document.id,
    createdAt: result.document.createdAt,
    updatedAt:
      result.localeDocument && result.localeDocument.updatedAt > result.document.updatedAt
        ? result.localeDocument.updatedAt
        : result.document.updatedAt,
    ...((version ?? result.document.version) !== undefined
      ? { version: version ?? result.document.version }
      : {}),
    ...(result.localeDocument?.publishedAt || result.document.publishedAt
      ? { publishedAt: result.localeDocument?.publishedAt ?? result.document.publishedAt }
      : {}),
  }
  return result.localeDocument
    ? { ...base, localeId: result.localeDocument.id, locale: result.localeDocument.locale }
    : base
}

export function fieldAtPath(
  fields: readonly CompiledField[],
  path: string,
): CompiledField | undefined {
  let candidates = fields,
    result: CompiledField | undefined
  for (const part of path.split('.')) {
    result = candidates.find((field) => field.name === part)
    if (!result) return
    candidates = result.fields ?? []
  }
  return result
}

export function containsComputation(field: CompiledField): boolean {
  return (
    field.type === 'computed' ||
    field.type === 'generated' ||
    (field.fields ?? []).some(containsComputation)
  )
}

export function flattenFields(fields: readonly CompiledField[]): CompiledField[] {
  return fields.flatMap((field) => [field, ...flattenFields(field.fields ?? [])])
}

// Groups are patched recursively. Lists, blocks and rich text are replaced as whole fields.
export function editPaths(
  fields: readonly CompiledField[],
  patch: Readonly<Record<string, JsonValue>>,
  locale?: string,
): string[] {
  const paths: string[] = []
  for (const field of fields) {
    if (!Object.hasOwn(patch, field.name)) continue
    const value = patch[field.name]
    if (field.type === 'group') {
      if (!isRecord(value))
        throw new OperationError(
          'INVALID_OPERATION',
          'A granular group edit must specify its child fields.',
        )
      paths.push(...editPaths(field.fields ?? [], value, locale))
    } else {
      if (field.localized && !locale)
        throw new OperationError('INVALID_LOCALIZATION', 'Choose a locale for localized edits.')
      paths.push(JSON.stringify([field.localized ? locale : null, field.path]))
    }
  }
  return paths
}

export function mergeFieldInput(
  fields: readonly CompiledField[],
  current: Readonly<Record<string, JsonValue>>,
  patch: Readonly<Record<string, JsonValue>>,
): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = { ...current, ...patch }
  for (const field of fields)
    if (field.type === 'group') {
      const before = current[field.name],
        after = patch[field.name]
      if (isRecord(before) || isRecord(after))
        result[field.name] = mergeFieldInput(
          field.fields ?? [],
          isRecord(before) ? before : {},
          isRecord(after) ? after : {},
        )
    }
  return result
}

export function projectFieldScope(
  fields: readonly CompiledField[],
  source: Readonly<Record<string, JsonValue>>,
  scope: 'document' | 'localized',
): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = {}
  for (const field of fields) {
    const value = source[field.name]
    if (field.type === 'group') {
      if (!isRecord(value)) continue
      const nested = projectFieldScope(field.fields ?? [], value, scope)
      if (Object.keys(nested).length) result[field.name] = nested
    } else if (field.localized === (scope === 'localized') && value !== undefined)
      result[field.name] = value
  }
  return result
}

export function mergeGenerated(
  fields: readonly CompiledField[],
  target: Record<string, JsonValue>,
  values: Readonly<Record<string, JsonValue>>,
  scope?: 'document' | 'localized',
): void {
  for (const field of fields) {
    if (
      field.type === 'generated' &&
      (scope === undefined || field.localized === (scope === 'localized'))
    ) {
      const value = getPath(values, field.path.split('.'))
      if (value !== undefined) target[field.name] = value
    } else if (field.type === 'group' && containsComputation(field)) {
      const needsGenerated = (field.fields ?? []).some((child) => hasGeneratedInScope(child, scope))
      const group = target[field.name]
      if (isRecord(group)) mergeGenerated(field.fields ?? [], group, values, scope)
      else if (needsGenerated) {
        const nested: Record<string, JsonValue> = {}
        mergeGenerated(field.fields ?? [], nested, values, scope)
        target[field.name] = nested
      }
    }
  }
}

function hasGeneratedInScope(field: CompiledField, scope?: 'document' | 'localized'): boolean {
  return (
    (field.type === 'generated' &&
      (scope === undefined || field.localized === (scope === 'localized'))) ||
    (field.fields ?? []).some((child) => hasGeneratedInScope(child, scope))
  )
}

export function setPath(
  target: Record<string, JsonValue>,
  path: readonly string[],
  value: JsonValue,
): void {
  const [head, ...tail] = path
  if (!head) return
  if (!tail.length) {
    target[head] = value
    return
  }
  const existing = target[head]
  const nested = isRecord(existing) ? existing : {}
  setPath(nested, tail, value)
  target[head] = nested
}

export function assertNoGeneratedInput(
  fields: readonly CompiledField[],
  input: Readonly<Record<string, unknown>>,
): void {
  for (const field of fields) {
    if (
      (field.type === 'computed' || field.type === 'generated') &&
      Object.hasOwn(input, field.name)
    ) {
      throw new OperationError('INVALID_OPERATION', `Computed field "${field.name}" is read-only.`)
    }
    const value = input[field.name]
    if (
      field.type === 'group' &&
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value)
    )
      assertNoGeneratedInput(field.fields ?? [], value as Record<string, unknown>)
  }
}

export function publicDocument(model: CompiledModel, document: LocalDocument): LocalDocument {
  const {
    version: _version,
    hasSharedChanges: _shared,
    hasLocalizedChanges: _localized,
    ...published
  } = document
  if (model.localization !== 'none' && !document.locale) {
    const { publishedAt: _publishedAt, ...shared } = published
    return { ...shared, status: 'missing' }
  }
  return { ...published, status: 'published' }
}

export function applyLifecycleMetadata(
  document: LocalDocument,
  metadata: LifecycleMetadata | undefined,
): LocalDocument {
  if (!metadata || metadata.status === 'missing') return document
  return {
    ...document,
    version: metadata.version,
    status: metadata.status,
    ...(metadata.publishedAt ? { publishedAt: metadata.publishedAt } : {}),
    hasLocalizedChanges: metadata.hasLocalizedChanges,
    hasSharedChanges: metadata.hasSharedChanges,
  }
}

export function mergeFieldData(
  fields: readonly CompiledField[],
  document: Readonly<Record<string, JsonValue>>,
  localized: Readonly<Record<string, JsonValue>>,
): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = {}
  for (const field of fields) {
    if (field.type === 'group') {
      const parentRaw = document[field.name]
      const localeRaw = localized[field.name]
      const parentValue = isRecord(parentRaw) ? parentRaw : {}
      const localeValue = isRecord(localeRaw) ? localeRaw : {}
      const merged = mergeFieldData(field.fields ?? [], parentValue, localeValue)
      if (Object.keys(merged).length) result[field.name] = merged
      continue
    }
    const source = field.localized ? localized : document
    if (Object.hasOwn(source, field.name)) result[field.name] = source[field.name]!
  }
  return result
}

export function contentData(
  model: CompiledModel,
  document: LocalDocument,
): Record<string, JsonValue> {
  const output: Record<string, JsonValue> = {}
  for (const field of model.fields)
    if (Object.hasOwn(document, field.name)) output[field.name] = document[field.name] as JsonValue
  return output
}

export function getPath(
  source: Readonly<Record<string, JsonValue>>,
  path: readonly string[],
): JsonValue | undefined {
  let value: JsonValue | undefined = source[path[0]!]
  for (const segment of path.slice(1)) value = isRecord(value) ? value[segment] : undefined
  return value
}

export function hasCompiledFieldPath(fields: readonly CompiledField[], path: string): boolean {
  const normalize = (value: string) => value.replace(/\[[^\]]*\]|\{[^}]*\}/g, '[]')
  const normalizedPath = normalize(path)
  for (const field of fields) {
    if (normalize(field.path) === normalizedPath) return true
    if (field.fields && hasCompiledFieldPath(field.fields, path)) return true
    for (const block of field.blocks ?? [])
      if (hasCompiledFieldPath(block.fields, path)) return true
  }
  return false
}

export function freezeJson<T extends JsonValue>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Array.isArray(value) ? value : Object.values(value)) freezeJson(child)
    Object.freeze(value)
  }
  return value
}

export function composeWithData(
  model: CompiledModel,
  shared: Readonly<Record<string, JsonValue>>,
  localized: Readonly<Record<string, JsonValue>>,
  id: string,
  locale: string,
): LocalDocument {
  return {
    ...mergeFieldData(model.fields, shared, localized),
    id,
    locale,
    localeId: 'loc_validation_only',
    createdAt: '',
    updatedAt: '',
  }
}

export function cloneData<T extends Readonly<Record<string, JsonValue>>>(data: T): T {
  return JSON.parse(JSON.stringify(data)) as T
}

export function isPatchNoop(
  current: Readonly<Record<string, JsonValue>>,
  patch: Readonly<Record<string, JsonValue>>,
): boolean {
  const equal = (existing: JsonValue | undefined, next: JsonValue): boolean => {
    if (isRecord(existing) && isRecord(next))
      return Object.keys(next).every((key) => equal(existing[key], next[key]!))
    return equalContent(existing, next)
  }
  return Object.entries(patch).every(([key, value]) => equal(current[key], value))
}

export function isRecord(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function containsProtectedValue(fields: readonly CompiledField[], data: Record<string, JsonValue>): boolean {
  return fields.some(field => {
    const value = data[field.name]
    if (value == null) return false
    if (field.trackChanges === false || field.readOnly && !field.writeOperations) return true
    if (field.type === 'group' && isRecord(value)) return containsProtectedValue(field.fields ?? [], value)
    return Array.isArray(value) && value.some(row => isRecord(row) && containsProtectedValue(
      field.blocks?.find(block => block.id === row.type)?.fields ?? field.fields ?? [], row))
  })
}

/** A revision may predate a field or contain a value that history no longer exposes. */
export function preserveRevisionFields(
  fields: readonly CompiledField[],
  recorded: Record<string, JsonValue>,
  current: Readonly<Record<string, JsonValue>>,
): void {
  for (const field of fields) {
    const value = recorded[field.name]
    const previous = current[field.name]
    if (value === undefined) continue
    if (field.trackChanges === false || field.readOnly && !field.writeOperations) {
      if (previous === undefined) delete recorded[field.name]
      else recorded[field.name] = structuredClone(previous)
      continue
    }
    if (field.type === 'group' && isRecord(value))
      preserveRevisionFields(field.fields ?? [], value, isRecord(previous) ? previous : {})
    if (field.type !== 'array' && field.type !== 'blocks') continue
    const rows = new Map((Array.isArray(previous) ? previous : []).filter(isRecord).map(row => [row.id, row]))
    for (const row of Array.isArray(value) ? value : []) {
      if (!isRecord(row) || typeof row.id !== 'string') continue
      const old = rows.get(row.id)
      const children = field.type === 'array' ? field.fields : field.blocks?.find(block => block.id === row.type)?.fields
      if (!children) continue
      if (old && (field.type === 'array' || row.type === old.type)) {
        rows.delete(row.id)
        // Arrays replace whole rows, so merge nested groups against the matching
        // live row before restoring protected values omitted from history.
        const live: Record<string, JsonValue> = {}
        for (const child of children) {
          if (old[child.name] !== undefined) live[child.name] = structuredClone(old[child.name]!)
        }
        Object.assign(row, mergeFieldInput(children, live, row))
        preserveRevisionFields(children, row, old)
      } else preserveRevisionFields(children, row, {})
    }
    for (const old of rows.values()) {
      const children = field.type === 'array' ? field.fields : field.blocks?.find(block => block.id === old.type)?.fields
      if (children && containsProtectedValue(children, old))
        throw new OperationError('INVALID_OPERATION', 'Restore would remove a row containing protected data.', {
          validation: { path: field.path, reason: 'invalid' },
        })
    }
  }
}

export function assertReadonlyFields(
  fields: readonly CompiledField[],
  input: Readonly<Record<string, JsonValue>>,
  existing: Readonly<Record<string, JsonValue>>,
  parent = '',
): void {
  for (const field of fields) {
    if (!Object.hasOwn(input, field.name)) continue
    const path = parent ? `${parent}.${field.name}` : field.name
    const next = input[field.name]
    const previous = existing[field.name]
    if (field.admin?.readOnly === true && !equalContent(next, previous))
      throw new OperationError('INVALID_OPERATION', `Read-only field "${path}" cannot be changed.`)
    if (field.type === 'group' && isRecord(next))
      assertReadonlyFields(field.fields ?? [], next, isRecord(previous) ? previous : {}, path)
    if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(next))
      for (const item of next) {
        if (!isRecord(item)) continue
        const children =
          field.type === 'blocks'
            ? field.blocks?.find((block) => block.id === item.type)?.fields
            : field.fields
        const old =
          typeof item.id === 'string' && Array.isArray(previous)
            ? previous.find((candidate) => isRecord(candidate) && candidate.id === item.id)
            : undefined
        if (children)
          assertReadonlyFields(
            children,
            item,
            isRecord(old) ? old : {},
            `${path}[${typeof item.id === 'string' ? item.id : '?'}]`,
          )
      }
  }
}
export function isLocalDocument(value: unknown): value is LocalDocument {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'createdAt' in value
  )
}

/** A supplied row ID belongs to one list in one document, locale and parent row. */
export function assertExistingStructureIds(
  fields: readonly CompiledField[],
  input: Readonly<Record<string, JsonValue>>,
  current: Readonly<Record<string, JsonValue>>,
  model: string,
): void {
  for (const field of fields) {
    if (!Object.hasOwn(input, field.name)) continue
    const value = input[field.name]
    const before = current[field.name]
    if (field.type === 'group' && isRecord(value)) {
      assertExistingStructureIds(field.fields ?? [], value, isRecord(before) ? before : {}, model)
      continue
    }
    if ((field.type !== 'array' && field.type !== 'blocks') || !Array.isArray(value)) continue
    const rows = new Map<string, Record<string, JsonValue>>()
    if (Array.isArray(before))
      for (const row of before) {
        if (isRecord(row) && typeof row.id === 'string') rows.set(row.id, row)
      }
    for (const row of value) {
      if (!isRecord(row)) continue
      const previous = typeof row.id === 'string' ? rows.get(row.id) : undefined
      if (
        typeof row.id === 'string' &&
        (!previous || (field.type === 'blocks' && row.type !== previous.type))
      ) {
        throw new OperationError(
          'INVALID_OPERATION',
          `Instance id "${row.id}" at "${model}.${field.path}" does not belong to this document and locale.`,
        )
      }
      const children =
        field.type === 'array'
          ? field.fields
          : field.blocks?.find((block) => block.id === row.type)?.fields
      if (children) assertExistingStructureIds(children, row, previous ?? {}, model)
    }
  }
}
