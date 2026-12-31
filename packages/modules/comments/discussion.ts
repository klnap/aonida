import { isDocumentId } from 'aonida/models/identity'
import { equalContent } from 'aonida/contracts/dashboard'
import { OperationError } from "aonida/errors"
import { resolveDashboardText } from 'aonida/models/i18n'
import type { CompiledField, CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { HumanActor } from 'aonida/contracts/actor'
import type { DatabaseAdapter, DatabaseTransaction, DocumentReference } from "aonida/database"
import { authorizeHumanPermissions, canReadEditorialDocument } from "../auth/authorization.js"
import { permissionSegment } from "../auth/field-access.js"
import { fieldPermissionId } from "../auth/permissions.js"
import type { LocalAPI, OperationContext } from "../content/types.js"
import type { NotificationAPI } from "../notifications/registry.js"
import { commentAnchorKey } from './types.js'
import type { CommentAnchor, CommentEntry, CommentHighlight, CommentIdentity, CommentPart, CommentSelection } from './types.js'
import type { CommentSelectionMapping, StoredCommentThread } from './storage.js'

interface DiscussionServices {
  readonly schema: Pick<CompiledSchema, 'models'>
  readonly database?: DatabaseAdapter
  readonly api: Pick<LocalAPI, 'transaction'>
  readonly notifications: Pick<NotificationAPI, 'send'>
  readLocales(database: DatabaseTransaction): Promise<{
    readonly initialized: boolean
    readonly defaultLocale: string | undefined
    forModel(model: CompiledModel): readonly string[]
  } | undefined>
}

type Subject = DocumentReference & { readonly stage: 'draft' | 'published' }
type Action = 'read' | 'write'
export interface CommentAccess {
  readonly actor: CommentIdentity
  allows(subject: Subject, action: Action, anchor: CommentAnchor): boolean | Promise<boolean>
  mentionable(subject: Subject, anchor: CommentAnchor, query?: string): Promise<readonly CommentIdentity[]>
}

export const documentAnchor = { scope: 'document' } as const
const fieldLabel = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, char => char.toUpperCase())
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const rowId = /^@((?:itm|blk)_[0-9a-hjkmnp-tv-z]{26})(?::([a-z][a-z0-9-]*))?$/
const nativeActorId = (id: string) => id.includes(':') ? id : `user:${id}`
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const invalid = (message: string, errorReason?: import("aonida/errors").OperationErrorReason): never => {
  throw new OperationError('INVALID_OPERATION', message, errorReason ? { errorReason } : undefined)
}
const denied = (): never => { throw new OperationError('COMMENT_ACCESS_DENIED', 'You do not have access to these comments.') }
const missing = (): never => { throw new OperationError('OPERATION_NOT_FOUND', 'The document or discussion is unavailable.') }
const conflict = (): never => { throw new OperationError('CONCURRENCY_CONFLICT', 'This discussion changed. Review the latest version and try again.') }

export function canReadCommentAnchor(actor: HumanActor, model: CompiledModel, anchor: CommentAnchor): boolean {
  if (anchor.scope === 'document') return true
  let fields = model.fields
  let path = ''
  let blockId: string | undefined
  for (let index = 0; index < anchor.path.length; index++) {
    const name = anchor.path[index]!
    const field = fields.find(candidate => candidate.name === name)
    if (!field) return false
    path = path ? `${path}.${name}` : name
    if (!authorizeHumanPermissions(actor, [fieldPermissionId(model.id, path, 'read', blockId)]).allowed) return false
    if (index === anchor.path.length - 1) return field.localized === (anchor.scope === 'localized')
    if (field.type === 'group') fields = field.fields ?? []
    else {
      const token = rowId.exec(anchor.path[++index] ?? '')
      if (!token || index === anchor.path.length - 1) return false
      if (field.type === 'array' && token[1]?.startsWith('itm_') && !token[2]) fields = field.fields ?? []
      else if (field.type === 'blocks' && token[1]?.startsWith('blk_') && token[2]) {
        blockId = token[2]
        fields = field.blocks?.find(block => block.id === blockId)?.fields ?? []
      } else return false
    }
  }
  return false
}

