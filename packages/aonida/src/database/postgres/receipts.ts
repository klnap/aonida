import { sql } from './orm/sql.js'
import type { Executor } from './types.js'
import { OperationError } from '../../errors.js'

export const receiptSchema = [
  'CREATE TABLE operation_receipts (id text PRIMARY KEY, payload bytea NOT NULL, expires_at timestamptz NOT NULL)',
  'CREATE INDEX operation_receipts_expiry ON operation_receipts(expires_at)',
]

export function postgresReceipts(db: Executor) {
  const pending = new Set<string>()
  return {
    async acquire(id: string) {
      // PostgreSQL advisory locks are reentrant within one transaction.
      if (pending.has(id)) throw new OperationError('OPERATION_IN_PROGRESS', 'This intent is already running.')
      pending.add(id)
      // Separate statements give the reader a fresh READ COMMITTED snapshot after lock admission.
      const [lock] = await db.execute(sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${id}, 1569)) AS acquired,
        current_setting('transaction_isolation') AS isolation`)
      if (lock?.isolation !== 'read committed') throw new OperationError('INVALID_OPERATION', 'Receipts require READ COMMITTED.')
      if (!lock.acquired) throw new OperationError('OPERATION_IN_PROGRESS', 'Retry this intent with the same key.')
      const [row] = await db.execute(sql`SELECT payload FROM public.operation_receipts WHERE id = ${id} AND expires_at > clock_timestamp()`)
      if (row) pending.delete(id)
      return row && Buffer.from(row.payload)
    },
    async complete(id: string, payload: Buffer) {
      await db.execute(sql`WITH retired AS (
        DELETE FROM public.operation_receipts WHERE id IN (SELECT id FROM public.operation_receipts
          WHERE expires_at <= now() AND id <> ${id} ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED)
        ) INSERT INTO public.operation_receipts(id,payload,expires_at) VALUES (${id},${payload},clock_timestamp() + interval '24 hours')
        ON CONFLICT (id) DO UPDATE SET payload=excluded.payload,expires_at=excluded.expires_at`)
      pending.delete(id)
    },
  }
}
