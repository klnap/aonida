import { databaseWindow } from 'aonida/database/postgres/pagination'
import type { Executor } from 'aonida/database/postgres/types'
import type { ContentReleaseDatabaseOperations, ContentReleaseStatus, StoredContentRelease, StoredContentReleaseEntry, JsonValue } from 'aonida/database'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import { campaignStore } from './campaign.js'

type Execute = (query: SQL) => PromiseLike<Record<string, unknown>[]>

export function postgresContentReleases(execute: Execute,
  read: <T>(run: (executor: Executor) => Promise<T>) => Promise<T> = run => run({ execute }),
): ContentReleaseDatabaseOperations {
  return {
    campaign: campaignStore(execute),
    async create(input) {
      const rows = await execute(sql`INSERT INTO public.cms_content_release
        (id, name, description, status, entries, scheduled_at, time_zone, execution_id, history, created_by, failure_code, failure_message, result)
        VALUES (${input.id}::uuid, ${input.name}, ${input.description ?? null}, ${input.status}, ${JSON.stringify(input.entries)}::jsonb,
          ${input.scheduledAt ?? null}::timestamptz, ${input.timeZone ?? null}, ${input.executionId ?? null}::uuid,
          ${JSON.stringify(input.history ?? [])}::jsonb, ${input.createdBy}, ${input.failure?.code ?? null}, ${input.failure?.message ?? null}, ${input.result === undefined ? null : JSON.stringify(input.result)}::jsonb)
        RETURNING *`)
      return map(rows[0]!)
    },
    async get(id) {
      const rows = await execute(sql`SELECT * FROM public.cms_content_release WHERE id = ${id}::uuid`)
      return rows[0] ? map(rows[0]) : null
    },
    async list({ window, status, createdBy, scope }) {
      const from = sql`FROM public.cms_content_release
        WHERE (${status ?? null}::text IS NULL OR status = ${status ?? null})
          AND (${createdBy ?? null}::text IS NULL OR created_by = ${createdBy ?? null})
          AND ${scope === undefined ? sql`TRUE` : sql`NOT EXISTS (
            SELECT FROM jsonb_array_elements(entries) AS item
            WHERE NOT EXISTS (
              SELECT FROM jsonb_to_recordset(${JSON.stringify(scope)}::jsonb) AS grant_scope(model text, operation text, revisions boolean)
              WHERE grant_scope.model = item->>'model' AND grant_scope.operation = item->>'operation'
                AND (grant_scope.revisions OR COALESCE(jsonb_array_length(item->'revisionIds'), 0) = 0)
            )
          )`}`
      const { rows, pagination } = await read(executor => databaseWindow(executor, {
        ...window, from, select: sql`*`, order: [
          { expression: sql`updated_at`, direction: 'desc', nullable: false },
          { expression: sql`id`, direction: 'asc', nullable: false },
        ],
      }))
      return { results: rows.map(map), pagination }
    },
    async listScheduledRange({ from, to, limit }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Content release calendar range limit must be between 1 and 1000.')
      const rows = await execute(sql`SELECT * FROM public.cms_content_release
        WHERE scheduled_at >= ${from}::timestamptz AND scheduled_at < ${to}::timestamptz
        ORDER BY scheduled_at, id LIMIT ${limit}`)
      return rows.map(map)
    },
    async update(input) {
      const rows = await execute(sql`UPDATE public.cms_content_release SET
        name = COALESCE(${input.name ?? null}, name),
        description = CASE WHEN ${input.description === undefined} THEN description ELSE ${input.description ?? null} END,
        entries = COALESCE(${input.entries === undefined ? null : JSON.stringify(input.entries)}::jsonb, entries),
        status = COALESCE(${input.status ?? null}, status),
        scheduled_at = CASE WHEN ${input.scheduledAt === undefined} THEN scheduled_at ELSE ${input.scheduledAt ?? null}::timestamptz END,
        time_zone = CASE WHEN ${input.timeZone === undefined} THEN time_zone ELSE ${input.timeZone ?? null} END,
        execution_id = CASE WHEN ${input.executionId === undefined} THEN execution_id ELSE ${input.executionId ?? null}::uuid END,
        history = COALESCE(${input.history === undefined ? null : JSON.stringify(input.history)}::jsonb, history),
        failure_code = CASE WHEN ${input.failure === undefined} THEN failure_code ELSE ${input.failure?.code ?? null} END,
        failure_message = CASE WHEN ${input.failure === undefined} THEN failure_message ELSE ${input.failure?.message.slice(0,1000) ?? null} END,
        result = CASE WHEN ${input.result === undefined} THEN result ELSE ${input.result === null ? null : JSON.stringify(input.result)}::jsonb END,
        version = version + 1, updated_at = clock_timestamp()
        WHERE id = ${input.id}::uuid AND version = ${input.expectedVersion} RETURNING *`)
      return rows[0] ? map(rows[0]) : null
    },
    async claim({ id, expectedVersion, executionId }) {
      const rows = await execute(sql`UPDATE public.cms_content_release SET status = 'executing', execution_id = ${executionId}::uuid,
        history = CASE WHEN history @> jsonb_build_array(jsonb_build_object('id', ${executionId}::text)) THEN history
          ELSE history || jsonb_build_array(jsonb_build_object('id', ${executionId}::text, 'status', 'running', 'startedAt', clock_timestamp())) END,
        version = version + 1, updated_at = clock_timestamp()
        WHERE id = ${id}::uuid AND version = ${expectedVersion} AND execution_id = ${executionId}::uuid
          AND ((status = 'scheduled' AND scheduled_at <= clock_timestamp()) OR status = 'executing')
        RETURNING *`)
      return rows[0] ? map(rows[0]) : null
    },
  }
}

