import { createHash, randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'

// Preserve the deployed digest encoding and key prefix contract.
const digest = (value: string) => createHash('sha256').update(value).digest('base64url')
interface Issue {
  userId: string
  name: string
  prefix: string
  expiresIn?: number
  permissions: Record<string, string[]>
  metadata: object
}

export function machineKeys(pool: Pool) {
  return {
    async issue(input: Issue, db: Pool | PoolClient = pool) {
      const key = input.prefix + randomBytes(36).toString('base64url')
      const id = randomBytes(24).toString('hex')
      const result = await db.query(`INSERT INTO public.apikey
        (id, "configId", name, start, "referenceId", prefix, key, enabled, "rateLimitEnabled",
         "rateLimitTimeWindow", "rateLimitMax", "requestCount", "expiresAt", "createdAt", "updatedAt", permissions, metadata)
        VALUES ($1,'default',$2,$3,$4,$5,$6,true,true,60000,600,0,
          clock_timestamp() + $7 * interval '1 second',clock_timestamp(),clock_timestamp(),$8,$9)`,
      [id, input.name, key.slice(0, 8), input.userId, input.prefix, digest(key), input.expiresIn ?? null,
        JSON.stringify(input.permissions), JSON.stringify(input.metadata)])
      if (result.rowCount !== 1) throw new Error('Credential issuance failed.')
      return { id, key }
    },
    async verify(value: string) {
      // Preserve the inactivity window. PostgreSQL rechecks the count after
      // waiting for another writer, including a concurrent revoke or rotation.
      const hash = digest(value)
      const reset = '("lastRequest" IS NULL OR "lastRequest" <= clock_timestamp() - greatest(60000, "rateLimitTimeWindow") * interval \'1 millisecond\')'
      const result = await pool.query(`UPDATE public.apikey SET "lastRequest" = clock_timestamp(),
        "requestCount" = CASE WHEN ${reset} THEN 1 ELSE "requestCount" + 1 END
        WHERE key = $1 AND "configId" = 'default' AND enabled AND remaining IS NULL
          AND ("expiresAt" IS NULL OR "expiresAt" > clock_timestamp())
          AND (${reset} OR "requestCount" < least(600, "rateLimitMax"))
        RETURNING id, name, "referenceId", permissions, metadata`, [hash])
      if (result.rowCount === 1) return { valid: true, key: result.rows[0] }
      const state = await pool.query(`WITH expired AS (
        DELETE FROM public.apikey WHERE key = $1 AND "configId" = 'default' AND "expiresAt" <= clock_timestamp()
      ) SELECT 1 FROM public.apikey WHERE key = $1 AND "configId" = 'default' AND enabled
        AND ("expiresAt" IS NULL OR "expiresAt" > clock_timestamp())`, [hash])
      return { valid: false, error: { code: state.rowCount ? 'RATE_LIMITED' : 'INVALID' } }
    },
  }
}
