import { sql } from 'aonida/database/postgres/orm/sql'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import { OperationError } from "aonida/errors"
import type { OutboxEvent } from 'aonida/database'
import type { OutboxFailurePage, OutboxRetryResult, OutboxStatus } from 'aonida/database'
import type { Logger } from 'aonida/logging'

import type { CustomDelivery } from '../public/outbox.js'
type Execute = (query: SQL) => PromiseLike<unknown>
type Outcome = 'accepted' | 'skipped' | 'rejected' | 'failed' | 'unknown'
const outboxLeaseMs = 6 * 60_000
const maximumDispatchTimeoutMs = outboxLeaseMs - 60_000
const defaultDispatchTimeoutMs = 30_000

export interface PostgresOutboxOptions {
  /** Optional structured log for delivery failures. Entries carry ids, targets and safe codes only, never payloads. */
  readonly logger?: Logger
  readonly source: string
  readonly targets: readonly string[]
  /** Maximum time the processor waits for one target. Must leave acknowledgement time inside the six-minute lease. */
  readonly dispatchTimeoutMs?: number
  /** Pass the signed HTTP dispatcher with retries disabled and deadline below the lease duration. */
  readonly dispatcher?: {
    dispatch(input: { events: readonly OutboxEvent[]; targets: readonly string[]; signal?: AbortSignal }): Promise<{
      readonly status: Outcome | 'partial'
      readonly results: readonly {
        readonly target: string
        readonly status: Outcome
        readonly retryable?: boolean
        readonly retryAfterMs?: number
        readonly error?: { readonly code: string; readonly message: string }
      }[]
    }>
  }
}

export function validateOutboxOptions(options: PostgresOutboxOptions) {
  const { dispatcher } = options
  const dispatchTimeoutMs = options.dispatchTimeoutMs ?? defaultDispatchTimeoutMs
  if (!Number.isInteger(dispatchTimeoutMs) || dispatchTimeoutMs < 1 || dispatchTimeoutMs > maximumDispatchTimeoutMs) {
    throw new RangeError(`Outbox dispatchTimeoutMs must be between 1 and ${maximumDispatchTimeoutMs}`)
  }
  if (!Array.isArray(options.targets)) throw new TypeError('Outbox targets must be an array')
  const targets = [...new Set(options.targets)]
  const sourceURL = new URL(options.source)
  if (!['https:', 'http:'].includes(sourceURL.protocol) || sourceURL.username || sourceURL.password || sourceURL.search || sourceURL.hash) {
    throw new TypeError('Outbox source must be a stable HTTP(S) URL')
  }
  const source = sourceURL.href
  if ((targets.length && typeof dispatcher?.dispatch !== 'function') || targets.length > 32 || targets.some(target => typeof target !== 'string' || !/^[\w.-]{1,80}$/.test(target))) {
    throw new TypeError('Configure at most 32 named outbox targets and a dispatcher for external delivery')
  }
  return { dispatcher, dispatchTimeoutMs, targets, source }
}

