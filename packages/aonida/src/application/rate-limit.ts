import { createHash, randomInt, randomUUID } from 'node:crypto'
import { applicationPool } from '../database/postgres/owned-pool.js'
import { transactionActive } from '../execution/scope.js'
import { OperationError } from '../errors.js'

export interface Budget { readonly limit: number; /** Seconds */ readonly window: number }
export class BudgetExceeded extends OperationError {
  constructor(readonly retryAfter: number) { super('RATE_LIMITED', 'Operation rate limit exceeded.') }
}

// Reuse the browser limiter's PostgreSQL table, clock and fixed-window semantics.
// Saturate at ceiling + 1 so the denying statement can report the same reset time.
export function rateLimiter(database: object | undefined, namespace: string | undefined, scope: string) {
  return Object.freeze({
    async consume({ key, limit, window }: Budget & { readonly key: string }) {
      if (transactionActive()) throw new OperationError('INVALID_OPERATION', 'Consume rate limits before entering a transaction.')
      if (!key || typeof key !== 'string' || key.length > 512 || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000000 ||
          !Number.isSafeInteger(window) || window < 1 || window > 86400) throw new OperationError('INVALID_OPERATION', 'Invalid rate limit or key.')
      const digest = createHash('sha256').update(JSON.stringify([namespace ?? 'default', scope, key])).digest('hex')
      try {
        const pool = await applicationPool(database)
        if (!pool) throw new Error()
        const { rows } = await pool.query(`INSERT INTO public.rate_limit AS r (id,key,count,"lastRequest")
          VALUES ($1,$2,1,floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
          ON CONFLICT (key) DO UPDATE SET count = CASE WHEN r."lastRequest" <= excluded."lastRequest" - $3 THEN 1 ELSE least($4,r.count+1) END,
            "lastRequest" = CASE WHEN r."lastRequest" <= excluded."lastRequest" - $3 THEN excluded."lastRequest" ELSE r."lastRequest" END
          RETURNING count, "lastRequest", extract(epoch FROM clock_timestamp()) * 1000 AS observed`,
        [randomUUID(), 'business:' + digest, window * 1000, limit + 1])
        const used = Number(rows[0].count)
        const reset = Number(rows[0].lastRequest) + window * 1000
        if (randomInt(16) === 0) await pool.query(`DELETE FROM public.rate_limit WHERE id IN (SELECT id FROM public.rate_limit
          WHERE key LIKE 'business:%' AND "lastRequest" < extract(epoch FROM clock_timestamp()) * 1000 - 86400000
          LIMIT 128 FOR UPDATE SKIP LOCKED)`)
        return { allowed: used <= limit, limit, remaining: Math.max(0, limit - used),
          retryAfter: used <= limit ? 0 : Math.max(1, Math.ceil((reset - Number(rows[0].observed)) / 1000)), resetAt: new Date(reset).toISOString() }
      } catch { throw new OperationError('LIMIT_UNAVAILABLE', 'Rate limit enforcement unavailable.') }
    },
  })
}
