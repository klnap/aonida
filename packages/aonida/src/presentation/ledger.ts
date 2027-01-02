import { scrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { Token } from './protocol.js'

const derive = promisify(scrypt)
type Grant = {
  claims: Token
  actor: string
  authorize: () => Promise<boolean>
  uses: number
  until: number
  limit: number
  hash: Buffer | null
}

// An unknown grant always fails closed, including after issuer restart.
export class PresentationLedger {
  private readonly grants = new Map<string, Grant>()
  private readonly buckets = new Map<string, { until: number; count: number }>()
  constructor(private readonly clock = () => Math.floor(Date.now() / 1000)) {}

  allow(actor: string) {
    const now = this.clock()
    for (const [id, entry] of this.buckets) if (entry.until <= now) this.buckets.delete(id)
    for (const [id, entry] of this.grants) if (entry.until <= now) this.grants.delete(id)
    const bucket = this.buckets.get(actor) ?? { until: now + 60, count: 0 }
    this.buckets.set(actor, bucket)
    return ++bucket.count <= 30
  }

  record(claims: Token, actor: string, options: { password?: string; limit?: number }, authorize: Grant['authorize']) {
    const { jti, mode, exp } = claims
    const limit = mode === 'share' ? options.limit ?? Number.MAX_SAFE_INTEGER : 1
    if (!Number.isSafeInteger(limit) || limit < 1 || this.grants.has(jti)) throw new Error('Invalid Presentation grant')
    const hash = options.password ? scryptSync(options.password, jti, 32) : null
    this.grants.set(jti, { claims, actor, authorize, uses: 0, until: exp, limit, hash })
  }

  async consume(jti: string, password = '') {
    const grant = this.grants.get(jti)
    if (!grant || grant.claims.exp <= this.clock() || grant.uses >= grant.limit) return false
    if (grant.hash && !timingSafeEqual(grant.hash, await derive(password, jti, 32) as Buffer)) return false
    if (!await grant.authorize()) return false
    // Re-check all mutable state after the last await so concurrent exchanges cannot race.
    if (this.grants.get(jti) !== grant || grant.claims.exp <= this.clock() || grant.uses >= grant.limit) return false
    grant.uses++
    if (grant.claims.mode === 'live') grant.until = this.clock() + 3600
    return true
  }

  async active(jti: string) {
    const grant = this.grants.get(jti)
    if (!grant?.uses || grant.claims.mode === 'published' || grant.until <= this.clock()) return false
    if (!await grant.authorize()) {
      this.grants.delete(jti)
      return false
    }
    if (this.grants.get(jti) !== grant || grant.until <= this.clock()) return false
    if (grant.claims.mode === 'live') grant.until = this.clock() + 3600
    return true
  }

  list(actor: string) {
    return [...this.grants.values()].filter(g => g.actor === actor && g.claims.mode === 'share' && g.until > this.clock())
      .map(({ claims: { jti, model, documentId, locale, exp, perspective }, uses, limit }) =>
        ({ jti, model, documentId, locale, exp, perspective, uses, limit }))
  }

  revoke(jti: string, actor: string) {
    const grant = this.grants.get(jti)
    return grant?.actor === actor && grant.claims.mode === 'share' && this.grants.delete(jti)
  }
}