export function postgresOutbox(execute: Execute, options: PostgresOutboxOptions,
  deliver?: (handler: string, event: CustomDelivery, signal: AbortSignal) => Promise<void>) {
  const { dispatcher, dispatchTimeoutMs, targets, source } = validateOutboxOptions(options)
  async function persist(transaction: Execute, events: readonly unknown[], recipients: readonly string[]) {
      await outboxOperation('append events', () => transaction(sql`
          WITH inserted AS (
            INSERT INTO aonida_outbox.content_outbox_event (id, event)
            SELECT (event->>'id')::uuid, event FROM jsonb_array_elements(${JSON.stringify(events)}::jsonb) AS item(event)
            RETURNING id
          )
          INSERT INTO aonida_outbox.content_outbox_delivery (event_id, target)
          SELECT id, target FROM inserted CROSS JOIN jsonb_array_elements_text(${JSON.stringify(recipients)}::jsonb) AS names(target)
        `))
  }
  async function dispatch(event: OutboxEvent, target: string, signal: AbortSignal): ReturnType<NonNullable<PostgresOutboxOptions['dispatcher']>['dispatch']> {
    if (!target.startsWith('@')) {
      if (!dispatcher) throw new Error('External Outbox delivery requires a dispatcher.')
      return dispatcher.dispatch({ events: [event], targets: [target], signal })
    }
    // An unavailable handler must never redirect an internal payload to a webhook.
    if (!deliver || String(event.type) !== 'app.event.v1') throw new Error('Unregistered durable delivery')
    await deliver(target.slice(1), { id: event.id, time: event.time, name: event.subject, payload: event.data }, signal)
    return { status: 'accepted', results: [{ target, status: 'accepted' }] }
  }
  return {
    source,
    append: (transaction: Execute, events: readonly OutboxEvent[]) => targets.length ? persist(transaction, events, targets) : Promise.resolve(),
    appendCustom(transaction: Execute, event: CustomDelivery, handlers: readonly string[]) {
      if (!handlers.length || handlers.length > 32 || handlers.some(id => !/^[a-z][a-zA-Z0-9._-]{0,78}$/.test(id)))
        throw new OperationError('INVALID_CONFIG', 'Register one to 32 stable durable event handlers.')
      return persist(transaction, [{ specversion: '1.0', source, type: 'app.event.v1', subject: event.name,
        id: event.id, time: event.time, data: event.payload }], handlers.map(id => '@' + id))
    },
    async process({ limit = 16, signal, activeHandlers }: { limit?: number; signal?: AbortSignal; activeHandlers?: readonly string[] } = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Outbox batch limit must be between 1 and 100')
      const summary = { accepted: 0, skipped: 0, rejected: 0, retrying: 0, exhausted: 0, leaseLost: 0 }
      for (let index = 0; index < limit && !signal?.aborted; index++) {
        const token = crypto.randomUUID()
        const [claim] = await outboxOperation('claim deliveries', () => execute(sql`
          WITH candidate AS (
            SELECT event_id, target FROM aonida_outbox.content_outbox_delivery
            WHERE status = 'pending' AND available_at <= statement_timestamp()
              AND (target NOT LIKE '@%' OR target IN (
                SELECT jsonb_array_elements_text(${JSON.stringify((activeHandlers ?? []).map(id => '@' + id))}::jsonb)))
              AND (lease_until IS NULL OR lease_until <= statement_timestamp())
            ORDER BY available_at, event_id, target LIMIT 1 FOR UPDATE SKIP LOCKED
          ),
          claimed AS (
            UPDATE aonida_outbox.content_outbox_delivery d
            SET lease_token = CASE WHEN d.attempts >= 8 THEN NULL ELSE ${token}::uuid END,
              lease_until = CASE WHEN d.attempts >= 8 THEN NULL ELSE clock_timestamp() + (${outboxLeaseMs} * interval '1 millisecond') END,
              attempts = LEAST(d.attempts + 1, 8),
              status = CASE WHEN d.attempts >= 8 THEN 'exhausted' ELSE 'pending' END,
              finished_at = CASE WHEN d.attempts >= 8 THEN clock_timestamp() ELSE NULL END,
              last_outcome = CASE WHEN d.lease_until IS NOT NULL THEN 'unknown' ELSE d.last_outcome END,
              last_error_code = CASE WHEN d.lease_until IS NOT NULL THEN 'LEASE_EXPIRED' ELSE d.last_error_code END,
              last_http_status = CASE WHEN d.lease_until IS NOT NULL THEN NULL ELSE d.last_http_status END
            FROM candidate c WHERE d.event_id = c.event_id AND d.target = c.target
            RETURNING d.event_id, d.target, d.attempts, d.status
          )
          SELECT e.event, c.target, c.attempts, c.status FROM claimed c JOIN aonida_outbox.content_outbox_event e ON e.id = c.event_id
        `)) as { event: OutboxEvent; target: string; attempts: number; status: string }[]
        if (!claim) break
        if (claim.status === 'exhausted') { summary.exhausted++; continue }
        if (signal?.aborted) break

        let outcome: Outcome = 'unknown'
        let errorCode: string | null = null
        let httpStatus: number | null = null
        let retryAfterMs: number | undefined
        const dispatchController = new AbortController()
        const abortForCaller = () => dispatchController.abort(signal?.reason)
        signal?.addEventListener('abort', abortForCaller, { once: true })
        let timedOut = false
        const timeout = setTimeout(() => {
          timedOut = true
          dispatchController.abort(new DispatchDeadlineError())
        }, dispatchTimeoutMs)
        let rejectOnAbort!: () => void
        const aborted = new Promise<never>((_, reject) => {
          rejectOnAbort = () => reject(dispatchController.signal.reason ?? new Error('Outbox dispatch aborted'))
          dispatchController.signal.addEventListener('abort', rejectOnAbort, { once: true })
          if (dispatchController.signal.aborted) rejectOnAbort()
        })
        try {
          const result = await Promise.race([
            dispatch(claim.event, claim.target, dispatchController.signal),
            aborted,
          ])
          const delivery = result.results.find(item => item.target === claim.target)
          // An empty result can mean a removed target. Keep it recoverable.
          outcome = delivery?.status ?? 'unknown'
          errorCode = normalizedErrorCode(delivery?.error?.code)
          httpStatus = normalizedHttpStatus(delivery?.error?.message)
          const retryable = delivery?.retryable ?? (outcome === 'unknown' || isRetryableHttpFailure(delivery?.error) || outcome === 'failed' && !delivery?.error)
          if (retryable && outcome === 'rejected') outcome = 'failed'
          else if (!retryable && outcome === 'failed') outcome = 'rejected'
          if (retryable && typeof delivery?.retryAfterMs === 'number' && Number.isFinite(delivery.retryAfterMs) && delivery.retryAfterMs >= 0) {
            retryAfterMs = delivery.retryAfterMs
          }
          if (!errorCode && (outcome === 'failed' || outcome === 'unknown' || outcome === 'rejected')) {
            errorCode = outcome === 'unknown' ? 'DELIVERY_OUTCOME_UNKNOWN' : outcome === 'rejected' ? 'DELIVERY_REJECTED' : 'DELIVERY_FAILED'
          }
        } catch (error) {
          // Leave the lease for normal recovery when the caller is shutting down.
          if (signal?.aborted) break
          // The receiver may have accepted the event before the connection failed.
          errorCode = timedOut
            ? 'DISPATCH_DEADLINE_EXCEEDED'
            : normalizedErrorCode(isRecord(error) && typeof error.code === 'string' ? error.code : undefined) ?? 'DISPATCHER_EXCEPTION'
        } finally {
          clearTimeout(timeout)
          dispatchController.signal.removeEventListener('abort', rejectOnAbort)
          signal?.removeEventListener('abort', abortForCaller)
        }
        const status = outcome === 'failed' || outcome === 'unknown' ? claim.attempts === 8 ? 'exhausted' : 'pending' : outcome
        const backoffCeilingMs = 15_000 * 2 ** (claim.attempts - 1)
        const jitteredBackoffMs = backoffCeilingMs / 2 + Math.random() * backoffCeilingMs / 2
        const delay = Math.min(86_400, Math.ceil(Math.max(jitteredBackoffMs, retryAfterMs ?? 0) / 1000))
        const recorded = await outboxOperation('record delivery outcome', () => execute(sql`
          UPDATE aonida_outbox.content_outbox_delivery
          SET status = ${status}, last_outcome = ${outcome}, last_error_code = ${errorCode}, last_http_status = ${httpStatus}, lease_token = NULL, lease_until = NULL,
            available_at = clock_timestamp() + (${delay} * interval '1 second'),
            finished_at = CASE WHEN ${status} = 'pending' THEN NULL ELSE clock_timestamp() END
          WHERE event_id = ${claim.event.id}::uuid AND target = ${claim.target}
            AND lease_token = ${token}::uuid AND status = 'pending'
          RETURNING event_id
        `)) as unknown[]
        if (recorded.length) summary[status === 'pending' ? 'retrying' : status]++
        else summary.leaseLost++
        if (outcome !== 'accepted' && outcome !== 'skipped') {
          options.logger?.({ level: status === 'pending' ? 'warn' : 'error', component: 'outbox', event: recorded.length ? `delivery.${status === 'pending' ? 'retrying' : status}` : 'delivery.lease-lost',
            eventId: claim.event.id, target: claim.target, attempt: claim.attempts, ...(errorCode ? { code: errorCode } : {}), ...(httpStatus ? { httpStatus } : {}) })
        }
      }
      return summary
    },
    async status(): Promise<OutboxStatus> {
      const bound = 10_001
      const count = (condition: SQL) => sql`(SELECT count(*)::int FROM (SELECT 1 FROM aonida_outbox.content_outbox_delivery WHERE ${condition} LIMIT ${bound}) AS bounded)`
      const [row] = await outboxOperation('read outbox status', () => execute(sql`
        SELECT ${count(sql`status = 'pending'`)} AS pending,
          ${count(sql`status = 'pending' AND lease_until > clock_timestamp()`)} AS claimed,
          ${count(sql`status = 'accepted'`)} AS accepted, ${count(sql`status = 'skipped'`)} AS skipped,
          ${count(sql`status = 'rejected'`)} AS rejected, ${count(sql`status = 'exhausted'`)} AS exhausted,
          (SELECT EXTRACT(EPOCH FROM clock_timestamp() - min(available_at))::float FROM aonida_outbox.content_outbox_delivery
            WHERE status = 'pending' AND available_at <= clock_timestamp() AND (lease_until IS NULL OR lease_until <= clock_timestamp())) AS oldest_due
      `)) as Record<string, number | null>[]
      const bounded = (value: number | null | undefined) => ({ count: Math.min(Number(value ?? 0), bound - 1), capped: Number(value ?? 0) >= bound })
      return {
        pending: bounded(row?.pending), claimed: bounded(row?.claimed), accepted: bounded(row?.accepted), skipped: bounded(row?.skipped),
        rejected: bounded(row?.rejected), exhausted: bounded(row?.exhausted),
        oldestDueSeconds: row?.oldest_due === null || row?.oldest_due === undefined ? null : Math.max(0, Math.floor(Number(row.oldest_due))),
      }
    },
    async failures({ page = 1, limit = 20 }: { page?: number; limit?: number } = {}): Promise<OutboxFailurePage> {
      if (!Number.isInteger(page) || page < 1 || page > 1000 || !Number.isInteger(limit) || limit < 1 || limit > 50) throw new RangeError('Outbox failures page must be 1-1000 and limit 1-50')
      const rows = await outboxOperation('list outbox failures', () => execute(sql`
        SELECT d.event_id, d.target, d.status, d.attempts, d.last_outcome, d.last_error_code, d.last_http_status, d.finished_at,
          e.event->>'type' AS event_type, e.event->>'subject' AS subject
        FROM aonida_outbox.content_outbox_delivery d JOIN aonida_outbox.content_outbox_event e ON e.id = d.event_id
        WHERE d.status IN ('rejected', 'exhausted')
        ORDER BY d.finished_at DESC NULLS LAST, d.event_id, d.target
        LIMIT ${limit + 1} OFFSET ${(page - 1) * limit}
      `)) as Record<string, unknown>[]
      return {
        page, limit, hasMore: rows.length > limit,
        failures: rows.slice(0, limit).map(row => ({
          eventId: String(row.event_id), target: String(row.target), status: row.status as 'rejected' | 'exhausted', attempts: Number(row.attempts),
          eventType: typeof row.event_type === 'string' ? row.event_type : null, subject: typeof row.subject === 'string' ? row.subject : null,
          lastOutcome: typeof row.last_outcome === 'string' ? row.last_outcome : null, lastErrorCode: typeof row.last_error_code === 'string' ? row.last_error_code : null,
          lastHttpStatus: row.last_http_status === null || row.last_http_status === undefined ? null : Number(row.last_http_status),
          finishedAt: row.finished_at instanceof Date ? row.finished_at.toISOString() : typeof row.finished_at === 'string' ? row.finished_at : null,
        })),
      }
    },
    async retry({ eventId, target }: { eventId: string; target: string }): Promise<OutboxRetryResult> {
      if (!/^[0-9a-f-]{36}$/i.test(eventId) || !/^@?[\w.-]{1,80}$/.test(target)) throw new RangeError('Invalid outbox event or target')
      // Only a terminal delivery with no lease is requeued, in one statement, so an active claim or a successful
      // delivery can never be touched. The event identity is unchanged (receivers deduplicate on source and id);
      // attempts restart at zero for a fresh bounded budget; last_* keep the previous diagnosis until the next attempt.
      const requeued = await outboxOperation('retry outbox delivery', () => execute(sql`
        UPDATE aonida_outbox.content_outbox_delivery
        SET status = 'pending', attempts = 0, available_at = clock_timestamp(), finished_at = NULL, lease_token = NULL, lease_until = NULL
        WHERE event_id = ${eventId}::uuid AND target = ${target} AND status IN ('rejected', 'exhausted') AND lease_token IS NULL
        RETURNING event_id
      `)) as unknown[]
      if (requeued.length) {
        options.logger?.({ level: 'info', component: 'outbox', event: 'delivery.manual-retry', eventId, target })
        return { retried: true }
      }
      const [existing] = await outboxOperation('inspect outbox delivery', () => execute(sql`SELECT status, lease_until > clock_timestamp() AS leased FROM aonida_outbox.content_outbox_delivery WHERE event_id = ${eventId}::uuid AND target = ${target}`)) as { status: string; leased: boolean | null }[]
      if (!existing) return { retried: false, reason: 'not-found' }
      return { retried: false, reason: existing.status === 'pending' && existing.leased ? 'active' : 'not-terminal' }
    },
    async prune() {
      const removed = await outboxOperation('prune completed events', () => execute(sql`
        WITH candidates AS (
          SELECT e.id FROM aonida_outbox.content_outbox_event e
          WHERE e.created_at < clock_timestamp() - interval '30 days'
            AND NOT EXISTS (
              SELECT 1 FROM aonida_outbox.content_outbox_delivery d WHERE d.event_id = e.id
              AND (
                d.status = 'pending'
                OR d.status IN ('accepted', 'skipped') AND (d.finished_at IS NULL OR d.finished_at >= clock_timestamp() - interval '30 days')
                OR d.status IN ('rejected', 'exhausted') AND (d.finished_at IS NULL OR d.finished_at >= clock_timestamp() - interval '90 days')
              )
            )
          ORDER BY e.created_at, e.id LIMIT 1000 FOR UPDATE SKIP LOCKED
        )
        DELETE FROM aonida_outbox.content_outbox_event e USING candidates c
        WHERE e.id = c.id AND NOT EXISTS (
          -- Cascading deletion is safe only if every reviewed delivery is still
          -- unchanged and lockable. A concurrent retry must survive cleanup.
          SELECT target, status, finished_at FROM aonida_outbox.content_outbox_delivery WHERE event_id = c.id
          EXCEPT
          SELECT * FROM (
            SELECT target, status, finished_at FROM aonida_outbox.content_outbox_delivery
            WHERE event_id = c.id FOR UPDATE SKIP LOCKED
          ) locked
        ) RETURNING e.id
      `)) as unknown[]
      return removed.length
    },
  }
}

