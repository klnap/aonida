import type { NextConfig } from 'next'

// Long lifetimes rely on event-driven invalidation. Lower this where invalidation delivery is not reliable.
const revalidate = Number(process.env.CMS_CACHE_REVALIDATE_SECONDS ?? 31_536_000)
if (!Number.isInteger(revalidate) || revalidate < 60) throw new Error('CMS_CACHE_REVALIDATE_SECONDS must be an integer of at least 60.')
const profile = { stale: 300, revalidate, expire: revalidate + 30 * 86_400 }

const config: NextConfig = {
  cacheComponents: true,
  cacheLife: { cmsLocalization: profile, cmsContent: profile },
}

export default config
