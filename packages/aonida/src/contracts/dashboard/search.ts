export interface DashboardSearchInput {
  readonly q: string
  readonly locale?: string
  readonly allLocales?: boolean
  readonly scope?: 'all' | 'media'
  readonly model?: string | readonly string[]
  readonly stage: 'draft' | 'published'
}

export interface DashboardSearchResult {
  readonly kind: 'document' | 'singleton' | 'media'
  readonly model: string
  readonly id: string
  readonly title: string
  readonly collection: string
  readonly singleton: boolean
  readonly stage: 'draft' | 'published'
  readonly locale?: string
}

export interface DashboardSearchResponse {
  readonly tags?: readonly { readonly id: string; readonly name: string }[]
  readonly results: readonly DashboardSearchResult[]
  /** True when more matching logical records exist than fit in the results. */
  readonly truncated: boolean
}

export interface DashboardSearchReference {
  readonly model: string
  readonly id: string
  readonly available: boolean
  readonly title?: string
  readonly collection?: string
  readonly singleton?: boolean
  readonly stage: 'draft' | 'published'
  readonly locale?: string
}

export interface DashboardSearchReferencesResponse {
  readonly references: readonly DashboardSearchReference[]
}
