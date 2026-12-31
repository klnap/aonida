import type { CompiledModel } from 'aonida/models/schema'
import type { DocumentReference } from "aonida/database"
import type { CommentAnchor, CommentEntry, CommentIdentity, CommentPart, CommentScope, CommentStatus, CommentThread, CommentSelection, EditorPresence } from './types.js'

export interface CommentThreadQuery extends DocumentReference {
  readonly keys: readonly string[]
  readonly anchorKey?: string
  readonly scope: CommentScope
  readonly status: CommentStatus
  readonly offset: number
  readonly limit: number
}

export interface CommentSelectionMapping {
  readonly key: string
  readonly threadId: string
  readonly selection: Pick<CommentSelection, 'start' | 'end' | 'quote' | 'before' | 'after'> | null
}

export interface CommentSaveMapping extends DocumentReference {
  readonly definition: CompiledModel
  readonly before: unknown
  readonly after: unknown
  readonly locale?: string
  readonly changedFields: readonly string[]
  readonly keys: readonly string[]
  readonly sourceVersion: number
  readonly targetVersion: number
  readonly targetUpdatedAt: string
  readonly authorize?: (anchor: Exclude<CommentAnchor, { scope: 'document' }>) => boolean | Promise<boolean>
  readonly mapped: readonly CommentSelectionMapping[]
}

export interface StoredCommentThread extends CommentThread {
  readonly detachedQuote?: string
}

export interface CommentStorage {
  presence(input: { readonly model: string; readonly id: string }): Promise<readonly EditorPresence[]>
  heartbeat(input: { readonly model: string; readonly id: string; readonly sessionId: string; readonly clientId: string; readonly actor: CommentIdentity; readonly locale: string | null; readonly fieldPath: readonly string[] | null; readonly now: Date; readonly expiresAt: Date }): Promise<void>
  leave(input: { readonly model: string; readonly id: string; readonly actorId: string; readonly sessionId: string; readonly clientId: string }): Promise<void>
  prunePresence(limit?: number): Promise<number>
  anchors(input: DocumentReference): Promise<readonly { anchor: CommentAnchor; open: number }[]>
  selections?(input: DocumentReference & { readonly keys: readonly string[]; readonly limit: number }): Promise<readonly {
    readonly threadId: string; readonly anchor: CommentAnchor
  }[]>
  list(input: CommentThreadQuery): Promise<readonly StoredCommentThread[]>
  get(input: DocumentReference & { threadId: string; lock?: boolean }): Promise<StoredCommentThread | null>
  /** Resolve comment destinations in bulk without retrieving message bodies. */
  findTargets(input: readonly { readonly threadId: string; readonly commentId: string }[]): Promise<readonly (DocumentReference & {
    readonly threadId: string; readonly commentId: string; readonly anchor: CommentAnchor
  })[]>
  create(input: DocumentReference & { threadId: string; anchor: CommentAnchor; root: CommentEntry }): Promise<void>
  replies(threadId: string, offset: number, limit: number, around?: string): Promise<{
    readonly items: readonly CommentEntry[]
    readonly offset: number
    readonly next: number | null
    readonly previous: number | null
    readonly targetFound: boolean
  }>
  replyTarget(threadId: string, commentId: string): Promise<boolean>
  participants(threadId: string): Promise<readonly string[]>
  reply(threadId: string, entry: CommentEntry): Promise<void>
  edit(input: { threadId: string; commentId: string; actorId: string; version: number; content: readonly CommentPart[]; editedAt: string }): Promise<boolean>
  delete(input: { threadId: string; commentId: string; actorId: string; version: number }): Promise<boolean>
  resolve(input: { threadId: string; version: number; actor: CommentIdentity | null; resolvedAt: string | null }): Promise<boolean>
  mapSelections?(input: CommentSaveMapping): Promise<void>
  reattach?(input: { threadId: string; version: number; anchor: CommentAnchor }): Promise<boolean>
}