function readAnchor(value: unknown, model: CompiledModel, locales: readonly string[]): CommentAnchor {
  const item = record(value)
  if (item?.scope === 'document' && Object.keys(item).length === 1) return documentAnchor
  if (!item || (item.scope !== 'shared' && item.scope !== 'localized') ||
      Object.keys(item).some(key => !['scope', 'path', 'locale', 'selection'].includes(key))) return invalid('Invalid field comment target.')
  if (!Array.isArray(item.path) || item.path.length < 1 || item.path.length > 32 ||
      !item.path.every((part: unknown) => typeof part === 'string' && part.length <= 160 && (/^[a-zA-Z][a-zA-Z0-9]*$/.test(part) || rowId.test(part)))) return invalid('Invalid comment field path.')
  if (item.scope === 'localized') {
    if (model.localization === 'none' || typeof item.locale !== 'string' || !locales.includes(item.locale)) return invalid('Choose a registered content language.', 'localeNotSupported')
    return { scope: 'localized', path: item.path as string[], locale: item.locale,
      ...(item.selection === undefined ? {} : { selection: readSelection(item.selection) }) }
  }
  if (item.locale !== undefined) return invalid('Shared fields do not have a locale.')
  return { scope: 'shared', path: item.path as string[],
    ...(item.selection === undefined ? {} : { selection: readSelection(item.selection) }) }
}

