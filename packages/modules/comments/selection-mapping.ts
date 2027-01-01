import { OperationError, type OperationErrorReason } from 'aonida/errors'
import { equalContent } from 'aonida/contracts/dashboard'
import type { CompiledField, CompiledModel } from 'aonida/models/schema'
import type { CommentSaveMapping, CommentSelectionMapping } from './storage.js'
import type { CommentAnchor, CommentSelection } from './types.js'

export const rowId = /^@((?:itm|blk)_[0-9a-hjkmnp-tv-z]{26})(?::([a-z][a-z0-9-]*))?$/
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const invalid = (message: string, errorReason?: OperationErrorReason): never => {
  throw new OperationError('INVALID_OPERATION', message, errorReason ? { errorReason } : undefined)
}

export function readSelection(value: unknown): CommentSelection {
  const item = record(value)
  const point = (raw: unknown) => {
    const result = record(raw)
    if (!result || Object.keys(result).length !== 2 || typeof result.blockId !== 'string' ||
      result.blockId.length < 1 || result.blockId.length > 128 || !Number.isSafeInteger(result.offset) ||
      (result.offset as number) < 0) return invalid('Invalid selected text range.')
    return { blockId: result.blockId, offset: result.offset as number }
  }
  if (!item || Object.keys(item).some(key => !['version', 'sourceVersion', 'sourceUpdatedAt', 'start', 'end', 'quote', 'before', 'after'].includes(key)) ||
    item.version !== 1 || !Number.isSafeInteger(item.sourceVersion) || (item.sourceVersion as number) < 1 ||
    typeof item.sourceUpdatedAt !== 'string' || item.sourceUpdatedAt.length > 40 || !Number.isFinite(Date.parse(item.sourceUpdatedAt)) ||
    typeof item.quote !== 'string' || item.quote.length < 1 || item.quote.length > 240 ||
    typeof item.before !== 'string' || item.before.length > 80 || typeof item.after !== 'string' || item.after.length > 80) {
    return invalid('Invalid selected text range.')
  }
  // JSON strings may contain isolated UTF-16 halves that PostgreSQL cannot store.
  if ([item.quote, item.before, item.after].some(text => /[\uD800-\uDFFF]/u.test(text))) return invalid('Invalid selected text range.')
  const start = point(item.start), end = point(item.end)
  if (start.blockId !== end.blockId || start.offset >= end.offset) return invalid('The selected text range is empty or crosses a text block.')
  return { version: 1, sourceVersion: item.sourceVersion as number, sourceUpdatedAt: item.sourceUpdatedAt, start, end,
    quote: item.quote, before: item.before, after: item.after }
}

function fieldValue(model: CompiledModel, anchor: CommentAnchor, data: unknown): { field: CompiledField | undefined; value: unknown; rowPositions: readonly number[] } {
  const rowPositions: number[] = []
  if (anchor.scope === 'document') return { field: undefined, value: undefined, rowPositions }
  let fields: readonly CompiledField[] = model.fields
  let values = record(data)
  let field: CompiledField | undefined
  for (let index = 0; index < anchor.path.length; index++) {
    field = fields.find(candidate => candidate.name === anchor.path[index])
    if (!field) return { field: undefined, value: undefined, rowPositions }
    const value = values?.[field.name]
    if (index === anchor.path.length - 1) return { field, value, rowPositions }
    if (field.type === 'group') { fields = field.fields ?? []; values = record(value); continue }
    const token = rowId.exec(anchor.path[++index] ?? '')
    const position = Array.isArray(value) && token ? value.findIndex(item => record(item)?.id === token[1]) : -1
    const row = Array.isArray(value) && position >= 0 ? record(value[position]) : undefined
    if (!token || !row) return { field: undefined, value: undefined, rowPositions }
    if (field.type === 'array' && token[1]?.startsWith('itm_') && !token[2]) fields = field.fields ?? []
    else if (field.type === 'blocks' && token[1]?.startsWith('blk_') && token[2]) fields = field.blocks?.find(block => block.id === token[2])?.fields ?? []
    else return { field: undefined, value: undefined, rowPositions }
    rowPositions.push(position)
    values = row
  }
  return { field, value: undefined, rowPositions }
}

