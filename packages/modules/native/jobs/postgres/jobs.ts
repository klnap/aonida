import { randomUUID } from 'node:crypto'
import type { JsonValue, JobsDatabaseOperations, StoredJobExecution } from '@aonida/runtime/database'
import { sql } from '../../../../runtime/src/postgres/orm/index.js'
import type { SQL } from '../../../../runtime/src/postgres/orm/index.js'

type Execute = (query: SQL) => PromiseLike<Record<string, unknown>[]>

const boundedMessage = (value: string) => value.slice(0, 1000)
const boundedCode = (value: string) => value.slice(0, 64) || 'JOB_FAILED'

export function postgresJobs(execute: Execute, transaction: <T>(run: (execute: Execute) => Promise<T>) => Promise<T>): JobsDatabaseOperations {
  return {
    async enqueue(input) {
      const rows = await execute(sql`INSERT INTO cms_job_execution
        (id, job_name, input, status, scheduled_at, max_attempts, idempotency_key, actor_type, actor_id)
        VALUES (${input.id}::uuid, ${input.name}, ${JSON.stringify(input.input)}::jsonb, 'queued', ${input.scheduledAt}::timestamptz,
          ${input.maxAttempts}, ${input.idempotencyKey ?? null}, ${input.actorType ?? null}, ${input.actorId ?? null})
        ON CONFLICT (job_name, idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
        RETURNING *, (xmax = 0) AS inserted`)
      if (!rows[0]) throw new Error('Job enqueue did not return its persisted execution.')
      return mapExecution(rows[0])
    },
    async get(id) {
      const rows = await execute(sql`SELECT * FROM cms_job_execution WHERE id = ${id}::uuid`)
      return rows[0] ? mapExecution(rows[0]) : null
    },
    async attempts(id) {
      const rows = await execute(sql`SELECT attempt, started_at, finished_at, status, error_code, error_message
        FROM cms_job_attempt WHERE execution_id = ${id}::uuid ORDER BY attempt`)
      return rows.map(row => ({ attempt: Number(row.attempt), startedAt: new Date(String(row.started_at)).toISOString(),
        ...(row.finished_at ? { finishedAt: new Date(String(row.finished_at)).toISOString() } : {}),
        status: row.status as import('@aonida/runtime/database').StoredJobAttempt['status'],
        ...(row.error_code ? { error: { code: String(row.error_code), message: String(row.error_message ?? '') } } : {}) }))
    },
    async list({ limit, before, status }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Job history page limit must be between 1 and 100.')
      const rows = await execute(sql`SELECT * FROM cms_job_execution
        WHERE (${status ?? null}::text IS NULL OR status = ${status ?? null})
          AND (${before ?? null}::timestamptz IS NULL OR created_at < ${before ?? null}::timestamptz)
        ORDER BY created_at DESC, id DESC LIMIT ${limit}`)
      return rows.map(mapExecution)
    },
    async requestCancel(id) {
      const rows = await execute(sql`UPDATE cms_job_execution SET
        status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
        cancel_requested = CASE WHEN status = 'running' THEN true ELSE cancel_requested END,
        completed_at = CASE WHEN status = 'queued' THEN clock_timestamp() ELSE completed_at END,
        updated_at = clock_timestamp()
        WHERE id = ${id}::uuid AND status IN ('queued','running') RETURNING id`)
      return rows.length > 0
    },
    async retry(id) {
      return transaction(async tx => {
        const rows = await tx(sql`UPDATE cms_job_execution SET status = 'queued', attempts_in_budget = 0, scheduled_at = clock_timestamp(),
          started_at = NULL, completed_at = NULL, result = NULL, error_code = NULL, error_message = NULL, cancel_requested = false,
          lease_owner = NULL, lease_until = NULL, progress = NULL, updated_at = clock_timestamp()
          WHERE id = ${id}::uuid AND status = 'failed' AND attempts < 100 RETURNING *`)
        if (!rows[0]) return null
        await tx(sql`UPDATE cms_job_attempt SET status = 'retrying', finished_at = COALESCE(finished_at, clock_timestamp()) WHERE execution_id = ${id}::uuid AND status = 'failed'`)
        return mapExecution(rows[0])
      })
    },
    async claim({ owner, limit, leaseMs }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 300_000) throw new RangeError('Job claim bounds are invalid.')
      return transaction(async tx => {
        await tx(sql`UPDATE cms_job_attempt a SET status = 'lease_lost', finished_at = clock_timestamp(),
          error_code = 'LEASE_EXPIRED', error_message = 'Worker lease expired before the attempt completed.'
          FROM cms_job_execution j WHERE a.execution_id = j.id AND a.attempt = j.attempts AND a.status = 'running'
            AND j.status = 'running' AND j.lease_until < clock_timestamp()`)
        await tx(sql`UPDATE cms_job_execution SET status = 'failed', completed_at = clock_timestamp(), lease_owner = NULL, lease_until = NULL,
          error_code = 'LEASE_EXHAUSTED', error_message = 'Worker ownership expired after the maximum attempts.', updated_at = clock_timestamp()
          WHERE status = 'running' AND lease_until < clock_timestamp() AND attempts_in_budget >= max_attempts`)
        const rows = await tx(sql`WITH picked AS (
            SELECT id FROM cms_job_execution WHERE scheduled_at <= clock_timestamp() AND attempts_in_budget < max_attempts AND attempts < 100 AND
              (status = 'queued' OR (status = 'running' AND lease_until < clock_timestamp()))
            ORDER BY scheduled_at, id FOR UPDATE SKIP LOCKED LIMIT ${limit}
          ), claimed AS (
            UPDATE cms_job_execution j SET status = 'running', attempts = j.attempts + 1, attempts_in_budget = j.attempts_in_budget + 1,
              started_at = COALESCE(j.started_at, clock_timestamp()), lease_owner = ${owner},
              lease_until = clock_timestamp() + (${leaseMs} * interval '1 millisecond'), updated_at = clock_timestamp()
            FROM picked WHERE j.id = picked.id RETURNING j.*
          ), attempts AS (
            INSERT INTO cms_job_attempt (execution_id, attempt, started_at, status)
            SELECT id, attempts, clock_timestamp(), 'running' FROM claimed
            ON CONFLICT (execution_id, attempt) DO UPDATE SET started_at = EXCLUDED.started_at, finished_at = NULL, status = 'running'
          ) SELECT * FROM claimed`)
        return rows.map(row => ({ ...mapExecution(row), leaseOwner: owner }))
      })
    },
    async heartbeat({ id, owner, leaseMs }) {
      const rows = await execute(sql`UPDATE cms_job_execution SET lease_until = clock_timestamp() + (${leaseMs} * interval '1 millisecond'), updated_at = clock_timestamp()
        WHERE id = ${id}::uuid AND status = 'running' AND lease_owner = ${owner} RETURNING cancel_requested`)
      return rows[0] ? { owned: true, cancelRequested: Boolean(rows[0].cancel_requested) } : { owned: false, cancelRequested: false }
    },
    async progress({ id, owner, progress }) {
      const rows = await execute(sql`UPDATE cms_job_execution SET progress = ${JSON.stringify(progress)}::jsonb, updated_at = clock_timestamp()
        WHERE id = ${id}::uuid AND status = 'running' AND lease_owner = ${owner} RETURNING id`)
      return rows.length > 0
    },
    async complete({ id, owner, result }) {
      return transaction(async tx => {
        const rows = await tx(sql`UPDATE cms_job_execution SET status = 'succeeded', result = ${result === null ? null : JSON.stringify(result)}::jsonb,
          completed_at = clock_timestamp(), lease_owner = NULL, lease_until = NULL, updated_at = clock_timestamp()
          WHERE id = ${id}::uuid AND status = 'running' AND lease_owner = ${owner} RETURNING attempts`)
        if (!rows[0]) return false
        await tx(sql`UPDATE cms_job_attempt SET status = 'succeeded', finished_at = clock_timestamp()
          WHERE execution_id = ${id}::uuid AND attempt = ${Number(rows[0].attempts)}`)
        return true
      })
    },
    async fail({ id, owner, code, message, retryAt, result }) {
      return transaction(async tx => {
        const rows = await tx(sql`UPDATE cms_job_execution SET
          status = CASE WHEN attempts_in_budget < max_attempts AND attempts < 100 AND ${retryAt ?? null}::timestamptz IS NOT NULL AND NOT cancel_requested THEN 'queued' ELSE 'failed' END,
          scheduled_at = COALESCE(${retryAt ?? null}::timestamptz, scheduled_at),
          completed_at = CASE WHEN attempts_in_budget < max_attempts AND attempts < 100 AND ${retryAt ?? null}::timestamptz IS NOT NULL AND NOT cancel_requested THEN NULL ELSE clock_timestamp() END,
          error_code = ${boundedCode(code)}, error_message = ${boundedMessage(message)}, lease_owner = NULL, lease_until = NULL,
          result = ${result === undefined ? sql`result` : sql`${JSON.stringify(result)}::jsonb`},
          updated_at = clock_timestamp() WHERE id = ${id}::uuid AND status = 'running' AND lease_owner = ${owner} RETURNING attempts, status, cancel_requested`)
        if (!rows[0]) return false
        const state = rows[0].cancel_requested ? 'cancelled' : rows[0].status === 'queued' ? 'retrying' : 'failed'
        await tx(sql`UPDATE cms_job_attempt SET status = ${state}, error_code = ${boundedCode(code)}, error_message = ${boundedMessage(message)}, finished_at = clock_timestamp()
          WHERE execution_id = ${id}::uuid AND attempt = ${Number(rows[0].attempts)}`)
        if (rows[0].cancel_requested) await tx(sql`UPDATE cms_job_execution SET status = 'cancelled', completed_at = clock_timestamp() WHERE id = ${id}::uuid`)
        return true
      })
    },
    async createSchedule(input) {
      const interval = input.recurrence.kind === 'interval' ? input.recurrence.everyMs : null
      const cron = input.recurrence.kind === 'calendar' ? input.recurrence.cron : null
      const rows = await execute(sql`INSERT INTO cms_job_schedule (id, job_name, input, every_ms, cron_expression, time_zone, overlap, max_attempts, next_run_at)
        VALUES (${input.id}::uuid, ${input.name}, ${JSON.stringify(input.input)}::jsonb, ${interval}, ${cron}, ${input.timeZone}, ${input.overlap}, ${input.maxAttempts}, ${input.nextRunAt}::timestamptz)
        RETURNING next_run_at`)
      return { id: input.id, nextRunAt: new Date(String(rows[0]!.next_run_at)).toISOString() }
    },
    async setScheduleActive(id, active) {
      const rows = await execute(sql`UPDATE cms_job_schedule SET active = ${active}, updated_at = clock_timestamp() WHERE id = ${id}::uuid RETURNING id`)
      return rows.length > 0
    },
    async updateSchedule(id, input) {
      const interval = input.recurrence?.kind === 'interval' ? input.recurrence.everyMs : input.recurrence ? null : undefined
      const cron = input.recurrence?.kind === 'calendar' ? input.recurrence.cron : input.recurrence ? null : undefined
      const rows = await execute(sql`UPDATE cms_job_schedule SET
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
      const rows = await execute(sql`DELETE FROM cms_job_schedule WHERE id = ${id}::uuid RETURNING id`)
      return rows.length > 0
    },
    async listSchedules() {
      const rows = await execute(sql`SELECT id, job_name, every_ms, cron_expression, time_zone, overlap, active, next_run_at, last_run_at
        FROM cms_job_schedule ORDER BY next_run_at, id`)
      return rows.map(row => ({ id: String(row.id), name: String(row.job_name), recurrence: row.cron_expression
        ? { kind: 'calendar' as const, cron: String(row.cron_expression) }
        : { kind: 'interval' as const, everyMs: Number(row.every_ms) }, timeZone: String(row.time_zone),
        overlap: row.overlap as 'allow' | 'skip', active: Boolean(row.active), nextRunAt: new Date(String(row.next_run_at)).toISOString(),
        ...(row.last_run_at ? { lastRunAt: new Date(String(row.last_run_at)).toISOString() } : {}) }))
    },
    async processSchedules({ now, limit, nextRun }) {
      return transaction(async tx => {
        const schedules = await tx(sql`SELECT * FROM cms_job_schedule WHERE active AND next_run_at <= ${now}::timestamptz
          ORDER BY next_run_at, id FOR UPDATE SKIP LOCKED LIMIT ${limit}`)
        let created = 0
        for (const schedule of schedules) {
          const tick = new Date(schedule.next_run_at as string).toISOString()
          const recurrence = schedule.cron_expression
            ? { kind: 'calendar' as const, cron: String(schedule.cron_expression) }
            : { kind: 'interval' as const, everyMs: Number(schedule.every_ms) }
          const overlap = schedule.overlap === 'skip' ? await tx(sql`SELECT 1 FROM cms_job_execution WHERE schedule_id = ${schedule.id}::uuid AND status IN ('queued','running') LIMIT 1`) : []
          if (!overlap.length) {
            await tx(sql`INSERT INTO cms_job_execution (id, job_name, input, status, scheduled_at, max_attempts, schedule_id, scheduled_tick)
              VALUES (${randomUUID()}::uuid, ${schedule.job_name}, ${JSON.stringify(schedule.input)}::jsonb, 'queued', ${tick}::timestamptz,
              ${Number(schedule.max_attempts)}, ${schedule.id}::uuid, ${tick}::timestamptz)
              ON CONFLICT (schedule_id, scheduled_tick) WHERE schedule_id IS NOT NULL DO NOTHING`)
            created++
          }
          // Coalesce missed ticks to one invocation. Interval schedules retain their elapsed-time cadence;
          // calendar schedules advance to the next wall-clock match in their IANA zone.
          await tx(sql`UPDATE cms_job_schedule SET last_run_at = ${tick}::timestamptz,
            next_run_at = ${nextRun({ recurrence, timeZone: String(schedule.time_zone), dueAt: tick }, now)}::timestamptz,
            updated_at = clock_timestamp() WHERE id = ${schedule.id}::uuid`)
        }
        return created
      })
    },
    async pruneExecutions({ before, limit }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Job history cleanup limit must be between 1 and 1000.')
      const rows = await execute(sql`WITH expired AS (
        SELECT id FROM cms_job_execution WHERE status IN ('succeeded','failed','cancelled') AND completed_at < ${before}::timestamptz
        ORDER BY completed_at, id LIMIT ${limit}
      ) DELETE FROM cms_job_execution j USING expired WHERE j.id = expired.id RETURNING j.id`)
      return rows.length
    },
  }
}

function mapExecution(row: Record<string, unknown>): StoredJobExecution {
  const progress = row.progress as JsonValue | null
  const result = row.result as JsonValue | null
  return {
    id: String(row.id), name: String(row.job_name), input: row.input as JsonValue,
    status: row.status as StoredJobExecution['status'], scheduledAt: new Date(String(row.scheduled_at)).toISOString(),
    ...(row.started_at ? { startedAt: new Date(String(row.started_at)).toISOString() } : {}),
    ...(row.completed_at ? { completedAt: new Date(String(row.completed_at)).toISOString() } : {}),
    attempts: Number(row.attempts), attemptsInBudget: Number(row.attempts_in_budget), maxAttempts: Number(row.max_attempts),
    ...(progress === null ? {} : { progress }), ...(result === null ? {} : { result }),
    ...(row.error_code ? { error: { code: String(row.error_code), message: String(row.error_message ?? '') } } : {}),
    ...(row.actor_type ? { actorType: row.actor_type as 'user' | 'system' } : {}), ...(row.actor_id ? { actorId: String(row.actor_id) } : {}),
  }
}
