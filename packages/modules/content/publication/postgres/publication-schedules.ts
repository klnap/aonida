import { databaseWindow } from 'aonida/database/postgres/pagination'
import type { Executor } from 'aonida/database/postgres/types'
import type { JsonValue, PublicationScheduleDatabaseOperations, PublicationScheduleStatus, StoredPublicationSchedule } from 'aonida/database'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { SQL } from 'aonida/database/postgres/orm/sql'

type Execute = (query: SQL) => PromiseLike<Record<string, unknown>[]>

export function pendingPublicationUsesDocument(target: { model: string; id: string }): SQL {
  return sql`EXISTS (SELECT 1 FROM public.cms_publication_schedule
    WHERE model=${target.model} AND document_id=${target.id}
      AND status NOT IN ('completed','conflict','cancelled','expired'))`
}

export function postgresPublicationSchedules(execute: Execute,
  read: <T>(run: (executor: Executor) => Promise<T>) => Promise<T> = run => run({ execute }),
): PublicationScheduleDatabaseOperations {
  return {
    async progress(thresholdSeconds) {
      if (!Number.isInteger(thresholdSeconds) || thresholdSeconds < 0 || thresholdSeconds > 86_400)
        throw new RangeError('Publication progress threshold must be between 0 and 86400 seconds.')
      const result = await read(async executor => {
        const settingRows = await executor.execute(sql`SELECT current_setting('statement_timeout') AS value`)
        const setting = String(settingRows[0]?.value ?? '0')
        await executor.execute(sql`SELECT set_config('statement_timeout',
          CASE WHEN ${setting} = '0' THEN '2000ms'
            ELSE LEAST(CEIL(EXTRACT(EPOCH FROM ${setting}::interval) * 1000)::integer, 2000)::text || 'ms' END, true)`)
        return executor.execute(sql`WITH clock AS (SELECT statement_timestamp() AS now), due_candidates AS (
          (SELECT starts_at AS due_at FROM public.cms_publication_schedule, clock
            WHERE status IN ('scheduled', 'publishing') AND starts_at <= now
            ORDER BY starts_at, id LIMIT 1001)
          UNION ALL
          (SELECT starts_at AS due_at FROM public.cms_publication_schedule, clock
            WHERE status = 'unpublishing' AND action = 'unpublish' AND starts_at <= now
            ORDER BY starts_at, id LIMIT 1001)
          UNION ALL
          (SELECT ends_at AS due_at FROM public.cms_publication_schedule, clock
            WHERE status IN ('active', 'unpublishing') AND action = 'publish' AND ends_at IS NOT NULL AND ends_at <= now
            ORDER BY ends_at, id LIMIT 1001)
        ), progress AS (
          SELECT count(*) FILTER (WHERE due_at < now - ${thresholdSeconds} * interval '1 second')::int AS sampled_overdue,
            min(due_at) AS oldest_due
          FROM due_candidates CROSS JOIN clock
        ), terminal AS (
          SELECT count(*) FILTER (WHERE status = 'failed') AS failed,
            count(*) FILTER (WHERE status = 'conflict') AS conflicts
          FROM public.cms_publication_schedule
        )
        SELECT CASE WHEN p.oldest_due IS NULL THEN NULL
          ELSE floor(extract(epoch FROM (c.now - p.oldest_due)))::int END AS oldest_due_seconds,
          least(p.sampled_overdue, 1000)::int AS overdue_count, p.sampled_overdue > 1000 AS capped,
          t.failed, t.conflicts
        FROM progress p CROSS JOIN terminal t CROSS JOIN clock c`)
      })
      const row = result[0]!
      return {
        oldestDueSeconds: row.oldest_due_seconds === null ? null : Number(row.oldest_due_seconds),
        overdueCount: Number(row.overdue_count),
        capped: Boolean(row.capped),
        failed: Number(row.failed),
        conflicts: Number(row.conflicts),
      }
    },
    async create(input) {
      const rows = await execute(sql`INSERT INTO public.cms_publication_schedule
        (id, model, document_id, locales, action, starts_at, ends_at, time_zone, expected_version, include_shared, content_hash, published_hash,
          impact_tokens, status, created_by, start_execution_id, end_execution_id, last_execution_id, last_phase, result, generation)
        VALUES (${input.id}::uuid, ${input.model}, ${input.documentId}, ${JSON.stringify(input.locales)}::jsonb, ${input.action},
          ${input.startsAt}::timestamptz, ${input.endsAt ?? null}::timestamptz, ${input.timeZone}, ${input.expectedVersion}, ${input.includeShared},
          ${input.contentHash}, ${input.publishedHash ?? null}, ${JSON.stringify(input.impactTokens)}::jsonb, ${input.status}, ${input.createdBy},
          ${input.startExecutionId ?? null}::uuid, ${input.endExecutionId ?? null}::uuid, ${input.lastExecutionId ?? null}::uuid, NULL,
          ${input.result === undefined ? null : JSON.stringify(input.result)}::jsonb, 1) RETURNING *`)
      return map(rows[0]!)
    },
    async get(id) {
      const rows = await execute(sql`SELECT * FROM public.cms_publication_schedule WHERE id = ${id}::uuid`)
      return rows[0] ? map(rows[0]) : null
    },
    async list({ window, status, model, documentId, locale, createdBy }) {
      const from = sql`FROM public.cms_publication_schedule
        WHERE (${status ?? null}::text IS NULL OR status = ${status ?? null})
          AND (${model ?? null}::text IS NULL OR model = ${model ?? null})
          AND (${documentId ?? null}::text IS NULL OR document_id = ${documentId ?? null})
          AND (${locale ?? null}::text IS NULL OR locales ? ${locale ?? null})
          AND (${createdBy ?? null}::text IS NULL OR created_by = ${createdBy ?? null})`
      const { rows, pagination } = await read(executor => databaseWindow(executor, {
        ...window, from, select: sql`*`, order: [
          { expression: sql`starts_at`, direction: 'desc', nullable: false },
          { expression: sql`id`, direction: 'asc', nullable: false },
        ],
      }))
      return { results: rows.map(map), pagination }
    },
    async listRange({ from, to, limit }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Publication calendar range limit must be between 1 and 1000.')
      const rows = await execute(sql`SELECT * FROM public.cms_publication_schedule
        WHERE (starts_at >= ${from}::timestamptz AND starts_at < ${to}::timestamptz)
          OR (ends_at >= ${from}::timestamptz AND ends_at < ${to}::timestamptz)
        ORDER BY CASE WHEN starts_at >= ${from}::timestamptz AND starts_at < ${to}::timestamptz THEN starts_at ELSE ends_at END, id LIMIT ${limit}`)
      return rows.map(map)
    },
    async claim({ id, phase, executionId, now }) {
      if (phase === 'publish') {
        await execute(sql`UPDATE public.cms_publication_schedule SET status = 'expired', failure_code = 'WINDOW_ELAPSED',
          failure_message = 'The complete publication window elapsed before the publication worker ran.', version = version + 1, updated_at = clock_timestamp()
          WHERE id = ${id}::uuid AND status = 'scheduled' AND ends_at IS NOT NULL AND ends_at <= ${now}::timestamptz`)
      }
      const rows = await execute(sql`UPDATE public.cms_publication_schedule SET
        status = CASE WHEN ${phase} = 'publish' THEN 'publishing' ELSE 'unpublishing' END,
        last_execution_id = ${executionId}::uuid, last_phase = ${phase}, version = version + 1, updated_at = clock_timestamp()
        WHERE id = ${id}::uuid
          AND ((${phase} = 'publish' AND status IN ('scheduled','publishing') AND start_execution_id = ${executionId}::uuid)
            OR (${phase} = 'unpublish' AND action = 'unpublish' AND status IN ('scheduled','unpublishing') AND start_execution_id = ${executionId}::uuid)
            OR (${phase} = 'unpublish' AND action = 'publish' AND status IN ('active','unpublishing') AND end_execution_id = ${executionId}::uuid))
          AND (${phase} <> 'publish' OR starts_at <= ${now}::timestamptz)
        RETURNING *`)
      return rows[0] ? map(rows[0]) : null
    },
    async update(input) {
      const rows = await execute(sql`UPDATE public.cms_publication_schedule SET status = ${input.status},
        starts_at = COALESCE(${input.startsAt ?? null}::timestamptz, starts_at),
        ends_at = CASE WHEN ${input.endsAt === undefined} THEN ends_at ELSE ${input.endsAt ?? null}::timestamptz END,
        start_execution_id = CASE WHEN ${input.startExecutionId === undefined} THEN start_execution_id ELSE ${input.startExecutionId ?? null}::uuid END,
        end_execution_id = CASE WHEN ${input.endExecutionId === undefined} THEN end_execution_id ELSE ${input.endExecutionId ?? null}::uuid END,
        generation = COALESCE(${input.generation ?? null}, generation),
        published_hash = CASE WHEN ${input.publishedHash === undefined} THEN published_hash ELSE ${input.publishedHash ?? null} END,
      end_impact_tokens = CASE WHEN ${input.endImpactTokens === undefined} THEN end_impact_tokens ELSE ${input.endImpactTokens === null ? null : JSON.stringify(input.endImpactTokens)}::jsonb END,
        failure_code = CASE WHEN ${input.failure === undefined} THEN failure_code ELSE ${input.failure?.code ?? null} END,
        failure_message = CASE WHEN ${input.failure === undefined} THEN failure_message ELSE ${input.failure?.message.slice(0, 1000) ?? null} END,
        result = CASE WHEN ${input.result === undefined} THEN result ELSE ${input.result === null ? null : JSON.stringify(input.result)}::jsonb END,
        version = version + 1, updated_at = clock_timestamp()
        WHERE id = ${input.id}::uuid AND version = ${input.expectedVersion} RETURNING *`)
      return rows[0] ? map(rows[0]) : null
    },
    async cancel({ id, expectedVersion }) {
      const rows = await execute(sql`UPDATE public.cms_publication_schedule SET status = 'cancelled', version = version + 1,
        updated_at = clock_timestamp() WHERE id = ${id}::uuid AND version = ${expectedVersion} AND status = 'scheduled' RETURNING *`)
      return rows[0] ? map(rows[0]) : null
    },
    async beginModify({ id, expectedVersion }) {
      const rows = await execute(sql`UPDATE public.cms_publication_schedule SET status = 'modifying', version = version + 1,
        updated_at = clock_timestamp() WHERE id = ${id}::uuid AND version = ${expectedVersion} AND status IN ('scheduled','active') RETURNING *`)
      return rows[0] ? map(rows[0]) : null
    },
    async prune({ before, limit }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError('Publication schedule retention batches must be between 1 and 500.')
      const rows = await execute(sql`WITH old AS (
        SELECT id FROM public.cms_publication_schedule WHERE status IN ('completed','failed','conflict','expired','cancelled') AND updated_at < ${before}::timestamptz
        ORDER BY updated_at, id LIMIT ${limit}
      ) DELETE FROM public.cms_publication_schedule s USING old WHERE s.id = old.id RETURNING s.id`)
      return rows.length
    },
  }
}