function selectionBlocks(value: unknown) {
  const blocks = new Map<string, string | undefined>()
  const walk = (node: unknown) => {
    const item = record(node)
    if (!item) return
    if (item.type === 'text') return
    const content = Array.isArray(item.content) ? item.content : []
    if (item.type === 'paragraph' || item.type === 'heading') {
      const id = record(item.attrs)?.id
      if (typeof id !== 'string' || !id || id.length > 128) return
      let text = ''
      let supported = true
      const append = (child: unknown) => {
        const part = record(child)
        if (!part) { supported = false; return }
        if (part.type === 'text' && typeof part.text === 'string') text += part.text
        else if (part.type === 'hardBreak') text += '\n'
        else if (Array.isArray(part.content)) part.content.forEach(append)
        else supported = false
      }
      content.forEach(append)
      if (supported) blocks.set(id, blocks.has(id) ? undefined : text)
      return
    }
    content.forEach(walk)
  }
  walk(value)
  return blocks
}

export function validateSelection(model: CompiledModel, anchor: CommentAnchor, data: unknown, version: number | undefined, updatedAt: string | undefined): void {
  if (anchor.scope === 'document') return invalid('Document discussions cannot select Rich Text.')
  const selection = anchor.selection
  if (!selection) return
  const { field, value } = fieldValue(model, anchor, data)
  if (field?.type !== 'richText' || !record(value) || record(value)?.type !== 'doc')
    return invalid('This field does not support saved text selections.', 'commentSelectionStale')
  if (!version || selection.sourceVersion !== version || selection.sourceUpdatedAt !== updatedAt)
    return invalid('The saved content version changed. Refresh the selection before commenting.', 'commentSelectionStale')
  const text = selectionBlocks(value).get(selection.start.blockId)
  const { start, end } = selection
  if (text === undefined || start.offset >= end.offset || end.offset > text.length ||
    text.slice(start.offset, end.offset) !== selection.quote ||
    text.slice(Math.max(0, start.offset - selection.before.length), start.offset) !== selection.before ||
    text.slice(end.offset, end.offset + selection.after.length) !== selection.after) {
    return invalid('The selected text no longer matches the saved Rich Text block. Refresh and confirm the selection.', 'commentSelectionStale')
  }
}

function commentSelectionFieldChange(model: CompiledModel, anchor: Exclude<CommentAnchor, { scope: 'document' }>, before: unknown, after: unknown): 'edited' | 'moved' | undefined {
  const previous = fieldValue(model, anchor, before)
  const next = fieldValue(model, anchor, after)
  const field = next.field ?? previous.field
  if (field?.type !== 'richText' || Boolean(field.localized) !== (anchor.scope === 'localized'))
    return invalid('Rich Text discussion mappings must target a Rich Text field in the current edit scope.')
  if (!equalContent(previous.value, next.value)) return 'edited'
  if (!equalContent(previous.rowPositions, next.rowPositions)) return 'moved'
}

