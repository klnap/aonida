/** A record's stable public identity. Include only fields selected for static route generation. */
export interface StaticPathRecord {
  readonly id: string
}

/** A localized static route with the source identity available to the page renderer. */
export interface LocalizedStaticPath {
  readonly params: Readonly<{ locale: string; slug: string }>
  readonly props: Readonly<{ id: string; locale: string; slug: string }>
}

export interface LocalizedStaticPathOptions<T extends StaticPathRecord> {
  /** Model name used in collision diagnostics. */
  readonly model: string
  /** Public locale identifiers. Paths are returned in lexical locale and slug order. */
  readonly locales: readonly string[]
  /** Return published records from the typed Content SDK, usually via client.paginate(). */
  readonly read: (locale: string) => AsyncIterable<T>
  /** Return the selected localized slug, or null when the record has no route in this locale. */
  readonly slug: (record: T) => string | null | undefined
}

/** Raised when two public records would claim the same localized route. */
export class StaticPathCollisionError extends Error {
  readonly model: string
  readonly locale: string
  readonly slug: string
  readonly recordIds: readonly [string, string]

  constructor(model: string, locale: string, slug: string, recordIds: readonly [string, string]) {
    super(`Static route collision for ${model} at /${locale}/${slug} between records ${recordIds[0]} and ${recordIds[1]}.`)
    this.name = 'StaticPathCollisionError'
    this.model = model
    this.locale = locale
    this.slug = slug
    this.recordIds = recordIds
  }
}

function routeSegment(value: unknown, subject: string): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 255 ||
    value === '.' ||
    value === '..' ||
    /[\p{Cc}/?#\\%]/u.test(value)
  )
    throw new TypeError(`Invalid ${subject} route segment.`)
  return value
}

/** Collect deterministic localized routes from published records read through the caller's SDK. */
export async function localizedStaticPaths<T extends StaticPathRecord>(
  options: LocalizedStaticPathOptions<T>,
): Promise<readonly LocalizedStaticPath[]> {
  if (typeof options.model !== 'string' || !options.model || options.model.length > 128 || /[\p{Cc}]/u.test(options.model)) throw new TypeError('Invalid static path model.')
  const locales = options.locales.map(locale => routeSegment(locale, 'locale')).sort()
  if (new Set(locales).size !== locales.length) throw new TypeError('Static path locales must be unique.')

  const routes = new Map<string, LocalizedStaticPath>()
  const identities = new Map<string, string>()
  for (const locale of locales) {
    for await (const record of options.read(locale)) {
      if (!record || typeof record.id !== 'string' || !record.id || record.id.length > 256 || /[\p{Cc}]/u.test(record.id))
        throw new TypeError(`Invalid record identity while generating ${options.model} routes for ${locale}.`)
      const slug = options.slug(record)
      if (slug == null) continue
      routeSegment(slug, 'slug')
      const identity = locale + '\0' + record.id
      const previousSlug = identities.get(identity)
      if (previousSlug !== undefined) {
        if (previousSlug !== slug)
          throw new TypeError(`Record ${record.id} returned inconsistent slugs for ${options.model} in ${locale}.`)
        continue
      }
      identities.set(identity, slug)
      const key = locale + '\0' + slug
      const existing = routes.get(key)
      if (existing && existing.props.id !== record.id)
        throw new StaticPathCollisionError(options.model, locale, slug, [existing.props.id, record.id])
      routes.set(key, {
        params: { locale, slug },
        props: { id: record.id, locale, slug },
      })
    }
  }
  return [...routes.values()].sort((a, b) =>
    (a.params.locale < b.params.locale ? -1 : a.params.locale > b.params.locale ? 1 : 0) ||
    (a.params.slug < b.params.slug ? -1 : a.params.slug > b.params.slug ? 1 : 0) ||
    (a.props.id < b.props.id ? -1 : a.props.id > b.props.id ? 1 : 0))
}
