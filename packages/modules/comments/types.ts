export interface CommentIdentity {
  readonly id: string
  readonly name: string
}

/** Advisory presence from one authenticated browser session and editor tab. */
export interface EditorPresence {
  readonly actor: CommentIdentity
  readonly locale: string | null
  readonly fieldPath: readonly string[] | null
  readonly activity: 'editing'
  readonly updatedAt: string
  readonly expiresAt: string
}

export type CommentAnchor =
  | { readonly scope: 'document' }
  | { readonly scope: 'shared'; readonly path: readonly string[]; readonly selection?: CommentSelection }
  | { readonly scope: 'localized'; readonly path: readonly string[]; readonly locale: string; readonly selection?: CommentSelection }

/** A bounded text range tied to a saved source and stable Rich Text block. */
export interface CommentSelection {
  readonly version: 1
  readonly sourceVersion: number
  readonly sourceUpdatedAt: string
  readonly start: { readonly blockId: string; readonly offset: number }
  readonly end: { readonly blockId: string; readonly offset: number }
  readonly quote: string
  readonly before: string
  readonly after: string
}

export interface CommentHighlight {
  readonly threadId: string
  readonly anchor: Exclude<CommentAnchor, { scope: 'document' }>
  readonly range: Pick<CommentSelection, 'sourceVersion' | 'sourceUpdatedAt' | 'start' | 'end' | 'quote'>
}

export type CommentPart = { readonly type: 'text'; readonly text: string }
  | { readonly type: 'mention'; readonly id: string; readonly label: string }

export interface CommentEntry {
  readonly id: string
  readonly author: CommentIdentity
  readonly content: readonly CommentPart[]
  readonly createdAt: string
  readonly editedAt: string | null
  readonly version: number
  readonly replyToCommentId?: string
  readonly replyReference?: { readonly authorName: string; readonly excerpt: string } | null
}

export interface CommentThread {
  readonly id: string
  readonly anchor: CommentAnchor
  readonly root: CommentEntry
  readonly replies: number
  readonly resolvedAt: string | null
  readonly resolvedBy: CommentIdentity | null
  readonly version: number
}

export interface CommentThreadView extends CommentThread {
  readonly label: string
  readonly unavailable: boolean
  readonly detached?: true
  readonly originalQuote?: string
  readonly writable?: boolean
}

export interface CommentPage<T> {
  readonly items: readonly T[]
  readonly next: number | null
  readonly previous?: number | null
}
export type CommentScope = 'all' | 'document' | 'fields'
export type CommentStatus = 'all' | 'open' | 'resolved'

export function commentAnchorKey(anchor: CommentAnchor): string {
  return anchor.scope === 'document' ? 'document' : JSON.stringify([anchor.scope, anchor.scope === 'localized' ? anchor.locale : null, anchor.path])
}
