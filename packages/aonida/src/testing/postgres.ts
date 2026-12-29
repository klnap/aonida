import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { migrate, type MigrateResult } from '../database/postgres/migrations.js'

export interface CreateTestDatabaseOptions {
  /** PostgreSQL connection URL with permission to create and drop databases. */
  readonly adminUrl: string
  /** Application-owned migration directory. Migrations are applied before this helper resolves. */
  readonly migrations: string
}

export interface TestDatabase {
  /** Unique database URL suitable for `createTestApp({ database: { url } })`. */
  readonly url: string
  readonly name: string
  readonly migrations: MigrateResult
  /** Drops only the uniquely named database created by this helper; safe to call more than once. */
  dispose(): Promise<void>
}

const active = new WeakSet<TestDatabase>()

export function assertFixtureTarget(database: TestDatabase | undefined, url: string): asserts database is TestDatabase {
  if (process.env.NODE_ENV === 'production' || !database || !active.has(database) || database.url !== url)
    throw new Error('Fixture writes require a live matching disposable test database outside production.')
}

/**
 * Creates a real, uniquely named PostgreSQL database and applies the supplied application migrations.
 * The helper never accepts an existing database name for deletion and cleans up if migration fails.
 */
export async function createTestDatabase(options: CreateTestDatabaseOptions): Promise<TestDatabase> {
  let adminUrl: URL
  try { adminUrl = new URL(options.adminUrl) }
  catch { throw new TypeError('adminUrl must be a PostgreSQL connection URL.') }
  if (!['postgres:', 'postgresql:'].includes(adminUrl.protocol)) throw new TypeError('adminUrl must use postgres:// or postgresql://.')
  if (!['localhost', '127.0.0.1', '[::1]'].includes(adminUrl.hostname) ||
      !['/postgres', '/template1'].includes(adminUrl.pathname) || adminUrl.search || adminUrl.hash) {
    throw new TypeError('adminUrl must target the local postgres or template1 database without query options.')
  }
  if (!options.migrations.trim()) throw new TypeError('An application migrations directory is required.')

  const name = `aonida_test_${randomUUID().replaceAll('-', '')}`
  const identifier = `"${name}"`
  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  const admin = new Client({ connectionString: adminUrl.href, connectionTimeoutMillis: 10_000 })
  await admin.connect()
  let created = false
  let disposed = false
  try {
    await admin.query(`CREATE DATABASE ${identifier}`)
    created = true
    const migrations = await migrate({ url: url.href, folder: options.migrations })
    const database = Object.freeze({
      name,
      url: url.href,
      migrations,
      async dispose() {
        if (disposed) return
        active.delete(database)
        // Mark only after a successful drop so callers can retry transient cleanup failures.
        await admin.query(`DROP DATABASE IF EXISTS ${identifier} WITH (FORCE)`)
        await admin.end()
        disposed = true
      },
    })
    active.add(database)
    return database
  } catch (error) {
    let cleanupError: unknown
    if (created) {
      try { await admin.query(`DROP DATABASE IF EXISTS ${identifier} WITH (FORCE)`) }
      catch (failure) { cleanupError = failure }
    }
    try { await admin.end() } catch (failure) { cleanupError ??= failure }
    if (cleanupError) {
      throw new AggregateError([error, cleanupError], `Test database setup failed and cleanup of generated database "${name}" also failed.`)
    }
    throw error
  }
}
