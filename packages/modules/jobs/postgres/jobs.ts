import { randomUUID } from 'node:crypto'
import type { JsonValue, JobsDatabaseOperations, StoredJobExecution } from 'aonida/database'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import { databaseWindow } from 'aonida/database/postgres/pagination'
import type { KeyColumn } from 'aonida/database/postgres/pagination'
import type { Executor } from 'aonida/database/postgres/types'

type Execute = (query: SQL) => PromiseLike<Record<string, unknown>[]>

const boundedMessage = (value: string) => value.slice(0, 1000)
const boundedCode = (value: string) => value.slice(0, 64) || 'JOB_FAILED'

// Take group locks in a stable order, then read members in a fresh READ COMMITTED
// statement so a concurrent settlement that just released its lock is visible.
async function refreshGroups(tx: Execute, members: readonly Record<string, unknown>[], advance = false) {
  const ids = [...new Set(members.flatMap(row => typeof row.group_id === 'string' ? [row.group_id] : []))]
  if (!ids.length) return
  await tx(sql`SELECT id FROM public.cms_job_group WHERE id IN (${sql.join(ids)}) ORDER BY id FOR UPDATE`)
  await tx(sql`WITH totals AS (
      SELECT group_id, count(*) FILTER (WHERE status='queued')::integer AS queued,
        count(*) FILTER (WHERE status='running')::integer AS running,
        count(*) FILTER (WHERE status='succeeded')::integer AS succeeded,
        count(*) FILTER (WHERE status='failed')::integer AS failed,
        count(*) FILTER (WHERE status='cancelled')::integer AS cancelled
      FROM public.cms_job_execution WHERE group_id IN (${sql.join(ids)}) GROUP BY group_id
    ) UPDATE public.cms_job_group g SET
      queued = t.queued, running = t.running, succeeded = t.succeeded, failed = t.failed, cancelled = t.cancelled,
      completed_steps = CASE WHEN g.kind = 'chain' THEN t.succeeded ELSE 0 END,
      current_step = g.current_step + CASE WHEN g.kind = 'chain' AND ${advance} THEN 1 ELSE 0 END,
      status = CASE WHEN t.failed > 0 THEN 'failed' WHEN t.cancelled > 0 THEN 'cancelled'
        WHEN t.queued + t.running = 0 THEN 'succeeded'
        WHEN t.running > 0 OR g.current_step > 0 OR (g.kind = 'chain' AND ${advance}) THEN 'running' ELSE 'queued' END,
      completed_at = CASE WHEN t.queued + t.running = 0 THEN clock_timestamp() ELSE NULL END
    FROM totals t WHERE g.id = t.group_id`)
}

