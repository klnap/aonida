import type { JsonValue } from '../../../runtime/src/types.js'

export interface DiffField {
  readonly name: string
  readonly type: string
  readonly localized: boolean
  readonly trackChanges?: boolean
  readonly hasMany?: boolean
  readonly fields?: readonly DiffField[]
  readonly blocks?: readonly { readonly id: string; readonly fields: readonly DiffField[] }[]
  readonly columns?: readonly DiffField[]
}

export type DiffPathSegment =
  | { readonly type: 'field'; readonly name: string }
  | { readonly type: 'item'; readonly id: string }
  | { readonly type: 'block'; readonly id: string }
  | { readonly type: 'richTextNode'; readonly id: string; readonly nodeType: string }
  | { readonly type: 'richTextText'; readonly index: number }
  | { readonly type: 'tableRow'; readonly id: string }
  | { readonly type: 'tableColumn'; readonly id: string }
  | { readonly type: 'tableCell'; readonly rowId: string; readonly columnId: string }

export type DiffValue = { readonly kind: 'missing' } | { readonly kind: 'redacted' } | { readonly kind: 'value'; readonly value: JsonValue }
export interface ContentChange {
  readonly path: readonly DiffPathSegment[]
  readonly kind: 'added' | 'removed' | 'modified' | 'moved'
  readonly before: DiffValue
  readonly after: DiffValue
  readonly scope: { readonly stage: 'draft' | 'published'; readonly locale?: string; readonly shared: boolean }
}
export interface ContentDiff {
  readonly changes: readonly ContentChange[]
  readonly changedFields: readonly string[]
  readonly comparable: boolean
}

