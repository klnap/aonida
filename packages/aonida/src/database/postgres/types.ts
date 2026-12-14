import type { SQL } from './orm/sql.js'

/** Rows are shaped by the SQL that produced them; callers narrow them at the point of use. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = any

/** Executes a parameterized statement on the connection or transaction that owns it. */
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
