export const editorialFeedModes = ['drafts', 'edited', 'published'] as const
export type EditorialFeedMode = typeof editorialFeedModes[number]
export const editorialFeedDefaultLimit = 20
export const editorialFeedMaxLimit = 50

export interface EditorialFeedEntry {
  readonly model: string
  readonly id: string
  readonly locale?: string
  readonly title?: string
  readonly status?: 'draft' | 'modified' | 'published'
  readonly occurredAt: string
}

/**
 * Allowlist issued by the server after authorizing editorial identity and timestamps.
 * One grant per model and perspective. Its IDs and locales must be authorized in
 * every combination. Omit a model when its policy cannot be expressed here.
 */
export interface EditorialFeedGrant {
  readonly model: string
  readonly ids: 'all' | readonly string[]
  readonly locales: 'unlocalized' | 'all' | readonly string[]
  readonly perspective: 'draft' | 'published'
  /** Allows comparison against the published projection and disclosure of its result. */
  readonly comparePublication?: true
  /** Omit unless this exact field is readable for the entire scope. */
  readonly titleField?: string
}

export interface EditorialFeedQuery {
  readonly mode: EditorialFeedMode
  readonly locale?: string
  readonly limit: number
  readonly grants: readonly EditorialFeedGrant[]
  readonly signal?: AbortSignal
}