function readSelection(value: unknown): CommentSelection {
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

function validateSelection(model: CompiledModel, anchor: CommentAnchor, data: unknown, version: number | undefined, updatedAt: string | undefined): void {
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

export function commentSelectionFieldChange(model: CompiledModel, anchor: Exclude<CommentAnchor, { scope: 'document' }>, before: unknown, after: unknown): 'edited' | 'moved' | undefined {
  const previous = fieldValue(model, anchor, before)
  const next = fieldValue(model, anchor, after)
  const field = next.field ?? previous.field
  if (field?.type !== 'richText' || Boolean(field.localized) !== (anchor.scope === 'localized'))
    return invalid('Rich Text discussion mappings must target a Rich Text field in the current edit scope.')
  if (!equalContent(previous.value, next.value)) return 'edited'
  if (!equalContent(previous.rowPositions, next.rowPositions)) return 'moved'
}

/** Confirm a client hint against stable block identities and the two committed values. */
export function commentSelectionMapper(model: CompiledModel, anchor: Exclude<CommentAnchor, { scope: 'document' }>, before: unknown, after: unknown) {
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

export function validateMappedCommentSelection(model: CompiledModel, anchor: Exclude<CommentAnchor, { scope: 'document' }>, data: unknown, version: number, updatedAt: string): void {
  validateSelection(model, { ...anchor, selection: readSelection(anchor.selection) }, data, version, updatedAt)
}

function fieldAnchor(anchor: CommentAnchor): CommentAnchor {
  if (anchor.scope === 'document') return documentAnchor
  if (anchor.scope === 'localized') return { scope: anchor.scope, path: anchor.path, locale: anchor.locale }
  return { scope: anchor.scope, path: anchor.path }
}

function inspectAnchor(model: CompiledModel, anchor: CommentAnchor, data: unknown): { label: string; valid: boolean } {
  if (anchor.scope === 'document') return { label: 'Document', valid: true }
  let fields: readonly CompiledField[] = model.fields
  let values = record(data)
  let field: CompiledField | undefined
  let available = true
  const labels: string[] = []
  for (let index = 0; index < anchor.path.length; index++) {
    const name = anchor.path[index]!
    field = fields.find(item => item.name === name)
    if (!field) return {
      label: [...labels, ...anchor.path.slice(index).filter(part => !part.startsWith('@')).map(fieldLabel)].join(' / '),
      valid: false,
    }
    labels.push(resolveDashboardText(field.label, 'en') ?? fieldLabel(field.name))
    const value = values?.[name]
    if (index === anchor.path.length - 1) break
    if (field.type === 'group') {
      fields = field.fields ?? []
      values = record(value)
      continue
    }
    const token = rowId.exec(anchor.path[++index] ?? '')
    if (!token || index === anchor.path.length - 1) return { label: labels.join(' / '), valid: false }
    const row = Array.isArray(value) ? record(value.find(item => record(item)?.id === token[1])) : undefined
    if (field.type === 'array' && token[1]?.startsWith('itm_') && !token[2]) {
      fields = field.fields ?? []
      available &&= Boolean(row)
    } else if (field.type === 'blocks' && token[1]?.startsWith('blk_') && token[2]) {
      const block = field.blocks?.find(candidate => candidate.id === token[2])
      fields = block?.fields ?? []
      available &&= Boolean(block && row?.type === token[2])
    } else return { label: labels.join(' / '), valid: false }
    values = row
  }
  return { label: labels.join(' / '), valid: available && Boolean(field) && field?.localized === (anchor.scope === 'localized') }
}

async function parseContent(value: unknown, people: () => Promise<readonly CommentIdentity[]>): Promise<readonly CommentPart[]> {
  if (!Array.isArray(value) || !value.length || value.length > 101) return invalid('Enter a comment of up to 4,000 characters.', 'commentLength')
  let size = 0
  let recipients: ReadonlyMap<string, string> | undefined
  const result: CommentPart[] = []
  for (const part of value) {
    const item = record(part)
    if (item?.type === 'text' && typeof item.text === 'string' && Object.keys(item).length === 2) {
      if (item.text.includes(String.fromCharCode(0))) return invalid('The comment contains an unsupported character.', 'commentCharacterUnsupported')
      size += item.text.length
      result.push({ type: 'text', text: item.text })
    } else if (item?.type === 'mention' && typeof item.id === 'string' && item.id.length <= 160 &&
      Object.keys(item).every(key => ['type', 'id', 'label'].includes(key))) {
      recipients ??= new Map((await people()).map(person => [person.id, person.name]))
      const id = recipients.has(item.id) ? item.id : nativeActorId(item.id)
      const label = recipients.get(id)
      if (!label) return invalid('This mention is no longer available.', 'commentMentionUnavailable')
      size += label.length + 1
      result.push({ type: 'mention', id, label })
    } else return invalid('Comments support only text and verified mentions.', 'commentContentUnsupported')
    if (size > 4000) return invalid('Enter a comment of up to 4,000 characters.', 'commentLength')
  }
  if (!result.some(part => part.type === 'mention' || part.text.trim())) return invalid('Enter a comment before posting.', 'commentRequired')
  return result
}

export function authorizeDiscussion(actor: HumanActor, model: CompiledModel, stage: Subject['stage'], access: CommentAccess | undefined): CommentAccess | undefined {
  if (!access || access.actor.id !== actor.id || !canReadEditorialDocument(actor, model, stage)) return
  const canWrite = authorizeHumanPermissions(actor, ['documents:write', `model.${permissionSegment(model.id)}:update`]).allowed
  return { ...access, allows(subject, action, anchor) {
    const field = fieldAnchor(anchor)
    return (action === 'read' || canWrite) && canReadCommentAnchor(actor, model, field) && access.allows(subject, action, field)
  } }
}

export function discussion(runtime: DiscussionServices, access: CommentAccess | undefined, subject: Subject, query: URLSearchParams,
  operationContext: OperationContext, body?: Record<string, unknown>) {
  if (!access?.actor.id || !access.actor.name) return denied()
  const model = runtime.schema.models.find(model => model.id === subject.model)
  const database = runtime.database
  if (!model || !isDocumentId(subject.id)) return missing()
  if (!database?.documents.comments) return denied()
  const action = body === undefined ? 'read' : 'write'
  if (action === 'write' && subject.stage === 'published') return denied()
  const notify = async (tx: DatabaseTransaction, type: 'comment.mentioned' | 'comment.reply', recipients: readonly string[], entry: CommentEntry, threadId: string, anchor: CommentAnchor, locale?: string) => {
    // Older discussions can contain directory IDs recorded before the actor namespace was applied.
    const unique = [...new Set(recipients.map(nativeActorId))]
      .filter(id => id !== nativeActorId(access.actor.id) && /^user:[A-Za-z0-9_-]{1,128}$/.test(id))
    for (let offset = 0; offset < unique.length; offset += 100) {
      await runtime.notifications.send({
        type, recipients: unique.slice(offset, offset + 100), actorId: access.actor.id,
        data: {},
        resource: { kind: 'document.comment', model: subject.model, id: subject.id, stage: subject.stage,
          ...(locale ? { locale } : {}), threadId, commentId: entry.id, anchor: fieldAnchor(anchor) },
        idempotencyKey: `${entry.id}:${type}`,
      }, { transaction: tx })
    }
  }
  return runtime.api.transaction(async (api, db) => {
    const store = db.comments
    const localizationStore = db.localization
    if (action === 'write' && model.localization !== 'none' && localizationStore) {
      // Match the content writer lock order so policy restriction cannot race a new localized anchor.
      await localizationStore.lockConfiguration(false)
      await localizationStore.lockModelLocalePolicy(model.id, false)
    }
    const localization = await runtime.readLocales(db)
    const locales = localization?.forModel(model) ?? []
    if (!store || !await access.allows(subject, action, documentAnchor)) return denied()
    if (body?.action === 'reattach') await db.lockLifecycleDocument(subject)
    if (action === 'write') await db.integrity?.lock(subject, false)
    const parent = await db.getDocument({ ...subject, stage: subject.stage })
    if (!parent || subject.stage === 'published' && !model.publishing) return missing()
    const projections = new Map<string, Promise<{ data: unknown; version?: number; updatedAt?: string }>>()
    const sourceFor = (anchor: CommentAnchor) => {
      if (anchor.scope !== 'localized') return Promise.resolve({ data: parent.data,
        ...(parent.version ? { version: parent.version } : {}), updatedAt: parent.updatedAt })
      const locale = anchor.locale
      let projection = projections.get(locale)
      if (!projection) {
        projection = db.getDocumentWithLocale({ ...subject, locale }).then(item => ({
          data: item?.localeDocument?.data,
          ...(item?.document.version ? { version: item.document.version } : {}),
          ...(item && { updatedAt: item.localeDocument && item.localeDocument.updatedAt > item.document.updatedAt
            ? item.localeDocument.updatedAt : item.document.updatedAt }),
        }))
        projections.set(locale, projection)
      }
      return projection
    }
    const fieldView = async (anchor: CommentAnchor) => {
      if (anchor.scope !== 'localized') return inspectAnchor(model, anchor, parent.data)
      const locale = anchor.locale
      if (model.localization === 'none' || !locales.includes(locale)) {
        return { ...inspectAnchor(model, anchor, undefined), valid: false }
      }
      const source = await sourceFor(anchor)
      const found = inspectAnchor(model, anchor, source.data)
      // Working placeholders can discuss top-level fields before a locale is created.
      return { ...found, valid: found.valid && (subject.stage === 'draft' || source.data !== undefined) }
    }
    const localeOf = (anchor: CommentAnchor) => model.localization === 'none' ? undefined
      : (anchor.scope === 'localized' ? anchor.locale : query.get('locale') ?? localization?.defaultLocale) ?? undefined
    const readableByLocale = new Map<string | undefined, Promise<boolean>>()
    const allows = async (intent: Action, anchor: CommentAnchor) => {
      if (!await access.allows(subject, intent, anchor)) return false
      const key = localeOf(anchor)
      if (model.localization !== 'none' && (!key || !locales.includes(key))) return false
      let readable = readableByLocale.get(key)
      if (!readable) {
        readable = api.hasRecordAccess({ ...subject, operation: 'read', ...(key ? { locale: key, allowMissingLocale: true } : {}), context: operationContext })
        readableByLocale.set(key, readable)
      }
      return readable
    }
    const authorize = async (anchor: CommentAnchor) => {
      if (!await allows(action, anchor)) return denied()
    }
    await authorize(documentAnchor)
    const readThread = async (id: unknown, lock = false) => {
      if (typeof id !== 'string' || !idPattern.test(id)) return missing()
      const thread = await store.get({ ...subject, threadId: id, lock })
      if (!thread) return missing()
      await authorize(thread.anchor)
      return thread
    }
    const paged = <T>(offset: number, limit: number, items: readonly T[]) =>
      ({ items: items.slice(0, limit), next: items.length > limit ? offset + limit : null })
    const threadView = async ({ detachedQuote, ...item }: StoredCommentThread) => {
      const field = await fieldView(item.anchor)
      const writable = subject.stage === 'draft' && await allows('write', item.anchor)
      let valid = field.valid
      if (valid && item.anchor.scope !== 'document' && item.anchor.selection) {
        const source = await sourceFor(item.anchor)
        try { validateSelection(model, item.anchor, source.data, source.version, source.updatedAt) }
        catch { valid = false }
      }
      const fieldOnly = fieldAnchor(item.anchor)
      const anchor = valid && fieldOnly.scope !== 'document' && item.anchor.scope !== 'document' && item.anchor.selection
        ? { ...fieldOnly, selection: item.anchor.selection } : fieldOnly
      const originalQuote = detachedQuote ?? (!valid && item.anchor.scope !== 'document' ? item.anchor.selection?.quote : undefined)
      const detached = item.anchor.scope !== 'document' && (!item.anchor.selection || !valid) && originalQuote !== undefined
      return { ...item, anchor, label: field.label, unavailable: !valid, writable,
        ...(detached ? { detached: true as const, originalQuote } : {}) }
    }

    if (body === undefined) {
      const view = query.get('view') ?? 'threads'
      const offset = Number(query.get('offset') ?? '0')
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) return invalid('Invalid comment page.')
      if (view === 'mentions') {
        const anchor = parseQueryAnchor(query, model, locales) ?? documentAnchor
        if (subject.stage === 'published') return denied()
        if (!await allows('write', documentAnchor) || !await allows('write', anchor)) return denied()
        if (!(await fieldView(anchor)).valid &&
          !(await store.anchors(subject)).some(item => commentAnchorKey(item.anchor) === commentAnchorKey(anchor))) return missing()
        const term = (query.get('q') ?? '').trim().toLowerCase().slice(0, 100)
        return { people: (await access.mentionable(subject, anchor, term)).filter(person => person.name.toLowerCase().includes(term)).slice(0, 10) }
      }
      if (view === 'replies') {
        const thread = await readThread(query.get('thread'))
        const around = query.get('around')
        if (around !== null && !idPattern.test(around)) return invalid('Invalid reply reference.')
        const [detail, replies] = await Promise.all([
          threadView(thread), store.replies(thread.id, offset, 30, around ?? undefined),
        ])
        if (!replies.targetFound) return missing()
        return { thread: detail, items: replies.items, next: replies.next, previous: replies.previous }
      }
      if (view === 'thread') {
        const item = await readThread(query.get('thread'))
        const detail = await threadView(item)
        return {
          thread: detail,
          access: {
            actorId: access.actor.id,
            writable: subject.stage === 'draft' && await allows('write', documentAnchor) &&
              await allows('write', item.anchor),
          },
        }
      }
      if (view !== 'threads' && view !== 'counts' && view !== 'selections') return invalid('Unknown comments view.')
      const anchors = (await Promise.all((await store.anchors(subject)).map(async item =>
        await allows('read', item.anchor) ? item : undefined))).filter(item => item !== undefined)
      if (view === 'counts') return {
        total: anchors.reduce((sum, item) => sum + item.open, 0),
        fields: Object.fromEntries(anchors.map(item => [commentAnchorKey(item.anchor), item.open])),
        writable: subject.stage === 'draft' && await allows('write', documentAnchor),
        actorId: access.actor.id,
      }
      if (view === 'selections') {
        const keys = anchors.flatMap(({ anchor }) => anchor.scope === 'document' ? [] : [commentAnchorKey(anchor)])
        const selections = await store.selections?.({ ...subject, keys, limit: 128 }) ?? []
        const items = await Promise.all(selections.map(async ({ threadId, anchor }): Promise<CommentHighlight | undefined> => {
          if (anchor.scope === 'document' || !anchor.selection || !await allows('read', anchor)) return
          const source = await sourceFor(anchor)
          try { validateSelection(model, anchor, source.data, source.version, source.updatedAt) }
          catch { return }
          const { sourceVersion, sourceUpdatedAt, start, end, quote } = anchor.selection
          const field = anchor.scope === 'localized' ? { scope: anchor.scope, path: anchor.path, locale: anchor.locale }
            : { scope: anchor.scope, path: anchor.path }
          return { threadId, anchor: field, range: { sourceVersion, sourceUpdatedAt, start, end, quote } }
        }))
        return { items: items.filter(item => item !== undefined) }
      }
      const anchor = parseQueryAnchor(query, model, locales)
      if (anchor) await authorize(anchor)
      const scope = query.get('scope') ?? 'all'
      const status = query.get('status') ?? 'open'
      if ((scope !== 'all' && scope !== 'document' && scope !== 'fields') ||
          (status !== 'all' && status !== 'open' && status !== 'resolved')) return invalid('Invalid discussion filter.')
      const items = await store.list({ ...subject, keys: anchors.map(item => commentAnchorKey(item.anchor)),
        ...(anchor ? { anchorKey: commentAnchorKey(anchor) } : {}), scope, status, offset, limit: 21 })
      return {
        ...paged(offset, 20, await Promise.all(items.map(threadView))),
        access: {
          actorId: access.actor.id,
          writable: subject.stage === 'draft' && await allows('write', documentAnchor) &&
            (!anchor || await allows('write', anchor)),
        },
      }
    }

    const intent = body.action
    if (intent !== 'create' && intent !== 'reply' && intent !== 'edit' && intent !== 'delete' && intent !== 'resolve' && intent !== 'reopen' && intent !== 'reattach') return invalid('Unknown comment action.')
    const allowed = intent === 'create' ? ['action', 'anchor', 'content'] : intent === 'reply' ? ['action', 'threadId', 'content', 'replyToCommentId']
      : intent === 'edit' ? ['action', 'threadId', 'commentId', 'version', 'content']
        : intent === 'delete' ? ['action', 'threadId', 'commentId', 'version']
          : intent === 'reattach' ? ['action', 'threadId', 'version', 'anchor'] : ['action', 'threadId', 'version']
    if (Object.keys(body).some(key => !allowed.includes(key))) return invalid('Unknown comment input.')
    const thread = intent === 'create' ? undefined : await readThread(body.threadId, true)
    const anchor = thread?.anchor ?? readAnchor(body.anchor, model, locales)
    await authorize(anchor)
    if (intent === 'create' && !(await fieldView(anchor)).valid) return invalid('This field is not available. Save new rows before commenting on them.', 'commentFieldUnavailable')
    if (intent === 'create' && anchor.scope !== 'document' && anchor.selection) {
      const source = await sourceFor(anchor)
      validateSelection(model, anchor, source.data, source.version, source.updatedAt)
    }
    const date = new Date().toISOString()
    if (intent === 'reattach') {
      const version = body.version
      if (!thread || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 || version !== thread.version) return conflict()
      const target = readAnchor(body.anchor, model, locales)
      await authorize(target)
      if (target.scope === 'document' || !target.selection || commentAnchorKey(target) !== commentAnchorKey(thread.anchor)) {
        return invalid('Choose a new text selection on the discussion’s original field.', 'commentSelectionStale')
      }
      const field = await fieldView(target)
      if (!field.valid) return invalid('This field is not available for reattachment.', 'commentFieldUnavailable')
      const source = await sourceFor(target)
      validateSelection(model, target, source.data, source.version, source.updatedAt)
      if (!store.reattach) return invalid('This comment store does not support reattachment.')
      if (!await store.reattach({ threadId: thread.id, version, anchor: target })) return conflict()
    } else if (intent === 'resolve' || intent === 'reopen') {
      if (!thread || body.version !== thread.version || Boolean(thread.resolvedAt) !== (intent === 'reopen')) return conflict()
      if (!await store.resolve({ threadId: thread.id, version: thread.version, actor: intent === 'resolve' ? access.actor : null,
        resolvedAt: intent === 'resolve' ? date : null })) return conflict()
    } else if (intent === 'delete') {
      const { commentId, version } = body
      if (typeof commentId !== 'string' || !idPattern.test(commentId) || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return invalid('Invalid comment deletion.')
      if (!await store.delete({ threadId: thread!.id, commentId, actorId: access.actor.id, version })) return conflict()
    } else {
      const content = await parseContent(body.content, () => access.mentionable(subject, fieldAnchor(anchor)))
      if (intent === 'create') {
        const entry: CommentEntry = { id: crypto.randomUUID(), author: access.actor, content, createdAt: date, editedAt: null, version: 1 }
        const threadId = crypto.randomUUID()
        if (anchor.scope === 'localized') {
          if (!localizationStore) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Localized discussion anchors require the runtime locale registry.')
          const current = await runtime.readLocales(db)
          if (!current?.initialized || !current.forModel(model).includes(anchor.locale)) {
            return invalid('Choose a registered language available for this model.', 'localeNotSupported')
          }
        }
        await store.create({ ...subject, threadId, anchor, root: entry })
        await notify(db, 'comment.mentioned', content.flatMap(part => part.type === 'mention' ? [part.id] : []), entry, threadId, anchor, localeOf(anchor))
        return { ok: true, threadId, commentId: entry.id }
      }
      let replyToCommentId: string | undefined
      if (intent === 'reply' && body.replyToCommentId !== undefined) {
        if (typeof body.replyToCommentId !== 'string' || !idPattern.test(body.replyToCommentId) ||
          !await store.replyTarget(thread!.id, body.replyToCommentId)) return missing()
        replyToCommentId = body.replyToCommentId
      }
      const entry: CommentEntry = {
        id: crypto.randomUUID(), author: access.actor, content, createdAt: date, editedAt: null, version: 1,
        ...(replyToCommentId ? { replyToCommentId } : {}),
      }
      if (intent === 'reply' && thread) {
        if (thread.resolvedAt) return conflict()
        await store.reply(thread.id, entry)
        const mentioned = [...new Set(content.flatMap(part => part.type === 'mention' ? [part.id] : []))]
        await notify(db, 'comment.mentioned', mentioned, entry, thread.id, thread.anchor, localeOf(thread.anchor))
        const participants = (await store.participants(thread.id)).filter(id => !mentioned.includes(nativeActorId(id)))
        await notify(db, 'comment.reply', participants, entry, thread.id, thread.anchor, localeOf(thread.anchor))
        return { ok: true, threadId: thread.id, commentId: entry.id }
      } else if (thread && intent === 'edit') {
        const { commentId, version } = body
        if (typeof commentId !== 'string' || !idPattern.test(commentId) || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return invalid('Invalid comment edit.')
        if (!await store.edit({ threadId: thread.id, commentId, actorId: access.actor.id, version, content, editedAt: date })) return conflict()
      }
    }
    return { ok: true }
  })
}

function parseQueryAnchor(query: URLSearchParams, model: CompiledModel, locales: readonly string[]) {
  const value = query.get('anchor')
  if (value === null) return undefined
  try { return readAnchor(JSON.parse(value), model, locales) } catch { return invalid('Invalid comment field filter.') }
}