function map(row: Record<string, unknown>): StoredContentRelease {
  const failure = row.failure_code ? { code: String(row.failure_code), message: String(row.failure_message ?? '') } : undefined
  const result = row.result as JsonValue | null
  return {
    id: String(row.id), name: String(row.name), ...(row.description ? { description: String(row.description) } : {}),
    status: row.status as ContentReleaseStatus, entries: row.entries as StoredContentReleaseEntry[],
    ...(Number(row.campaign_count) > 0 ? { campaignCount: Number(row.campaign_count) } : {}),
    ...(row.scheduled_at ? { scheduledAt: new Date(String(row.scheduled_at)).toISOString() } : {}),
    ...(row.time_zone ? { timeZone: String(row.time_zone) } : {}), ...(row.execution_id ? { executionId: String(row.execution_id) } : {}),
    ...(Array.isArray(row.history) ? { history: row.history as NonNullable<StoredContentRelease['history']> } : {}),
    createdBy: String(row.created_by), ...(failure ? { failure } : {}), ...(result === null ? {} : { result }),
    createdAt: new Date(String(row.created_at)).toISOString(), updatedAt: new Date(String(row.updated_at)).toISOString(), version: Number(row.version),
  }
}

// One row per pinned revision, even if several active releases select it.
export function activeReleasePins(owner?: string): SQL {
  return sql`SELECT DISTINCT jsonb_array_elements_text(item -> 'revisionIds') AS revision_id
    FROM public.cms_content_release r CROSS JOIN LATERAL jsonb_array_elements(r.entries) item
    WHERE (${owner ?? null}::text IS NULL OR r.created_by=${owner ?? null})
      AND r.status NOT IN ('completed','cancelled','archived')
      AND jsonb_typeof(item -> 'revisionIds') = 'array'`
}

// Called under the document write lock. Failed releases may still be retried.
export function releaseUsesRevision(id: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM public.cms_content_release r
    CROSS JOIN LATERAL jsonb_array_elements(r.entries) item
    WHERE r.status NOT IN ('completed','cancelled','archived') AND (item -> 'revisionIds') ? ${id})`
}

export function releaseUsesDocument(target: { model: string; id: string }): SQL {
  return sql`EXISTS (SELECT 1 FROM public.cms_release_member m
    JOIN public.cms_release_checkpoint c ON c.member_id = m.id AND c.version = m.version
    WHERE NOT m.discarded AND ((m.model = ${target.model} AND m.document_id = ${target.id})
      OR c.snapshot->'references' @> ${JSON.stringify([target])}::jsonb))
    OR EXISTS (SELECT 1 FROM public.cms_content_release r
    WHERE r.status NOT IN ('completed','cancelled','archived')
      AND r.entries @> ${JSON.stringify([{ model: target.model, documentId: target.id }])}::jsonb)`
}

export function releaseHasUnknownRevisionPins(models: readonly string[]): SQL {
  return sql`EXISTS (SELECT 1 FROM public.cms_content_release r
    CROSS JOIN LATERAL jsonb_array_elements(r.entries) item
    WHERE r.status NOT IN ('completed','cancelled','archived')
      AND item ? 'revisionIds'
      AND NOT (${JSON.stringify(models)}::jsonb ? COALESCE(item->>'model', '')))`
}