function map(row: Record<string, unknown>): StoredPublicationSchedule {
  const failure = row.failure_code ? { code: String(row.failure_code), message: String(row.failure_message ?? '') } : undefined
  const result = row.result as JsonValue | null
  return {
    id: String(row.id), model: String(row.model), documentId: String(row.document_id), locales: row.locales as string[],
    action: row.action as 'publish' | 'unpublish', startsAt: new Date(String(row.starts_at)).toISOString(),
    ...(row.ends_at ? { endsAt: new Date(String(row.ends_at)).toISOString() } : {}), timeZone: String(row.time_zone),
    expectedVersion: Number(row.expected_version), includeShared: Boolean(row.include_shared), contentHash: String(row.content_hash), ...(row.published_hash ? { publishedHash: String(row.published_hash) } : {}),
    impactTokens: row.impact_tokens as { locale?: string; token: string }[],
    ...(row.end_impact_tokens ? { endImpactTokens: row.end_impact_tokens as { locale?: string; token: string }[] } : {}),
    status: row.status as PublicationScheduleStatus, createdBy: String(row.created_by),
    ...(row.start_execution_id ? { startExecutionId: String(row.start_execution_id) } : {}),
    ...(row.end_execution_id ? { endExecutionId: String(row.end_execution_id) } : {}),
    ...(row.last_execution_id ? { lastExecutionId: String(row.last_execution_id) } : {}), ...(row.last_phase ? { lastPhase: row.last_phase as 'publish' | 'unpublish' } : {}), ...(failure ? { failure } : {}),
    ...(result === null ? {} : { result }), createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(), version: Number(row.version),
    generation: Number(row.generation),
  }
}