/** Confirm a client hint against stable block identities and the two committed values. */
function commentSelectionMapper(model: CompiledModel, anchor: Exclude<CommentAnchor, { scope: 'document' }>, before: unknown, after: unknown) {
  const sources = selectionBlocks(fieldValue(model, anchor, before).value)
  const targets = selectionBlocks(fieldValue(model, anchor, after).value)
  return (previous: CommentSelection, target: NonNullable<CommentSelectionMapping['selection']>): boolean => {
    const source = sources.get(previous.start.blockId)
    const result = targets.get(target.start.blockId)
    if (source === undefined || result === undefined) return false
    const { offset: start } = previous.start
    const { offset: end } = previous.end
    if (source.slice(start, end) !== previous.quote) return false
    const matches = (from: number, to: number) => target.start.offset === from && target.end.offset === to
    if (previous.start.blockId !== target.start.blockId) {
      // A split must leave the complementary text in the original block.
      const remainingSource = targets.get(previous.start.blockId)
      const split = source.indexOf(result)
      if (result && split >= 0 && split === source.lastIndexOf(result) &&
        (remainingSource === source.slice(0, split) || remainingSource === source.slice(split + result.length)))
        return matches(start - split, end - split)
      // A join can preserve a uniquely identifiable source after removing its original block.
      const joined = result.indexOf(source)
      return !targets.has(previous.start.blockId) && joined >= 0 && joined === result.lastIndexOf(source) &&
        matches(start + joined, end + joined)
    }
    if (source === result) return matches(start, end)

    let prefix = 0
    let suffix = 0
    const limit = Math.min(source.length, result.length)
    while (prefix < limit && source[prefix] === result[prefix]) prefix++
    while (suffix < limit && source[source.length - suffix - 1] === result[result.length - suffix - 1]) suffix++
    const delta = result.length - source.length
    const inPrefix = end <= prefix
    const inSuffix = start >= source.length - suffix
    if (inPrefix && inSuffix && delta !== 0) return false // Repeated text admits two plausible locations.
    if (inPrefix) return matches(start, end)
    if (inSuffix) return matches(start + delta, end + delta)

    // Independent changes on either side can preserve one unique context.
    const contextStart = Math.max(0, start - 16)
    const context = source.slice(contextStart, end + 16)
    const contextTarget = result.indexOf(context)
    if (contextTarget >= 0 && contextTarget === result.lastIndexOf(context) &&
      contextStart === source.indexOf(context) && contextStart === source.lastIndexOf(context))
      return matches(contextTarget + start - contextStart, contextTarget + end - contextStart)

    // A single replacement may leave an unchanged edge or close a deletion gap.
    const oldChangeEnd = Math.max(prefix, source.length - suffix)
    const newChangeEnd = oldChangeEnd + delta
    const left = start < prefix
    const right = end > oldChangeEnd
    if ((!left && !right) || (left && right && newChangeEnd !== prefix)) return false
    return matches(left ? start : newChangeEnd, right ? end + delta : prefix)
  }
}

export async function planSelectionMappings(input: CommentSaveMapping) {
  type FieldAnchor = Exclude<CommentAnchor, { scope: 'document' }>
  const changedFields = new Set(input.changedFields)
  const expectedScope = input.locale ? 'localized' : 'shared'
  const parsedKeys = new Map<string, { anchor: FieldAnchor; moved: boolean } | undefined>()
  const groups = new Map<string, CommentSelectionMapping[]>()
  function mappingAnchor(key: string) {
    if (parsedKeys.has(key)) return parsedKeys.get(key)
    let parsed: unknown
    try { parsed = JSON.parse(key) } catch { return invalid('Invalid Rich Text discussion mapping.') }
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== expectedScope ||
      parsed[1] !== (input.locale ?? null) || !Array.isArray(parsed[2]) ||
      typeof parsed[2][0] !== 'string' || !parsed[2].every((part: unknown) => typeof part === 'string') ||
      !changedFields.has(parsed[2][0]) || JSON.stringify(parsed) !== key)
      return invalid('Rich Text discussion mappings must target a changed field in the current edit scope.')
    const path = parsed[2] as string[]
    const anchor: FieldAnchor = input.locale ? { scope: 'localized', locale: input.locale, path } : { scope: 'shared', path }
    const change = commentSelectionFieldChange(input.definition, anchor, input.before, input.after)
    const target = change ? { anchor, moved: change === 'moved' } : undefined
    parsedKeys.set(key, target)
    return target
  }
  for (const key of input.keys) {
    if (mappingAnchor(key)) groups.set(key, [])
  }
  for (const hint of input.mapped) {
    const target = mappingAnchor(hint.key)
    if (!target || input.authorize && !await input.authorize(target.anchor)) continue
    if (hint.selection) {
      const selection = readSelection({ ...hint.selection, version: 1, sourceVersion: input.targetVersion, sourceUpdatedAt: input.targetUpdatedAt })
      validateSelection(input.definition, { ...target.anchor, selection }, input.after, input.targetVersion, input.targetUpdatedAt)
    }
    const group = groups.get(hint.key) ?? []
    group.push(hint)
    groups.set(hint.key, group)
  }

  return [...groups].map(([key, mapped]) => {
    const target = parsedKeys.get(key)!
    return {
      key,
      mapped,
      preserveOffsets: target.moved,
      accepts: commentSelectionMapper(input.definition, target.anchor, input.before, input.after),
    }
  })
}