export function postgresJobs(execute: Execute, transaction: <T>(run: (execute: Execute) => Promise<T>) => Promise<T>): JobsDatabaseOperations {
  const operational = <T>(run: (tx: Execute) => Promise<T>): Promise<T> => transaction(async tx => {
    await tx(sql`SET LOCAL statement_timeout = '2s'`)
    return run(tx)
  })
  return {
    async registerWorker({ id, leaseMs }) {
      if (!Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 300_000) throw new RangeError('Worker heartbeat lease must be between 5000 and 300000 milliseconds.')
      await operational(async tx => { await tx(sql`WITH renewed AS (
          INSERT INTO public.cms_job_worker (id, expires_at)
            VALUES (${id}::uuid, clock_timestamp() + (${leaseMs}::double precision * interval '1 millisecond'))
            ON CONFLICT (id) DO UPDATE SET heartbeat_at = clock_timestamp(), expires_at = EXCLUDED.expires_at
            RETURNING id
        ) DELETE FROM public.cms_job_worker WHERE id <> ${id}::uuid AND expires_at < clock_timestamp() - interval '1 day'`) })
    },
    async unregisterWorker(id) {
      await operational(async tx => { await tx(sql`DELETE FROM public.cms_job_worker WHERE id = ${id}::uuid`) })
    },
    async probeQueue() {
      await operational(async tx => { await tx(sql`SELECT 1 FROM public.cms_job_execution LIMIT 1`) })
    },
    async queueProgress(activeNames, thresholdSeconds) {
      if (!Number.isSafeInteger(thresholdSeconds) || thresholdSeconds < 0 || thresholdSeconds > 86_400) throw new RangeError('Invalid delay threshold.')
      return operational(async tx => {
        // Read a bounded prefix of each runnable queue without taking a claim.
        // An expired lease cannot have been waiting before its expiry.
        const [row] = await tx(sql`WITH registered AS (
          SELECT jsonb_array_elements_text(${JSON.stringify(activeNames)}::jsonb) AS name
        ), eligible AS NOT MATERIALIZED (
          SELECT scheduled_at, lease_until, status FROM public.cms_job_execution j
          WHERE NOT cancel_requested AND job_name IN (SELECT name FROM registered)
            AND scheduled_at <= statement_timestamp() AND attempts_in_budget < max_attempts AND attempts < 100
            AND (COALESCE(group_kind, '') <> 'chain' OR group_step =
              (SELECT current_step FROM public.cms_job_group WHERE id = j.group_id))
        ), due AS (
          (SELECT scheduled_at AS due_at FROM eligible WHERE status = 'queued' ORDER BY scheduled_at LIMIT 1001)
          UNION ALL
          (SELECT greatest(scheduled_at, lease_until) FROM eligible
            WHERE status = 'running' AND lease_until < statement_timestamp() ORDER BY 1 LIMIT 1001)
        )
        SELECT floor(extract(epoch FROM statement_timestamp() - min(due_at))) AS oldest,
          count(*) FILTER (WHERE due_at < statement_timestamp() - ${thresholdSeconds}::integer * interval '1 second') AS overdue,
          (SELECT max(completed_at) FROM public.cms_job_execution
            WHERE status = 'succeeded' AND job_name IN (SELECT name FROM registered)) AS success
        FROM due`)
        if (!row) throw new Error('Missing Jobs progress evidence.')
        return {
          oldestDueSeconds: row.oldest === null ? null : Number(row.oldest),
          overdueCount: Math.min(Number(row.overdue), 1000),
          capped: Number(row.overdue) > 1000,
          lastSuccess: row.success === null ? null : new Date(String(row.success)).toISOString(),
        }
      })
    },
    async workerStatus() {
      return operational(async tx => {
        const [row] = await tx(sql`WITH observed AS (SELECT clock_timestamp() AS now)
          SELECT count(*) FILTER (WHERE expires_at > observed.now)::integer AS active,
            count(*) FILTER (WHERE expires_at <= observed.now AND expires_at > observed.now - interval '1 day')::integer AS stale
          FROM public.cms_job_worker CROSS JOIN observed`)
        return { active: Number(row?.active ?? 0), stale: Number(row?.stale ?? 0) }
      })
    },
    async createGroup(input) {
      await transaction(async tx => {
        await tx(sql`INSERT INTO public.cms_job_group (id, kind, total, queued) VALUES (${input.id}::uuid, ${input.kind}, ${input.jobs.length}, ${input.jobs.length})`)
        for (let index = 0; index < input.jobs.length; index++) {
          const job = input.jobs[index]!
          await tx(sql`INSERT INTO public.cms_job_execution (id, job_name, input, status, scheduled_at, max_attempts, group_id, group_kind, group_step)
            VALUES (${job.id}::uuid, ${job.name}, ${JSON.stringify(job.input)}::jsonb, 'queued', ${job.scheduledAt}::timestamptz, ${job.maxAttempts}, ${input.id}::uuid, ${input.kind}, ${index})`)
        }
      })
    },
    async getGroup(id) {
      const rows = await execute(sql`SELECT g.*, CASE WHEN EXISTS (SELECT 1 FROM public.cms_job_execution j WHERE j.group_id = g.id AND j.status = 'failed') THEN 'failed'
        WHEN EXISTS (SELECT 1 FROM public.cms_job_execution j WHERE j.group_id = g.id AND j.status = 'cancelled') THEN 'cancelled'
        WHEN NOT EXISTS (SELECT 1 FROM public.cms_job_execution j WHERE j.group_id = g.id AND j.status IN ('queued','running')) THEN 'succeeded'
        WHEN EXISTS (SELECT 1 FROM public.cms_job_execution j WHERE j.group_id = g.id AND j.status = 'running') OR g.current_step > 0 THEN 'running' ELSE 'queued' END AS status_now,
        (SELECT count(*)::integer FROM public.cms_job_execution j WHERE j.group_id = g.id AND j.status = 'queued') AS queued_now,
        (SELECT count(*)::integer FROM public.cms_job_execution j WHERE j.group_id = g.id AND j.status = 'running') AS running_now,
        (SELECT count(*)::integer FROM public.cms_job_execution j WHERE j.group_id = g.id AND j.status = 'succeeded') AS succeeded_now,
        (SELECT count(*)::integer FROM public.cms_job_execution j WHERE j.group_id = g.id AND j.status = 'failed') AS failed_now,
        (SELECT count(*)::integer FROM public.cms_job_execution j WHERE j.group_id = g.id AND j.status = 'cancelled') AS cancelled_now
        FROM public.cms_job_group g WHERE g.id = ${id}::uuid`)
      const row = rows[0]
      return row ? { id: String(row.id), kind: row.kind as 'batch' | 'chain', status: row.status_now as 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled', total: Number(row.total), queued: Number(row.queued_now), running: Number(row.running_now), succeeded: Number(row.succeeded_now), failed: Number(row.failed_now), cancelled: Number(row.cancelled_now), completedSteps: Number(row.succeeded_now), currentStep: Number(row.current_step) } : null
    },
    async enqueue(input) {
      const rows = await execute(sql`INSERT INTO public.cms_job_execution
        (id, job_name, input, status, scheduled_at, priority, max_attempts, idempotency_key, actor_type, actor_id)
        VALUES (${input.id}::uuid, ${input.name}, ${JSON.stringify(input.input)}::jsonb, 'queued', ${input.scheduledAt}::timestamptz,
          ${input.priority ?? 0}, ${input.maxAttempts}, ${input.idempotencyKey ?? null}, ${input.actorType ?? null}, ${input.actorId ?? null})
        ON CONFLICT (job_name, idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
        RETURNING *, (xmax = 0) AS inserted`)
      if (!rows[0]) throw new Error('Job enqueue did not return its persisted execution.')
      return mapExecution(rows[0])
    },
    async getByIdempotencyKey(name, key) {
      const rows = await execute(sql`SELECT * FROM public.cms_job_execution WHERE job_name = ${name} AND idempotency_key = ${key}`)
      return rows[0] ? mapExecution(rows[0]) : null
    },
    async get(id) {
      const rows = await execute(sql`SELECT * FROM public.cms_job_execution WHERE id = ${id}::uuid`)
      return rows[0] ? mapExecution(rows[0]) : null
    },
    async attempts(id) {
      const rows = await execute(sql`SELECT attempt, started_at, finished_at, status, error_code, error_message
        FROM public.cms_job_attempt WHERE execution_id = ${id}::uuid ORDER BY attempt`)
      return rows.map(row => ({ attempt: Number(row.attempt), startedAt: new Date(String(row.started_at)).toISOString(),
        ...(row.finished_at ? { finishedAt: new Date(String(row.finished_at)).toISOString() } : {}),
        status: row.status as import('aonida/database').StoredJobAttempt['status'],
        ...(row.error_code ? { error: { code: String(row.error_code), message: String(row.error_message ?? '') } } : {}) }))
    },
    async list({ pagination, cursorSecret, status }) {
      const from = sql`FROM public.cms_job_execution WHERE (${status ?? null}::text IS NULL OR status = ${status ?? null})`
      const order: readonly KeyColumn[] = [
        { expression: sql`created_at`, direction: 'desc' },
        { expression: sql`id`, direction: 'desc' },
      ]
      const window = await operational(tx => databaseWindow({ execute: tx } satisfies Executor, {
        plan: pagination, secret: cursorSecret, binding: { operation: 'jobs.list', status: status ?? null },
        select: sql`*`, from, order, count: sql`SELECT count(*) AS total_docs ${from}`,
      }))
      return { rows: window.rows.map(mapExecution), pagination: window.pagination }
    },
    async requestCancel(id) {
      return transaction(async tx => {
      const rows = await tx(sql`UPDATE public.cms_job_execution SET
        status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END, blocked_by_failure = NULL,
        cancel_requested = CASE WHEN status = 'running' THEN true ELSE cancel_requested END,
        completed_at = CASE WHEN status = 'queued' THEN clock_timestamp() ELSE completed_at END,
        updated_at = clock_timestamp()
        WHERE id = ${id}::uuid AND (status IN ('queued','running') OR blocked_by_failure IS NOT NULL) AND NOT cancel_requested RETURNING id, group_id`)
      if (!rows.length) return false
      await tx(sql`UPDATE public.cms_job_execution SET status = 'cancelled', blocked_by_failure = NULL, completed_at = COALESCE(completed_at, clock_timestamp()), updated_at = clock_timestamp()
        WHERE group_id = (SELECT group_id FROM public.cms_job_execution WHERE id = ${id}::uuid) AND group_kind = 'chain'
          AND group_step > (SELECT group_step FROM public.cms_job_execution WHERE id = ${id}::uuid) AND (status = 'queued' OR blocked_by_failure IS NOT NULL)`)
      await refreshGroups(tx, rows)
      return true
      })
    },
    async retry(id, expectedAttempts) {
      return transaction(async tx => {
        const rows = await tx(sql`UPDATE public.cms_job_execution SET status = 'queued', attempts_in_budget = 0, scheduled_at = clock_timestamp(),
          started_at = NULL, completed_at = NULL, result = NULL, error_code = NULL, error_message = NULL, cancel_requested = false,
          lease_owner = NULL, lease_until = NULL, progress = NULL, updated_at = clock_timestamp()
          WHERE id = ${id}::uuid AND status = 'failed' AND error_code IS DISTINCT FROM 'JOB_RESULT_VALIDATION_ERROR' AND attempts < 100
            AND attempts = COALESCE(${expectedAttempts ?? null}::integer, attempts) RETURNING *`)
        if (!rows[0]) return null
        await tx(sql`UPDATE public.cms_job_execution SET status = 'queued', completed_at = NULL, blocked_by_failure = NULL WHERE blocked_by_failure = ${id}::uuid AND group_id = (SELECT group_id FROM public.cms_job_execution WHERE id = ${id}::uuid)
          AND group_kind = 'chain' AND group_step > (SELECT group_step FROM public.cms_job_execution WHERE id = ${id}::uuid) AND status = 'cancelled'`)
        await refreshGroups(tx, rows)
        return mapExecution(rows[0])
      })
    },
    async claim({ owner, limit, leaseMs, activeNames }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 300_000) throw new RangeError('Job claim bounds are invalid.')
      return transaction(async tx => {
        // Reap at most one batch of terminal leases. Lock executions before their attempts,
        // in the same order as completion. Interrupted cancellations must never restart work.
        // A statement-wide eligibility cutoff lets the due and expired-lease indexes bound each scan.
        const terminal = await tx(sql`WITH expired AS (
            SELECT id FROM public.cms_job_execution WHERE status = 'running' AND lease_until < statement_timestamp()
              AND (${activeNames === undefined} OR job_name IN (SELECT jsonb_array_elements_text(${JSON.stringify(activeNames ?? [])}::jsonb)))
              AND (cancel_requested OR attempts_in_budget >= max_attempts OR attempts >= 100)
            ORDER BY lease_until, id FOR UPDATE SKIP LOCKED LIMIT ${limit}
          ), finished AS (
            UPDATE public.cms_job_execution j SET status = CASE WHEN cancel_requested THEN 'cancelled' ELSE 'failed' END,
              completed_at = clock_timestamp(), lease_owner = NULL, lease_until = NULL,
              error_code = CASE WHEN cancel_requested THEN 'CANCELLED' ELSE 'LEASE_EXHAUSTED' END,
              error_message = CASE WHEN cancel_requested THEN 'Job cancellation requested.' ELSE 'Worker ownership expired after the maximum attempts.' END,
              updated_at = clock_timestamp()
            FROM expired WHERE j.id = expired.id RETURNING j.id, j.attempts, j.group_id, j.group_kind, j.group_step, j.status
          ), lost AS (
            UPDATE public.cms_job_attempt a SET status = 'lease_lost', finished_at = clock_timestamp(),
              error_code = 'LEASE_EXPIRED', error_message = 'Worker lease expired before the attempt completed.'
            FROM finished f WHERE a.execution_id = f.id AND a.attempt = f.attempts AND a.status = 'running'
          ), cancelled AS (
            UPDATE public.cms_job_execution j SET status = 'cancelled', blocked_by_failure = CASE WHEN f.status = 'failed' THEN f.id END, completed_at = clock_timestamp(), updated_at = clock_timestamp()
            FROM finished f WHERE f.group_kind = 'chain' AND j.group_id = f.group_id
              AND j.group_step > f.group_step AND j.status = 'queued'
          ) SELECT DISTINCT group_id FROM finished WHERE group_id IS NOT NULL`)
        const rows = await tx(sql`WITH picked AS (
          SELECT id FROM public.cms_job_execution WHERE NOT cancel_requested AND (${activeNames === undefined} OR job_name IN (SELECT jsonb_array_elements_text(${JSON.stringify(activeNames ?? [])}::jsonb))) AND scheduled_at <= statement_timestamp() AND attempts_in_budget < max_attempts AND attempts < 100 AND
              (COALESCE(group_kind, '') <> 'chain' OR group_step = (SELECT current_step FROM public.cms_job_group g WHERE g.id = cms_job_execution.group_id)) AND
              (status = 'queued' OR (status = 'running' AND lease_until < statement_timestamp()))
            ORDER BY scheduled_at - priority * interval '1 minute', scheduled_at, id FOR UPDATE SKIP LOCKED LIMIT ${limit}
          ), claimed AS (
            UPDATE public.cms_job_execution j SET status = 'running', attempts = j.attempts + 1, attempts_in_budget = j.attempts_in_budget + 1,
              started_at = COALESCE(j.started_at, clock_timestamp()), lease_owner = ${owner},
              lease_until = clock_timestamp() + (${leaseMs} * interval '1 millisecond'), updated_at = clock_timestamp()
            FROM picked WHERE j.id = picked.id RETURNING j.*
          ), lost AS (
            UPDATE public.cms_job_attempt a SET status = 'lease_lost', finished_at = clock_timestamp(),
              error_code = 'LEASE_EXPIRED', error_message = 'Worker lease expired before the attempt completed.'
            FROM claimed j WHERE a.execution_id = j.id AND a.attempt = j.attempts - 1 AND a.status = 'running'
          ), attempts AS (
            INSERT INTO public.cms_job_attempt (execution_id, attempt, started_at, status)
            SELECT id, attempts, clock_timestamp(), 'running' FROM claimed
            ON CONFLICT (execution_id, attempt) DO UPDATE SET started_at = EXCLUDED.started_at, finished_at = NULL, status = 'running'
          ) SELECT * FROM claimed ORDER BY scheduled_at - priority * interval '1 minute', scheduled_at, id`)
        await refreshGroups(tx, [...terminal, ...rows])
        return rows.map(row => ({ ...mapExecution(row), leaseOwner: owner }))
      })
    },
    async fence(id, attempt) {
      return (await execute(sql`SELECT id FROM public.cms_job_execution
        WHERE id=${id}::uuid AND attempts=${attempt} AND status='running'
          AND NOT cancel_requested AND lease_until > clock_timestamp() FOR UPDATE`)).length === 1
    },
    async heartbeat({ id, owner, leaseMs }) {
      const rows = await execute(sql`UPDATE public.cms_job_execution SET lease_until = clock_timestamp() + (${leaseMs} * interval '1 millisecond'), updated_at = clock_timestamp()
        WHERE id = ${id}::uuid AND status = 'running' AND lease_owner = ${owner} AND lease_until > clock_timestamp() RETURNING cancel_requested`)
      return rows[0] ? { owned: true, cancelRequested: Boolean(rows[0].cancel_requested) } : { owned: false, cancelRequested: false }
    },
    async progress({ id, owner, progress }) {
      const rows = await execute(sql`UPDATE public.cms_job_execution SET progress = ${JSON.stringify(progress)}::jsonb, updated_at = clock_timestamp()
        WHERE id = ${id}::uuid AND status = 'running' AND lease_owner = ${owner} AND lease_until > clock_timestamp() RETURNING id`)
      return rows.length > 0
    },
    async complete({ id, owner, result }) {
      return transaction(async tx => {
        const rows = await tx(sql`UPDATE public.cms_job_execution SET status = 'succeeded', result = ${result === null ? null : JSON.stringify(result)}::jsonb,
          error_code = NULL, error_message = NULL,
          completed_at = clock_timestamp(), lease_owner = NULL, lease_until = NULL, updated_at = clock_timestamp()
          WHERE id = ${id}::uuid AND status = 'running' AND lease_owner = ${owner} AND lease_until > clock_timestamp() RETURNING attempts, group_id`)
        if (!rows[0]) return false
        await tx(sql`UPDATE public.cms_job_attempt SET status = 'succeeded', finished_at = clock_timestamp()
          WHERE execution_id = ${id}::uuid AND attempt = ${Number(rows[0].attempts)}`)
        await refreshGroups(tx, rows, true)
        return true
      })
    },
    async fail({ id, owner, code, message, retryAt, result }) {
      return transaction(async tx => {
        const rows = await tx(sql`UPDATE public.cms_job_execution SET
          status = CASE WHEN attempts_in_budget < max_attempts AND attempts < 100 AND ${retryAt ?? null}::timestamptz IS NOT NULL AND NOT cancel_requested THEN 'queued' ELSE 'failed' END,
          scheduled_at = COALESCE(${retryAt ?? null}::timestamptz, scheduled_at),
          completed_at = CASE WHEN attempts_in_budget < max_attempts AND attempts < 100 AND ${retryAt ?? null}::timestamptz IS NOT NULL AND NOT cancel_requested THEN NULL ELSE clock_timestamp() END,
          error_code = ${boundedCode(code)}, error_message = ${boundedMessage(message)}, lease_owner = NULL, lease_until = NULL,
          result = ${result === undefined ? sql`result` : sql`${JSON.stringify(result)}::jsonb`},
          updated_at = clock_timestamp() WHERE id = ${id}::uuid AND status = 'running' AND lease_owner = ${owner} AND lease_until > clock_timestamp() RETURNING attempts, status, cancel_requested, group_id`)
        if (!rows[0]) return false
        const state = rows[0].cancel_requested ? 'cancelled' : rows[0].status === 'queued' ? 'retrying' : 'failed'
        await tx(sql`UPDATE public.cms_job_attempt SET status = ${state}, error_code = ${boundedCode(code)}, error_message = ${boundedMessage(message)}, finished_at = clock_timestamp()
          WHERE execution_id = ${id}::uuid AND attempt = ${Number(rows[0].attempts)}`)
        if (rows[0].cancel_requested) await tx(sql`UPDATE public.cms_job_execution SET status = 'cancelled', completed_at = clock_timestamp() WHERE id = ${id}::uuid`)
        if (rows[0].status === 'failed' || rows[0].cancel_requested) await tx(sql`UPDATE public.cms_job_execution SET status = 'cancelled', blocked_by_failure = ${rows[0].cancel_requested ? null : id}::uuid, completed_at = clock_timestamp()
          WHERE group_id = (SELECT group_id FROM public.cms_job_execution WHERE id = ${id}::uuid) AND group_kind = 'chain' AND group_step > (SELECT group_step FROM public.cms_job_execution WHERE id = ${id}::uuid) AND status = 'queued'`)
        await refreshGroups(tx, rows)
        return true
      })
    },
    async createSchedule(input) {
      const interval = input.recurrence.kind === 'interval' ? input.recurrence.everyMs : null
      const cron = input.recurrence.kind === 'calendar' ? input.recurrence.cron : null
      const rows = await execute(sql`INSERT INTO public.cms_job_schedule (id, job_name, input, every_ms, cron_expression, time_zone, overlap, max_attempts, next_run_at)
        VALUES (${input.id}::uuid, ${input.name}, ${JSON.stringify(input.input)}::jsonb, ${interval}, ${cron}, ${input.timeZone}, ${input.overlap}, ${input.maxAttempts}, ${input.nextRunAt}::timestamptz)
        RETURNING next_run_at`)
      return { id: input.id, nextRunAt: new Date(String(rows[0]!.next_run_at)).toISOString() }
    },
    async setScheduleActive(id, active) {
      const rows = await execute(sql`UPDATE public.cms_job_schedule SET active = ${active}, updated_at = clock_timestamp() WHERE id = ${id}::uuid RETURNING id`)
      return rows.length > 0
    },
    async updateSchedule(id, input) {
      const interval = input.recurrence?.kind === 'interval' ? input.recurrence.everyMs : input.recurrence ? null : undefined
      const cron = input.recurrence?.kind === 'calendar' ? input.recurrence.cron : input.recurrence ? null : undefined
      const rows = await execute(sql`UPDATE public.cms_job_schedule SET
        input = CASE WHEN ${input.input !== undefined} THEN ${input.input === undefined ? null : JSON.stringify(input.input)}::jsonb ELSE cms_job_schedule.input END,
        every_ms = CASE WHEN ${input.recurrence !== undefined} THEN ${interval}::bigint ELSE every_ms END,
        cron_expression = CASE WHEN ${input.recurrence !== undefined} THEN ${cron}::text ELSE cron_expression END,
        time_zone = COALESCE(${input.timeZone ?? null}, time_zone),
        overlap = COALESCE(${input.overlap ?? null}, overlap), max_attempts = COALESCE(${input.maxAttempts ?? null}, max_attempts),
        next_run_at = COALESCE(${input.nextRunAt ?? null}::timestamptz, next_run_at),
        updated_at = clock_timestamp() WHERE id = ${id}::uuid RETURNING id`)
      return rows.length > 0
    },
    async cancelSchedule(id) {
      const rows = await execute(sql`DELETE FROM public.cms_job_schedule WHERE id = ${id}::uuid RETURNING id`)
      return rows.length > 0
    },
    async listSchedules() {
      const rows = await execute(sql`SELECT id, job_name, every_ms, cron_expression, time_zone, overlap, active, next_run_at, last_run_at
        FROM public.cms_job_schedule ORDER BY next_run_at, id`)
      return rows.map(row => ({ id: String(row.id), name: String(row.job_name), recurrence: row.cron_expression
        ? { kind: 'calendar' as const, cron: String(row.cron_expression) }
        : { kind: 'interval' as const, everyMs: Number(row.every_ms) }, timeZone: String(row.time_zone),
        overlap: row.overlap as 'allow' | 'skip', active: Boolean(row.active), nextRunAt: new Date(String(row.next_run_at)).toISOString(),
        ...(row.last_run_at ? { lastRunAt: new Date(String(row.last_run_at)).toISOString() } : {}) }))
    },
    async processSchedules({ now, limit, activeNames, nextRun }) {
      return transaction(async tx => {
        const schedules = await tx(sql`SELECT * FROM public.cms_job_schedule WHERE active AND (${activeNames === undefined} OR job_name IN (SELECT jsonb_array_elements_text(${JSON.stringify(activeNames ?? [])}::jsonb))) AND next_run_at <= ${now}::timestamptz
          ORDER BY next_run_at, id FOR UPDATE SKIP LOCKED LIMIT ${limit}`)
        let created = 0
        for (const schedule of schedules) {
          const tick = new Date(schedule.next_run_at as string).toISOString()
          const recurrence = schedule.cron_expression
            ? { kind: 'calendar' as const, cron: String(schedule.cron_expression) }
            : { kind: 'interval' as const, everyMs: Number(schedule.every_ms) }
          const overlap = schedule.overlap === 'skip' ? await tx(sql`SELECT 1 FROM public.cms_job_execution WHERE schedule_id = ${schedule.id}::uuid AND status IN ('queued','running') LIMIT 1`) : []
          if (!overlap.length) {
            const inserted = await tx(sql`INSERT INTO public.cms_job_execution (id, job_name, input, status, scheduled_at, max_attempts, schedule_id, scheduled_tick)
              VALUES (${randomUUID()}::uuid, ${schedule.job_name}, ${JSON.stringify(schedule.input)}::jsonb, 'queued', ${tick}::timestamptz,
              ${Number(schedule.max_attempts)}, ${schedule.id}::uuid, ${tick}::timestamptz)
              ON CONFLICT (schedule_id, scheduled_tick) WHERE schedule_id IS NOT NULL DO NOTHING RETURNING id`)
            created += inserted.length
          }
          // Coalesce missed ticks to one invocation. Interval schedules retain their elapsed-time cadence;
          // calendar schedules advance to the next wall-clock match in their IANA zone.
          await tx(sql`UPDATE public.cms_job_schedule SET last_run_at = ${tick}::timestamptz,
            next_run_at = ${nextRun({ recurrence, timeZone: String(schedule.time_zone), dueAt: tick }, now)}::timestamptz,
            updated_at = clock_timestamp() WHERE id = ${schedule.id}::uuid`)
        }
        return created
      })
    },
    async pruneExecutions({ before, limit }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Job history cleanup limit must be between 1 and 1000.')
      // A group's executions are its history. Lock every expired member before
      // cascading, skipping the whole group if a retry or the limit splits it.
      const rows = await execute(sql`WITH expired AS (
        SELECT id, group_id FROM public.cms_job_execution j
        WHERE status IN ('succeeded','failed','cancelled') AND completed_at < ${before}::timestamptz
          AND (group_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM public.cms_job_execution peer WHERE peer.group_id = j.group_id
              AND (peer.completed_at IS NULL OR peer.completed_at >= ${before}::timestamptz)))
        ORDER BY group_id NULLS FIRST, completed_at, id FOR UPDATE SKIP LOCKED LIMIT ${limit}
      ), groups AS (
        DELETE FROM public.cms_job_group g WHERE g.id IN (
          SELECT group_id FROM expired WHERE group_id IS NOT NULL GROUP BY group_id
          HAVING count(*) = (SELECT count(*) FROM public.cms_job_execution j WHERE j.group_id = expired.group_id)
        ) RETURNING id
      ), singles AS (
        DELETE FROM public.cms_job_execution j USING expired e WHERE j.id = e.id AND e.group_id IS NULL RETURNING j.id
      ) SELECT id FROM singles UNION ALL SELECT id FROM expired WHERE group_id IN (SELECT id FROM groups)`)
      return rows.length
    },
  }
}

