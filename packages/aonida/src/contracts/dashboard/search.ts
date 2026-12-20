export interface DashboardSearchInput {
  readonly q: string
  readonly pagination?: import('@aonida/sdk/contracts').PaginationInput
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
  readonly pagination: import('@aonida/sdk/contracts').PaginationResult<import('@aonida/sdk/contracts').PaginationInput>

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

// Map a folded literal back to the original UTF-16 boundaries, including combining marks.
export function searchSpan(text: string, query: string): [number, number] | undefined {
  const fold = (value: string) => value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/\s+/gu, ' ')
  const term = fold(query).trim().replace(/^"(.+)"$/u, '$1').trim()
  if (!term) return
  const offsets: number[] = []
  let normalized = ''
  for (const part of text.matchAll(/\s+|\P{M}\p{M}*/gu)) {
    const folded = fold(part[0])
    for (let i = 0; i < folded.length; i++) offsets.push(part.index)
    normalized += folded
  }
  offsets.push(text.length)
  const index = normalized.indexOf(term)
  if (index < 0 || offsets[index] === offsets[index - 1] || offsets[index + term.length] === offsets[index + term.length - 1]) return
  return [offsets[index]!, offsets[index + term.length]!]
}