/** Schema-aware structural diff shared by history, activity and publication comparison. */
export function diffContent(model: { readonly fields: readonly DiffField[] }, before: Readonly<Record<string, JsonValue>>, after: Readonly<Record<string, JsonValue>>, options: { readonly stage: 'draft' | 'published'; readonly locale?: string; readonly shared?: boolean }): ContentDiff {
  const scope = { stage: options.stage, ...(options.locale ? { locale: options.locale } : {}), shared: options.shared ?? false }
  const changes: ContentChange[] = []
  let comparable = true
  const compareFields = (fields: readonly DiffField[], left: Readonly<Record<string, JsonValue>>, right: Readonly<Record<string, JsonValue>>, base: readonly DiffPathSegment[]): void => {
    for (const field of fields) {
      if (field.trackChanges === false) continue
      const localized = field.localized
      if (field.type !== 'group' && (options.shared ? localized : options.locale ? !localized : false)) continue
      compareField(field, left[field.name], right[field.name], [...base, { type: 'field', name: field.name }])
    }
  }
  const emit = (path: readonly DiffPathSegment[], kind: ContentChange['kind'], left: unknown, right: unknown): void => {
    changes.push({ path, kind, before: toDiffValue(left), after: toDiffValue(right), scope })
  }
  const compareField = (field: DiffField, left: unknown, right: unknown, path: readonly DiffPathSegment[]): void => {
    if (left === undefined && right === undefined || left === null && right === null) return
    if (field.type === 'group') {
      const l = isRecord(left) ? left : {}
      const r = isRecord(right) ? right : {}
      if (left !== undefined && !isRecord(left) || right !== undefined && !isRecord(right)) { comparable = false; emit(path, 'modified', redacted, redacted); return }
      compareFields(field.fields ?? [], l, r, path)
      return
    }
    if (field.type === 'array' || field.type === 'blocks') {
      if (!Array.isArray(left) || !Array.isArray(right)) { emit(path, left === undefined ? 'added' : right === undefined ? 'removed' : 'modified', left == null ? left : redacted, right == null ? right : redacted); return }
      compareArray(field, left, right, path)
      return
    }
    if (field.type === 'table') {
      compareTable(field, left, right, path)
      return
    }
    if (field.type === 'relationship' && field.hasMany) {
      if (Array.isArray(left) && Array.isArray(right) && left.every(item => typeof item === 'string') && right.every(item => typeof item === 'string') && new Set(left).size === left.length && new Set(right).size === right.length) {
        const leftIds = new Map(left.map((id, index) => [id, index]))
        const rightIds = new Map(right.map((id, index) => [id, index]))
        for (const [id] of leftIds) if (!rightIds.has(id)) emit([...path, { type: 'item', id }], 'removed', id, undefined)
        for (const [id] of rightIds) if (!leftIds.has(id)) emit([...path, { type: 'item', id }], 'added', undefined, id)
        const orderBefore = new Map([...leftIds].map(([id, index]) => [id, { value: id, index }]))
        const orderAfter = new Map([...rightIds].map(([id, index]) => [id, { value: id, index }]))
        const stable = stableOrderIds(orderBefore, orderAfter)
        for (const [id, to] of rightIds) if (leftIds.has(id) && !stable.has(id)) emit([...path, { type: 'item', id }], 'moved', leftIds.get(id), to)
      } else if (!equalContent(left, right)) emit(path, left === undefined ? 'added' : right === undefined ? 'removed' : 'modified', left, right)
      return
    }
    if (field.type === 'richText') {
      if (equalContent(left, right)) return
      if (!isRecord(left) || !isRecord(right) || left.type !== 'doc' || right.type !== 'doc') {
        comparable = false
        emit(path, left === undefined ? 'added' : right === undefined ? 'removed' : 'modified', left == null ? left : redacted, right == null ? right : redacted)
        return
      }
      compareRichTextNodes(Array.isArray(left.content) ? left.content : [], Array.isArray(right.content) ? right.content : [], path)
      return
    }
    if (!equalContent(left, right)) emit(path, left === undefined ? 'added' : right === undefined ? 'removed' : 'modified', left, right)
  }
  const compareArray = (field: DiffField, left: readonly JsonValue[], right: readonly JsonValue[], path: readonly DiffPathSegment[]): void => {
    if (equalContent(left, right)) return
    const leftById = indexItems(left)
    const rightById = indexItems(right)
    if (!leftById || !rightById) {
      comparable = false
      emit(path, 'modified', redacted, redacted)
      return
    }
    for (const [id, entry] of leftById) if (!rightById.has(id)) {
      const itemPath = [...path, itemSegment(field, entry.value)]
      emit(itemPath, 'removed', { id } as JsonValue, undefined)
      const nested = field.type === 'blocks' ? field.blocks?.find(block => block.id === (entry.value as Record<string, JsonValue>).type)?.fields : field.fields
      if (nested && isRecord(entry.value)) compareFields(nested, entry.value, {}, itemPath)
    }
    for (const [id, entry] of rightById) {
      const old = leftById.get(id)
      const itemPath = [...path, itemSegment(field, entry.value)]
      if (!old) {
        emit(itemPath, 'added', undefined, { id, ...(field.type === 'blocks' ? { type: (entry.value as Record<string, JsonValue>).type! } : {}) })
        const nested = field.type === 'blocks' ? field.blocks?.find(block => block.id === (entry.value as Record<string, JsonValue>).type)?.fields : field.fields
        if (nested && isRecord(entry.value)) compareFields(nested, {}, entry.value, itemPath)
        continue
      }
      const l = old.value as Record<string, JsonValue>
      const r = entry.value as Record<string, JsonValue>
      if (field.type === 'blocks' && l.type !== r.type) {
        emit(itemPath, 'modified', { id, type: l.type! }, { id, type: r.type! })
        const oldFields = field.blocks?.find(block => block.id === l.type)?.fields ?? []
        const newFields = field.blocks?.find(block => block.id === r.type)?.fields ?? []
        compareFields(oldFields, l, {}, itemPath)
        compareFields(newFields, {}, r, itemPath)
        continue
      }
      const nested = field.type === 'blocks' ? field.blocks?.find(block => block.id === r.type)?.fields : field.fields
      if (!nested) {
        if (!equalContent(l, r)) { comparable = false; emit(itemPath, 'modified', redacted, redacted) }
        continue
      }
      compareFields(nested, l, r, [...path, itemSegment(field, entry.value)])
    }
    const stable = stableOrderIds(leftById, rightById)
    for (const [id, entry] of rightById) if (leftById.has(id) && !stable.has(id)) {
      emit([...path, itemSegment(field, entry.value)], 'moved', leftById.get(id)!.index, entry.index)
    }
  }
  const compareTable = (field: DiffField, left: unknown, right: unknown, path: readonly DiffPathSegment[]): void => {
    if (!isRecord(left) || !isRecord(right) || !Array.isArray(left.rows) || !Array.isArray(right.rows)) {
      comparable = false
      emit(path, left === undefined ? 'added' : right === undefined ? 'removed' : 'modified', left === undefined ? undefined : redacted, right === undefined ? undefined : redacted)
      return
    }
    const schema = (value: Record<string, unknown>) => {
      if (field.columns) return field.columns.map((column, index) => ({ id: column.name, value: column, index }))
      return (Array.isArray(value.columns) ? value.columns : []).flatMap((column, index) =>
        isRecord(column) && typeof column.id === 'string' ? [{ id: column.id, value: column, index }] : [])
    }
    const beforeColumns = schema(left), afterColumns = schema(right)
    const beforeColumnMap = new Map(beforeColumns.map(column => [column.id, column]))
    const afterColumnMap = new Map(afterColumns.map(column => [column.id, column]))
    for (const [id, column] of beforeColumnMap) if (!afterColumnMap.has(id)) emit([...path, { type: 'tableColumn', id }], 'removed', bounded(column.value), undefined)
    for (const [id, column] of afterColumnMap) {
      const old = beforeColumnMap.get(id)
      const segment = [...path, { type: 'tableColumn' as const, id }]
      if (!old) emit(segment, 'added', undefined, bounded(column.value))
      else if (!equalContent(old.value, column.value)) emit(segment, 'modified', bounded(old.value), bounded(column.value))
    }
    const stableColumns = stableOrderIds(
      new Map(beforeColumns.map(column => [column.id, { value: column.value, index: column.index }])),
      new Map(afterColumns.map(column => [column.id, { value: column.value, index: column.index }])),
    )
    for (const column of afterColumns) if (beforeColumnMap.has(column.id) && !stableColumns.has(column.id)) {
      emit([...path, { type: 'tableColumn', id: column.id }], 'moved', beforeColumnMap.get(column.id)!.index, column.index)
    }
    const beforeRows = indexTableRows(left.rows), afterRows = indexTableRows(right.rows)
    if (!beforeRows || !afterRows) { comparable = false; emit(path, 'modified', redacted, redacted); return }
    for (const [id] of beforeRows) if (!afterRows.has(id)) emit([...path, { type: 'tableRow', id }], 'removed', { id }, undefined)
    for (const [id] of afterRows) if (!beforeRows.has(id)) emit([...path, { type: 'tableRow', id }], 'added', undefined, { id })
    const allColumnIds = new Set([...beforeColumnMap.keys(), ...afterColumnMap.keys()])
    const allRowIds = new Set([...beforeRows.keys(), ...afterRows.keys()])
    for (const rowId of allRowIds) for (const columnId of allColumnIds) {
      const oldRow = beforeRows.get(rowId)?.value
      const newRow = afterRows.get(rowId)?.value
      const oldCells = oldRow && isRecord(oldRow.cells) ? oldRow.cells : {}
      const newCells = newRow && isRecord(newRow.cells) ? newRow.cells : {}
      if (!equalContent(oldCells[columnId], newCells[columnId])) emit([...path, { type: 'tableCell', rowId, columnId }],
        oldCells[columnId] === undefined ? 'added' : newCells[columnId] === undefined ? 'removed' : 'modified',
        bounded(oldCells[columnId]), bounded(newCells[columnId]))
    }
    const stableRows = stableOrderIds(beforeRows, afterRows)
    for (const [id, row] of afterRows) if (beforeRows.has(id) && !stableRows.has(id)) {
      emit([...path, { type: 'tableRow', id }], 'moved', beforeRows.get(id)!.index, row.index)
    }
  }
  const compareRichTextNodes = (left: readonly unknown[], right: readonly unknown[], path: readonly DiffPathSegment[]): void => {
    if (isInlineContent(left) && isInlineContent(right)) {
      const before = normalizeInline(left)
      const after = normalizeInline(right)
      const count = Math.max(before.length, after.length)
      for (let index = 0; index < count; index++) {
        const oldRun = before[index]
        const newRun = after[index]
        if (equalContent(oldRun, newRun)) continue
        const segment = [...path, { type: 'richTextText' as const, index }]
        emit(segment, oldRun === undefined ? 'added' : newRun === undefined ? 'removed' : 'modified', bounded(oldRun), bounded(newRun))
      }
      return
    }
    const oldById = indexRichTextNodes(left)
    const newById = indexRichTextNodes(right)
    if (!oldById || !newById) {
      comparable = false
      if (!equalContent(left, right)) emit(path, 'modified', redacted, redacted)
      return
    }
    for (const [id, entry] of oldById) if (!newById.has(id)) emit([...path, richTextSegment(entry.value)], 'removed', bounded(entry.value), undefined)
    for (const [id, entry] of newById) {
      const old = oldById.get(id)
      if (!old) { emit([...path, richTextSegment(entry.value)], 'added', undefined, bounded(entry.value)); continue }
      const oldNode = old.value as Record<string, unknown>
      const newNode = entry.value as Record<string, unknown>
      const nodePath = [...path, richTextSegment(entry.value)]
      if (oldNode.type !== newNode.type) {
        emit(nodePath, 'modified', bounded({ type: oldNode.type }), bounded({ type: newNode.type }))
        continue
      }
      if (!equalContent(withoutIdentity(oldNode.attrs), withoutIdentity(newNode.attrs))) emit(nodePath, 'modified', bounded({ attrs: withoutIdentity(oldNode.attrs) }), bounded({ attrs: withoutIdentity(newNode.attrs) }))
      const oldContent = Array.isArray(oldNode.content) ? oldNode.content : []
      const newContent = Array.isArray(newNode.content) ? newNode.content : []
      compareRichTextNodes(oldContent, newContent, nodePath)
    }
    const stable = stableOrderIds(oldById, newById)
    for (const [id, entry] of newById) if (oldById.has(id) && !stable.has(id)) emit([...path, richTextSegment(entry.value)], 'moved', oldById.get(id)!.index, entry.index)
  }
  compareFields(model.fields, before, after, [])
  const changedFieldSet = new Set<string>()
  for (const change of changes) {
    const names = change.path.filter(segment => segment.type === 'field').map(segment => segment.name)
    for (let length = 1; length <= names.length; length++) changedFieldSet.add(names.slice(0, length).join('.'))
  }
  const changedFields = [...changedFieldSet].sort()
  return { changes, changedFields, comparable }
}

