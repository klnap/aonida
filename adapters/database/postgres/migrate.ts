import { resolve } from 'node:path'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import config from '../../../apps/playground/drizzle.config.js'

const migrationLock = 94071331
const pool = postgres(config.dbCredentials.url, { max: 1, connect_timeout: 10 })
let locked = false
let failed = false
let failure: unknown

try {
  // max: 1 pins the session lock and the Drizzle migrator to the same PostgreSQL connection.
  const database = drizzle(pool)
  await database.execute(sql`SELECT pg_advisory_lock(${migrationLock})`)
  locked = true
  await migrate(database, { migrationsFolder: resolve(import.meta.dir, '../../../apps/playground/migrations') })
} catch (error) {
  failed = true
  failure = error
} finally {
  try {
    if (locked) await drizzle(pool).execute(sql`SELECT pg_advisory_unlock(${migrationLock})`)
  } catch (error) {
    if (!failed) { failed = true; failure = error }
  } finally {
    try { await pool.end({ timeout: 5 }) }
    catch (error) { if (!failed) { failed = true; failure = error } }
  }
}

if (failed) throw failure
