import { createCacheInvalidationHandler } from '@klnap/cache-invalidation/consumers/next'
import { cache } from '@/cms/cache'

const secret = process.env.CACHE_INVALIDATION_SECRET
const source = process.env.CMS_EVENT_SOURCE

// Fails closed: without a signing secret and the CMS event source there is no handler at all.
// The handler verifies the Standard Webhooks signature over the raw body (with timestamp tolerance),
// bounds the body, validates events against the schemas in cms/cache.ts and only ever revalidates tags
// produced by this application's own rules, never tags or URLs taken from the request.
export const POST = secret && source
  ? createCacheInvalidationHandler({ cache, secret, allowedSources: [source], maxBodyBytes: 256 * 1024 })
  : () => Response.json({ error: 'Revalidation is not configured.' }, { status: 503 })
