import type { Run } from '../journal.js'
import { encode, Blocked } from '../journal.js'
import { sql, type SQL } from 'aonida/database/postgres/orm/sql'

type Execute = (query: SQL) => PromiseLike<Record<string,unknown>[]>
export type WorkflowStore = ReturnType<typeof postgresWorkflows>

// Each mutation holds the run lock until commit. A unique request binds retries to the first admission.
export function postgresWorkflows(execute: Execute, terminal: (id: SQL) => SQL) {
  return {
    async insert(run: Run, key: string | null, fingerprint: string) {
      const [row] = await execute(sql`INSERT INTO public.workflow_run
        (id,name,principal,request_key,fingerprint,status,delivery,body)
        VALUES (${run.id},${run.name},${run.grant.principal},${key},${fingerprint},${run.status},${run.job},${encode(run,2097152)}::jsonb)
        ON CONFLICT (name,principal,request_key) DO UPDATE SET fingerprint=excluded.fingerprint
        WHERE workflow_run.fingerprint=excluded.fingerprint RETURNING id`)
      return row?.id as string | undefined
    },
    async read(id: string, lock = false) {
      const [row] = await execute(sql`SELECT body FROM public.workflow_run WHERE id=${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`)
      return row?.body as Run | undefined
    },
    async save(run: Run) {
      await execute(sql`UPDATE public.workflow_run SET body=${encode(run,2097152)}::jsonb,
        status=${run.status}, delivery=${run.job}, updated_at=clock_timestamp() WHERE id=${run.id}`)
    },
    async arm(token: string, id: string, occurrence: string, due: number) {
      const [row] = await execute(sql`INSERT INTO public.workflow_signal AS s(token,run_id,occurrence)
        VALUES (${token},${id},${occurrence})
        ON CONFLICT (token) DO UPDATE SET run_id=excluded.run_id, occurrence=excluded.occurrence
        WHERE NOT s.closed AND (s.run_id IS NULL OR (s.run_id=excluded.run_id AND s.occurrence=excluded.occurrence))
        RETURNING payload,event_id,clock_timestamp() >= to_timestamp(${due}::double precision / 1000) AS expired`)
      if (!row) throw new Blocked('Correlation token already consumed.')
      if (!row.event_id && !row.expired) return
      await execute(sql`UPDATE public.workflow_signal SET closed=true,payload=NULL,updated_at=clock_timestamp() WHERE token=${token}`)
      return row.event_id ? { kind: 'event', payload: row.payload } : { kind: 'timeout' }
    },
    async deliver(token: string, eventId: string, payload: unknown) {
      // Preserve early delivery without locking an existing signal before its run.
      // A concurrent arm can win the insert, so look up its owner in a fresh statement.
      const body = encode(payload)
      const [early] = await execute(sql`INSERT INTO public.workflow_signal(token,event_id,payload)
        VALUES (${token},${eventId},${body}::jsonb) ON CONFLICT (token) DO NOTHING RETURNING token`)
      if (early) return
      // Cancellation and timeout also take the run lock before changing the signal.
      const [row] = await execute(sql`WITH owner AS MATERIALIZED (
          SELECT r.id FROM public.workflow_run r JOIN public.workflow_signal s ON s.run_id=r.id
          WHERE s.token=${token} AND NOT s.closed AND s.event_id IS NULL FOR UPDATE OF r
        )
        UPDATE public.workflow_signal s SET event_id=${eventId},payload=${body}::jsonb,updated_at=clock_timestamp()
        FROM owner WHERE s.token=${token} AND s.run_id=owner.id AND NOT s.closed AND s.event_id IS NULL
        RETURNING s.run_id`)
      return row?.run_id as string | undefined
    },
    async closeSignals(id: string) {
      await execute(sql`UPDATE public.workflow_signal SET closed=true,payload=NULL,updated_at=clock_timestamp()
        WHERE run_id=${id} AND NOT closed`)
    },
    async unavailablePendingDefinition(names: readonly string[]) {
      const [row] = await execute(sql`SELECT name FROM public.workflow_run
        WHERE status IN ('queued','running','waiting','compensating')
          AND name NOT IN (SELECT jsonb_array_elements_text(${JSON.stringify(names)}::jsonb)) LIMIT 1`)
      return row?.name as string | undefined
    },
    async needsAttention() {
      const rows = await execute(sql`SELECT 1 FROM public.workflow_run WHERE delivery IS NULL AND
        status IN ('failed','compensationFailed','reconcile') LIMIT 1`)
      return rows.length > 0
    },
    async stranded() {
      const rows = await execute(sql`SELECT body FROM public.workflow_run r
        WHERE delivery IS NOT NULL AND ${terminal(sql`r.delivery`)}
        ORDER BY updated_at LIMIT 10 FOR UPDATE SKIP LOCKED`)
      return rows.map(row => row.body as Run)
    },
    async prune() {
      await execute(sql`DELETE FROM public.workflow_signal WHERE token IN
        (SELECT token FROM public.workflow_signal WHERE (closed OR run_id IS NULL)
        AND updated_at < now() - interval '90 days' ORDER BY updated_at LIMIT 100 FOR UPDATE SKIP LOCKED)`)
      await execute(sql`DELETE FROM public.workflow_run WHERE id IN
        (SELECT id FROM public.workflow_run WHERE delivery IS NULL AND status IN ('succeeded','cancelled','compensated')
         AND updated_at < now() - interval '90 days' ORDER BY updated_at LIMIT 100 FOR UPDATE SKIP LOCKED)`)
    },
  }
}