function isInlineContent(values: readonly unknown[]): boolean {
  return values.every(value => isRecord(value) && (value.type === 'text' || value.type === 'hardBreak'))
}
function normalizeInline(values: readonly unknown[]): JsonValue[] {
  const runs: { text: string; marks: JsonValue }[] = []
  for (const value of values) {
    if (!isRecord(value)) continue
    const marks = Array.isArray(value.marks) ? value.marks.filter(isRecord).map(mark => ({ type: mark.type, attrs: mark.attrs ?? {} })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : []
    const text = value.type === 'hardBreak' ? '\n' : typeof value.text === 'string' ? value.text : ''
    const signature = JSON.stringify(marks)
    const previous = runs.at(-1)
    if (previous && JSON.stringify(previous.marks) === signature) previous.text += text
    else runs.push({ text, marks: marks as JsonValue })
  }
  return runs.map(run => ({ text: run.text, marks: run.marks }))
}
function indexRichTextNodes(values: readonly unknown[]): Map<string, { value: unknown; index: number }> | undefined {
  const result = new Map<string, { value: unknown; index: number }>()
  for (const [index, value] of values.entries()) {
    if (!isRecord(value) || typeof value.type !== 'string' || value.type === 'text' || value.type === 'hardBreak') return undefined
    const id = isRecord(value.attrs) && typeof value.attrs.id === 'string' ? value.attrs.id : undefined
    if (!id || result.has(id)) return undefined
    result.set(id, { value, index })
  }
  return result
}
function richTextSegment(value: unknown): DiffPathSegment {
  const node = value as Record<string, unknown>
  return { type: 'richTextNode', id: String((node.attrs as Record<string, unknown>).id), nodeType: String(node.type) }
}
function withoutIdentity(value: unknown): unknown {
  if (!isRecord(value)) return value
  const result = { ...value }
  delete result.id
  return result
}
function bounded(value: unknown): unknown {
  if (value === undefined) return undefined
  try { return JSON.stringify(value).length <= 16_384 ? value : redacted } catch { return redacted }
}

function itemSegment(field: DiffField, value: JsonValue): DiffPathSegment {
  return field.type === 'blocks' ? { type: 'block', id: String((value as Record<string, JsonValue>).id) } : { type: 'item', id: String((value as Record<string, JsonValue>).id) }
}
function indexItems(values: readonly JsonValue[]): Map<string, { value: JsonValue; index: number }> | undefined {
  const result = new Map<string, { value: JsonValue; index: number }>()
  for (const [index, value] of values.entries()) {
    if (!isRecord(value) || typeof value.id !== 'string' || result.has(value.id)) return undefined
    result.set(value.id, { value, index })
  }
  return result
}
function indexTableRows(values: readonly unknown[]): Map<string, { value: Record<string, unknown>; index: number }> | undefined {
  const result = new Map<string, { value: Record<string, unknown>; index: number }>()
  for (const [index, raw] of values.entries()) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || !isRecord(raw.cells) || result.has(raw.id)) return undefined
    result.set(raw.id, { value: raw, index })
  }
  return result
}
function stableOrderIds<T>(before: Map<string, { value: T; index: number }>, after: Map<string, { value: T; index: number }>): Set<string> {
  const sequence = [...before.keys()].filter(id => after.has(id)).map(id => ({ id, index: after.get(id)!.index }))
  const tails: number[] = []
  const previous = new Array<number>(sequence.length).fill(-1)
  const tailAt: number[] = []
  for (let i = 0; i < sequence.length; i++) {
    let low = 0, high = tails.length
    while (low < high) { const mid = (low + high) >>> 1; if (sequence[tails[mid]!]!.index < sequence[i]!.index) low = mid + 1; else high = mid }
    if (low > 0) previous[i] = tails[low - 1]!
    tails[low] = i
    tailAt[low] = i
  }
  const keep = new Set<string>()
  let cursor = tails.length ? tails[tails.length - 1]! : -1
  while (cursor >= 0) { keep.add(sequence[cursor]!.id); cursor = previous[cursor]! }
  return keep
}
const redacted = Symbol('redacted')
function toDiffValue(value: unknown): DiffValue { return value === undefined ? { kind: 'missing' } : value === redacted ? { kind: 'redacted' } : { kind: 'value', value: value as JsonValue } }
function isRecord(value: unknown): value is Readonly<Record<string, JsonValue>> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
export function equalContent(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, i) => equalContent(value, right[i]))
  if (!isRecord(left) || !isRecord(right)) return false
  const a = Object.keys(left).sort(), b = Object.keys(right).sort()
  return a.length === b.length && a.every((key, i) => key === b[i] && equalContent(left[key], right[key]))
}