class DispatchDeadlineError extends Error {
  readonly code = 'DISPATCH_DEADLINE_EXCEEDED'

  constructor() {
    super('Outbox dispatcher exceeded its deadline')
    this.name = 'DispatchDeadlineError'
  }
}

async function outboxOperation<T>(action: string, operation: () => PromiseLike<T>): Promise<T> {
  try { return await operation() }
  catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    if (code === '42P01' || code === '42703') {
      throw new OperationError('DATABASE_MIGRATION_ERROR', `The PostgreSQL Outbox schema is missing a required table or column while attempting to ${action}; review and apply the application migrations.`, { cause: error })
    }
    throw error
  }
}

function isRetryableHttpFailure(error: { readonly code: string; readonly message: string } | undefined): boolean {
  if (!error) return false
  if (['HTTP_TIMEOUT', 'HTTP_NETWORK_ERROR', 'HTTP_DEADLINE_EXCEEDED', 'HTTP_DISPATCH_ERROR'].includes(error.code)) return true
  const status = normalizedHttpStatus(error.message)
  if (status !== null) return status === 408 || status === 425 || status === 429 || status >= 500
  return error.code === 'HTTP_FAILED'
}

function normalizedErrorCode(value: string | undefined): string | null {
  if (!value) return null
  return /^[A-Za-z0-9_.-]{1,64}$/.test(value) ? value : 'DISPATCH_ERROR'
}

function normalizedHttpStatus(message: string | undefined): number | null {
  const status = /^HTTP ([1-5]\d\d)(?:\b|$)/.exec(message ?? '')?.[1]
  return status ? Number(status) : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
