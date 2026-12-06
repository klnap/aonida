import { resolve } from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import config from '../../../apps/playground/drizzle.config.js'

/**
 * Explicit, application-run migration. Nothing in the CMS runtime calls this.
 *
 * Connection ownership: this script owns one single-connection pool (`max: 1`, no idle or lifetime recycling)
 * and nothing else uses it. The advisory lock is session-level, so it must live on that one connection: the
 * Drizzle migrator opens its transaction on the same connection, and no second query can wait for a free
 * connection because none is ever checked out outside the migrator. If the connection were lost and replaced,
 * the backend PID would change; that is detected and reported instead of claiming the lock was held.
 *
 * Drizzle applies every pending migration in one transaction, so a failing migration leaves the schema and the
 * migration history unchanged.
 */
const migrationLock = 94071331
const lockWaitMs = 60_000
const pool = postgres(config.dbCredentials.url, { max: 1, idle_timeout: 0, max_lifetime: null, connect_timeout: 10, onnotice: () => undefined })
let owner: number | undefined
let failure: unknown

try {
  const deadline = Date.now() + lockWaitMs
  for (;;) {
    const [row] = await pool`SELECT pg_try_advisory_lock(${migrationLock}) AS locked, pg_backend_pid() AS pid`
    if (row?.locked === true) { owner = Number(row.pid); break }
    if (Date.now() >= deadline) throw new Error(`Another migration holds the lock. Waited ${lockWaitMs / 1000} s; nothing was changed.`)
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  await migrate(drizzle(pool), { migrationsFolder: resolve(import.meta.dir, '../../../apps/playground/migrations') })
  const [current] = await pool`SELECT pg_backend_pid() AS pid`
  if (Number(current?.pid) !== owner) throw new Error('The migration connection was replaced while migrating, so the lock was not held throughout. Verify the schema and migration history before running again.')
} catch (error) {
  failure = error
} finally {
  try { if (owner !== undefined) await pool`SELECT pg_advisory_unlock(${migrationLock})` }
  catch (error) { failure ??= error }
  try { await pool.end({ timeout: 5 }) }
  catch (error) { failure ??= error }
}

if (failure) {
  console.error(`Migration failed: ${failure instanceof Error ? failure.message.split('\n')[0] : 'unknown error'}`)
  console.error('No migration was recorded as applied unless the migrator reported success. Fix the cause and run it again.')
  process.exitCode = 1
}
