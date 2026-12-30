type ContentChange = {
  readonly change: 'created' | 'updated' | 'removed'
  readonly model: string
  readonly locale: string | null
  readonly before: { slug?: string | undefined } | null
  readonly after: { slug?: string | undefined } | null
}

/** Use only the verified change identities. A delayed event can evict a lookup, never restore it. */
export function contentInvalidation(data: ContentChange, immediateModels: ReadonlySet<string>) {
  const previous = data.before?.slug
  const next = data.after?.slug
  const immediate = data.change !== 'updated' || previous !== next || immediateModels.has(data.model)
  const slugs = immediate
    ? [...new Set([previous, next].filter((slug): slug is string => slug !== undefined))]
    : []
  return { locale: data.locale ?? 'shared', immediate, slugs }
}
