import { inDatabaseTransaction } from '../../../execution/scope.js'
import { IsolationLevel, MikroORM } from '@mikro-orm/postgresql'
import type { EntityManager } from '@mikro-orm/postgresql'
import type { Database } from '../types.js'

export type { Database, Executor, Row, TransactionOptions } from '../types.js'
export { sql } from './sql.js'
export type { SQL } from './sql.js'

const isolation = { 'read committed': IsolationLevel.READ_COMMITTED, 'repeatable read': IsolationLevel.REPEATABLE_READ, serializable: IsolationLevel.SERIALIZABLE } as const

/**
 * Wraps an EntityManager. Outside a transaction queries use the pool. `transaction` runs on `em.transactional`, and the
 * callback receives a Database bound to that transaction, so every query it issues, and every nested savepoint, shares
 * the one connection. Kysely is always taken from the active EntityManager and never from a separate pool.
 */
export function databaseOf(em: EntityManager): Database {
  return {
    async execute(query) { return (await query.execute(em.getKysely())).rows },
    transaction: (callback, options) => em.transactional(transaction => inDatabaseTransaction(() => callback(databaseOf(transaction))), {
      ...(options?.isolationLevel ? { isolationLevel: isolation[options.isolationLevel] } : {}),
      ...(options?.readOnly ? { readOnly: true } : {}),
    }),
  }
}

// MikroORM resolves ambient transactions by name. Even two pools on the
// same URL must never inherit one another's transaction or savepoints.
export function ormContextName(): string {
  return `aonida-${crypto.randomUUID()}`
}

export interface OrmOptions {
  readonly url: string
  readonly maxConnections?: number
  readonly connectTimeoutSeconds?: number
}

/**
 * One MikroORM instance owns the PostgreSQL pool. The adapter issues explicit SQL through Kysely and never persists managed
 * entities at runtime, so the Identity Map stays empty and global context stays disallowed.
 */
export function createOrm(options: OrmOptions): Promise<MikroORM> {
  return MikroORM.init({
    contextName: ormContextName(),
    clientUrl: options.url,
    entities: [],
    discovery: { warnWhenNoEntities: false },
    pool: { min: 0, max: options.maxConnections ?? 5 },
    driverOptions: { options: '-c search_path=public,pg_temp', connectionTimeoutMillis: (options.connectTimeoutSeconds ?? 10) * 1000 },
    allowGlobalContext: false,
    ensureDatabase: false,
    debug: false,
  })
}
export type { MikroORM } from '@mikro-orm/postgresql'
