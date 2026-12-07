import { IsolationLevel, MikroORM } from '@mikro-orm/postgresql'
import type { EntityManager } from '@mikro-orm/postgresql'
import type { SQL } from './sql.js'

export { sql } from './sql.js'
export type { SQL } from './sql.js'

/** Rows are shaped by the SQL that produced them; callers narrow them at the point of use. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = any

/** Runs SQL against whichever connection or transaction it was created for and returns the rows. */
export interface Executor {
  execute(query: SQL): PromiseLike<Row[]>
}

export interface TransactionOptions {
  readonly isolationLevel?: 'read committed' | 'repeatable read' | 'serializable'
  readonly readOnly?: boolean
}

/** An executor that can open a transaction (or, inside one, a savepoint). */
export interface Database extends Executor {
  transaction<T>(callback: (transaction: Database) => Promise<T>, options?: TransactionOptions): Promise<T>
}

const isolation = { 'read committed': IsolationLevel.READ_COMMITTED, 'repeatable read': IsolationLevel.REPEATABLE_READ, serializable: IsolationLevel.SERIALIZABLE } as const

/**
 * Wraps an EntityManager. Outside a transaction queries use the pool. `transaction` runs on `em.transactional`, and the
 * callback receives a Database bound to that transaction, so every query it issues, and every nested savepoint, shares
 * the one connection. Kysely is always taken from the active EntityManager and never from a separate pool.
 */
export function databaseOf(em: EntityManager): Database {
  return {
    async execute(query) { return (await query.execute(em.getKysely())).rows },
    transaction: (callback, options) => em.transactional(transaction => callback(databaseOf(transaction)), {
      ...(options?.isolationLevel ? { isolationLevel: isolation[options.isolationLevel] } : {}),
      ...(options?.readOnly ? { readOnly: true } : {}),
    }),
  }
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
    clientUrl: options.url,
    entities: [],
    discovery: { warnWhenNoEntities: false },
    pool: { min: 0, max: options.maxConnections ?? 5 },
    driverOptions: { connectionTimeoutMillis: (options.connectTimeoutSeconds ?? 10) * 1000 },
    allowGlobalContext: false,
    ensureDatabase: false,
    debug: false,
  })
}
export type { MikroORM } from '@mikro-orm/postgresql'
