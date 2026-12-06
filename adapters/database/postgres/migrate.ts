import { resolve } from 'node:path'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import config from '../../../apps/playground/drizzle.config.js'

const migrationLock = 94071331
const pool = postgres(config.dbCredentials.url, { max: 1, connect_timeout: 10 })
let reserved: Awaited<ReturnType<typeof pool.reserve>> | undefined
let locked = false
let failed = false
let failure: unknown

try {
  reserved = await pool.reserve()
  const database = drizzle(reserved)
  // Pin the session lock and Drizzle migrator to the same PostgreSQL connection.
  await database.execute(sql`SELECT pg_advisory_lock(${migrationLock})`)
  locked = true
  await migrate(database, { migrationsFolder: resolve(import.meta.dir, '../../../apps/playground/migrations') })
} catch (error) {
  failed = true
  failure = error
} finally {
  try {
    if (locked && reserved) await drizzle(reserved).execute(sql`SELECT pg_advisory_unlock(${migrationLock})`)
  } catch (error) {
    if (!failed) { failed = true; failure = error }
  } finally {
    reserved?.release()
    try { await pool.end({ timeout: 5 }) }
    catch (error) { if (!failed) { failed = true; failure = error } }
  }
}

if (failed) throw failure
