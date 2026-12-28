import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { DeliveryAttempt, DeliveryIdentity, DeliveryState, DeliveryStore } from '../channel-types.js'
import type { SQL } from 'aonida/database/postgres/orm/sql'

type Row = Record<string, unknown>
const rows = async (db: Executor, query: SQL) => await db.execute(query) as Row[]
const deliveryIdPattern = /^[0-9a-f]{64}$/
const channelPattern = /^(?:email|sms|[a-z][a-z0-9-]{0,62}:[a-z][a-z0-9-]{0,62})$/
const attemptIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const settlementStates = new Set<DeliveryState>(['accepted', 'retryable', 'terminal', 'unknown', 'skipped'])

function identity(input: DeliveryIdentity) {
  if (!input || !deliveryIdPattern.test(input.deliveryId) || !channelPattern.test(input.channel))
    throw new TypeError('Invalid notification delivery identity.')
  return input
}

function attempt(input: DeliveryAttempt) {
  identity(input)
  if (!attemptIdPattern.test(input.attemptId)) throw new TypeError('Invalid notification delivery attempt.')
  return input
}

/** Durable transport evidence contains only opaque IDs, channel, state, attempt count and timestamps. */
export function postgresNotificationDeliveries(db: Executor): DeliveryStore {
  return {
    async claim(input) {
      attempt(input)
      const state = input.skipped ? 'skipped' : 'unknown'
      const result = await rows(db, sql`insert into public.cms_notification_deliveries
        (delivery_id, channel, attempt_id, state, attempts)
        values (${input.deliveryId}, ${input.channel}, ${input.attemptId}::uuid, ${state}, ${input.skipped ? 0 : 1})
        on conflict (delivery_id, channel) do update set
          attempt_id = excluded.attempt_id,
          state = excluded.state,
          attempts = case when excluded.state = 'skipped' then cms_notification_deliveries.attempts
            else cms_notification_deliveries.attempts + 1 end,
          updated_at = clock_timestamp()
        where cms_notification_deliveries.state = 'retryable'
          and (excluded.state = 'skipped' or cms_notification_deliveries.attempt_id <> excluded.attempt_id)
        returning delivery_id`)
      return result.length === 1
    },
    async settle(input) {
      attempt(input)
      if (!settlementStates.has(input.state)) throw new TypeError('Invalid notification delivery settlement state.')
      const result = await rows(db, sql`update public.cms_notification_deliveries set state = ${input.state},
        attempts = attempts - ${input.state === 'skipped' ? 1 : 0}, updated_at = clock_timestamp()
        where delivery_id = ${input.deliveryId} and channel = ${input.channel} and attempt_id = ${input.attemptId}::uuid
          and state = 'unknown' returning delivery_id`)
      if (result.length !== 1) {
        const current = await rows(db, sql`select state from public.cms_notification_deliveries
          where delivery_id = ${input.deliveryId} and channel = ${input.channel} and attempt_id = ${input.attemptId}::uuid`)
        if (current[0]?.state === 'delivered') return
        throw new Error('Notification delivery attempt is no longer active.')
      }
    },
    async confirm(input) {
      attempt(input)
      const result = await rows(db, sql`with changed as (
        update public.cms_notification_deliveries set state = 'delivered', updated_at = clock_timestamp()
        where delivery_id = ${input.deliveryId} and channel = ${input.channel} and attempt_id = ${input.attemptId}::uuid
          and state in ('accepted', 'unknown') returning delivery_id
      ) select exists (select 1 from changed) or exists (
        select 1 from public.cms_notification_deliveries where delivery_id = ${input.deliveryId}
          and channel = ${input.channel} and attempt_id = ${input.attemptId}::uuid and state = 'delivered'
      ) as confirmed`)
      return result[0]?.confirmed === true
    },
    async status(input) {
      identity(input)
      const result = await rows(db, sql`select delivery_id, channel, attempt_id, state, attempts
        from public.cms_notification_deliveries where delivery_id = ${input.deliveryId} and channel = ${input.channel}`)
      const row = result[0]
      if (!row) return null
      return { deliveryId: String(row.delivery_id), channel: String(row.channel) as DeliveryAttempt['channel'],
        attemptId: String(row.attempt_id), state: String(row.state) as DeliveryState, attempts: Number(row.attempts) }
    },
  }
}
