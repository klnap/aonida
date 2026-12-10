import type { DocumentReference } from '../../../../runtime/src/database/types.js'
import type { CommentAnchor, CommentEntry, CommentIdentity, CommentPart, CommentScope, CommentStatus, CommentThread } from './types.js'

export interface CommentThreadQuery extends DocumentReference {
  readonly keys: readonly string[]
  readonly anchorKey?: string
  readonly scope: CommentScope
  readonly status: CommentStatus
  readonly offset: number
  readonly limit: number
}

export interface CommentStorage {
  anchors(input: DocumentReference): Promise<readonly { anchor: CommentAnchor; open: number }[]>
  list(input: CommentThreadQuery): Promise<readonly CommentThread[]>
  get(input: DocumentReference & { threadId: string; lock?: boolean }): Promise<CommentThread | null>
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
  resolve(input: { threadId: string; version: number; actor: CommentIdentity | null; resolvedAt: string | null }): Promise<boolean>
}
