import 'server-only'
import { revalidateTag } from 'next/cache'
import * as v from 'valibot'
import { defineCache } from '@klnap/cache-invalidation/consumers/next'
import { websiteConfig } from './config'

/** CloudEvent types the CMS Transactional Outbox emits for public delivery. */
export const contentChanged = 'tbd.cms.content.changed.v1'
export const localizationChanged = 'tbd.cms.localization.changed.v1'
export const orderingChanged = 'tbd.cms.ordering.changed.v1'

const identity = v.object({ slug: v.optional(v.string()) })

/** Models whose content gates routing (exposed website locales): every change expires immediately, never stale-while-revalidate. */
const immediateModels = new Set(['site-settings'])

/**
 * One definition feeds both sides: the cached data functions tag with `cache.tags`, and the revalidation
 * route maps events with the same helpers, so tag strings are never written twice. `ns` is the CMS
 * installation namespace. A locale-less (unlocalized) document uses the locale label "shared".
 *
 * Profiles: an ordinary update uses stale-while-revalidate (revalidateTag(tag, 'max'), through the
 * executor below). Creation, removal and slug changes use immediate expiration (the default
 * { expire: 0 }) so a cached "not found", a removed document or an old slug is not served from the server
 * cache once the event is processed. Localization changes also expire immediately.
 */
export const cache = defineCache({
  schemas: {
    [contentChanged]: v.object({
      model: v.string(), id: v.string(), locale: v.nullable(v.string()),
      change: v.picklist(['created', 'updated', 'removed']),
      before: v.nullable(identity), after: v.nullable(identity),
    }),
    [localizationChanged]: v.object({
      operation: v.picklist(['registered', 'updated', 'default-changed', 'removed', 'model-policy-changed']),
      locale: v.optional(v.string()), previousDefaultLocale: v.optional(v.string()),
      defaultLocale: v.string(), model: v.optional(v.string()),
    }),
    [orderingChanged]: v.object({ model: v.string(), source: v.string(), contextId: v.nullable(v.string()), locale: v.nullable(v.string()) }),
  },
  tags: {
    localization: 'tbd:[ns]:localization',
    model: 'tbd:[ns]:model:[model]',
    modelLocale: 'tbd:[ns]:model:[model]:locale:[locale]',
    document: 'tbd:[ns]:document:[model]:[id]',
    documentLocale: 'tbd:[ns]:document:[model]:[id]:locale:[locale]',
    slug: 'tbd:[ns]:slug:[model]:[locale]:[slug]',
  },
  rules: ({ tags, on }) => ({
    [contentChanged]: on(contentChanged, ({ data }) => {
      const ns = websiteConfig().namespace
      const { model, id } = data
      const locale = data.locale ?? 'shared'
      const dependents = [tags.model({ ns, model }), tags.modelLocale({ ns, model, locale }), tags.document({ ns, model, id }), tags.documentLocale({ ns, model, id, locale })]
      const slugChanged = data.before?.slug !== data.after?.slug
      if (data.change === 'updated' && !slugChanged && !immediateModels.has(model)) {
        return { operations: dependents.map(tag => ({ layer: 'staleWhileRevalidate', value: tag })) }
      }
      // Old and new lookups: a changed slug must stop resolving the old one and start resolving the new one.
      const slugs = [...new Set([data.before?.slug, data.after?.slug])].flatMap(slug => slug === undefined ? [] : [tags.slug({ ns, model, locale, slug })])
      return { tags: [...dependents, ...slugs] }
    }),
    [localizationChanged]: on(localizationChanged, ({ data }) => {
      const ns = websiteConfig().namespace
      // Only public models are announced, so a model-scoped event is safe to turn into a model tag.
      return { tags: [tags.localization({ ns }), ...(data.model ? [tags.model({ ns, model: data.model })] : [])] }
    }),
    [orderingChanged]: on(orderingChanged, ({ data }) => {
      const ns = websiteConfig().namespace
      return { tags: [tags.model({ ns, model: data.model }), ...(data.locale ? [tags.modelLocale({ ns, model: data.model, locale: data.locale })] : [])] }
    }),
  }),
  execute: {
    // Only tags built by the rules above reach this executor; anything else is refused.
    staleWhileRevalidate: ({ value }) => {
      if (typeof value !== 'string' || !value.startsWith('tbd:') || value.length > 256) throw new TypeError('Unexpected cache tag.')
      revalidateTag(value, 'max')
    },
  },
})