function mapExecution(row: Record<string, unknown>): StoredJobExecution {
  const progress = row.progress as JsonValue | null
  const result = row.result as JsonValue | null
  return {
    id: String(row.id), name: String(row.job_name), input: row.input as JsonValue,
    status: row.status as StoredJobExecution['status'], scheduledAt: new Date(String(row.scheduled_at)).toISOString(), priority: Number(row.priority),
    ...(row.started_at ? { startedAt: new Date(String(row.started_at)).toISOString() } : {}),
    ...(row.completed_at ? { completedAt: new Date(String(row.completed_at)).toISOString() } : {}),
    attempts: Number(row.attempts), attemptsInBudget: Number(row.attempts_in_budget), maxAttempts: Number(row.max_attempts),
    ...(progress === null ? {} : { progress }), ...(result === null ? {} : { result }),
    ...(row.error_code ? { error: { code: String(row.error_code), message: String(row.error_message ?? '') } } : {}),
    ...(row.actor_type ? { actorType: row.actor_type as 'user' | 'system' } : {}), ...(row.actor_id ? { actorId: String(row.actor_id) } : {}),
  }
}

// Used as a correlated predicate on the caller's transaction, including during cleanup.
export function terminalExecution(id: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM public.cms_job_execution WHERE id = ${id} AND status IN ('succeeded','failed','cancelled'))`
}

/** Missing deliveries also require repair when a worker was offline beyond Jobs retention. */
export function inactiveDelivery(id: SQL): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM public.cms_job_execution WHERE id = ${id} AND status IN ('queued','running'))`
}
