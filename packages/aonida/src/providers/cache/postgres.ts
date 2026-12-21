import { encodedLimit } from './codec.js'
import { createHash } from 'node:crypto'
import { Pool } from 'pg'
import { OperationError } from '../../errors.js'
import { cacheSettings, limit, type CacheOptions, type CacheProvider } from './coordinator.js'

/** Explicit maintenance operation. No table creation on the request path. */
export async function preparePostgresCache(url: string) {
  const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 5000 })
  try {
    await pool.query(`CREATE UNLOGGED TABLE IF NOT EXISTS public.aonida_cache_results (
      namespace text NOT NULL, slot integer NOT NULL, key text NOT NULL, payload text NOT NULL,
      expires timestamptz NOT NULL, PRIMARY KEY(namespace, slot))`)
    await pool.query('CREATE INDEX IF NOT EXISTS results_expiry ON public.aonida_cache_results (namespace, expires)')
  } finally { await pool.end() }
}

// The factory retains standalone and separate-database support. App composition
// supplies the existing native pool only for the identical connection URL.
const bindings = new WeakMap<CacheProvider, { url: string; open(pool: Pool): ReturnType<CacheProvider['open']> }>()
export function withCachePool(provider: CacheProvider, connection: { url: string; resolve(): Promise<Pool> } | undefined) {
  const binding = bindings.get(provider)
  if (!binding || !connection || binding.url !== connection.url) return provider
  return connection.resolve().then(pool => ({ ...provider, open: () => binding.open(pool) }))
}

export function postgresCache(options: CacheOptions & {
  compression?: boolean; url: string; namespace: string; secret: string; maxEntries?: number
}): CacheProvider {
  const { url, namespace, secret, maxEntries, ...limits } = options
  if (!URL.canParse(url) || !['postgres:', 'postgresql:'].includes(new URL(url).protocol))
    throw new OperationError('INVALID_CONFIG', 'Supply a PostgreSQL cache URL.')
  const capacity = limit(maxEntries, 4096, 100000)
  const slot = (key: string) => createHash('sha256').update(key).digest().readUInt32BE() % capacity
  const provider: CacheProvider = { ...limits, identity: () => ({ namespace, secret }), open: () => open() }
  function open(shared?: Pool): ReturnType<CacheProvider['open']> {
    const pool = shared ?? new Pool({ connectionString: url, max: 2, connectionTimeoutMillis: timeout,
      statement_timeout: timeout, query_timeout: timeout, idleTimeoutMillis: 10000 })
    if (!shared) pool.on('error', () => { /* An idle connection failed. Never log the connection string. */ })
    let sweeping = false
    const timer = setInterval(async () => {
      if (sweeping) return
      sweeping = true
      try {
        await pool.query(`DELETE FROM public.aonida_cache_results WHERE ctid IN
          (SELECT ctid FROM public.aonida_cache_results WHERE namespace=$1 AND expires <= now()
           ORDER BY expires LIMIT 128 FOR UPDATE SKIP LOCKED)`, [namespace])
      } catch { /* Expired rows are also rejected on lookup and reclaimed by fills. */ }
      finally { sweeping = false }
    }, 30000)
    timer.unref()
    async function replace(key: string, expected: string | undefined, value: string, ttl: number) {
      if (Buffer.byteLength(value) > bytes) return false
      const args = [namespace, slot(key), key, value, ttl]
      // A collision is a miss. Never displace a live entry for another key.
      const result = expected === undefined
        ? await pool.query(`INSERT INTO public.aonida_cache_results AS current (namespace,slot,key,payload,expires)
            VALUES ($1,$2,$3,$4, statement_timestamp() + $5 * interval '1 millisecond')
            ON CONFLICT(namespace,slot) DO UPDATE SET key=excluded.key, payload=excluded.payload,
              expires=excluded.expires WHERE current.expires <= statement_timestamp()`, args)
        : await pool.query(`UPDATE public.aonida_cache_results SET payload=$4,
            expires=statement_timestamp() + $5 * interval '1 millisecond'
            WHERE namespace=$1 AND slot=$2 AND key=$3 AND payload=$6 AND expires > statement_timestamp()`,
          [...args, expected])
      return result.rowCount === 1
    }
    return {
      async get(key, maxBytes) {
        const result = await pool.query(`SELECT payload FROM public.aonida_cache_results
          WHERE namespace=$1 AND slot=$2 AND key=$3 AND expires > statement_timestamp()
          AND octet_length(payload) <= $4`, [namespace, slot(key), key, maxBytes])
        return result.rows[0]?.payload
      },
      async pair(key, journal, maxBytes) {
        const result = await pool.query(`SELECT key,payload FROM public.aonida_cache_results
          WHERE namespace=$1 AND slot IN ($2,$3) AND key IN ($4,$5)
          AND expires > statement_timestamp() AND octet_length(payload) <= $6`,
          [namespace, slot(key), slot(journal), key, journal, maxBytes])
        const byKey = new Map<string,string>(result.rows.map(row => [row.key, row.payload]))
        return [byKey.get(key), byKey.get(journal)] as const
      },
      async set(key, value, ttl) { await replace(key, await this.get(key, bytes), value, ttl) },
      replace,
      async close() { clearInterval(timer); if (!shared) await pool.end() },
    }
  }
  bindings.set(provider, { url, open })
  const { timeout, bytes: logical } = cacheSettings(provider)
  const bytes = encodedLimit(logical, false)
  return provider
}
