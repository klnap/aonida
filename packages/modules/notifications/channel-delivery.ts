import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { DatabaseTransaction } from 'aonida/database'
import type { JsonValue } from 'aonida/models'
import { Job, JobError } from '../jobs/jobs.js'
import type { NotificationRegistry } from './registry.js'
import type { NotificationEmailJobInput, NotificationStorage } from './types.js'
import type { DeliveryAttempt, DeliveryIdentity, DeliveryState, DeliveryStore, ExtensionChannel } from './channel-types.js'

const name = 'notifications.channel.deliver'
const inputSchema = z.object({
  owner: z.string().min(1).optional(),
  recipientId: z.string().min(1).max(128), type: z.string().min(1).max(120),
  data: z.record(z.string(), z.unknown()), resource: z.unknown().nullable(),
  channel: z.string().min(1).max(127), deliveryId: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()

export async function enqueueChannel(jobs: NonNullable<DatabaseTransaction['jobs']>, input: NotificationEmailJobInput,
  occurrence: string, channel: ExtensionChannel) {
  const deliveryId = createHash('sha256').update(JSON.stringify([occurrence, input.recipientId, channel])).digest('hex')
  await jobs.enqueue({
    name, id: crypto.randomUUID(), scheduledAt: new Date().toISOString(), maxAttempts: 5,
    input: { ...input, deliveryId, channel } as JsonValue, idempotencyKey: 'notification:' + deliveryId,
  })
}

type Submission = Exclude<DeliveryState, 'delivered'>

/** Commit a one-use attempt before external IO. A lost response remains unknown, even on worker restart. */
export async function submitChannel(store: DeliveryStore, identity: DeliveryIdentity,
  submit?: (attempt: DeliveryAttempt) => Promise<Submission>) {
  const attempt = { ...identity, attemptId: crypto.randomUUID() }
  if (!await store.claim({ ...attempt, skipped: !submit })) {
    const current = await store.status(identity)
    if (current && ['accepted', 'delivered', 'skipped'].includes(current.state)) return current.state
    throw new JobError('Submission already claimed.', { retryable: false, code: 'CHANNEL_ALREADY_CLAIMED' })
  }
  if (!submit) return 'skipped'
  let state: Submission
  try {
    const result = await submit(attempt)
    state = ['accepted', 'retryable', 'terminal', 'skipped'].includes(result) ? result : 'unknown'
  } catch { state = 'unknown' }
  await store.settle({ ...attempt, state })
  if (state !== 'accepted' && state !== 'skipped') throw new JobError('Notification channel did not confirm acceptance.', {
    retryable: state === 'retryable', code: 'CHANNEL_' + state.toUpperCase(),
  })
  return state
}

export function channelJob(registry: NotificationRegistry, storage: NotificationStorage, deliveries: DeliveryStore,
  eligible: (userId: string, category: string, resource: NotificationEmailJobInput['resource']) => Promise<unknown>) {
  return Job({
    name, input: inputSchema, maxAttempts: 5, timeoutMs: 60_000, manualRetry: false,
    async run({ input, ctx }) {
      const definition = registry.queued(input.type, input.owner)
      if (!definition)
        throw new JobError('The original notification owner is unavailable.', { retryable: false, code: 'NOTIFICATION_OWNER_UNAVAILABLE' })
      const adapter = registry.channel(input.channel)
      if (!adapter || !definition.channels.includes(adapter.id) || !definition.validate(input.data))
        throw new JobError('Notification channel unavailable.', { retryable: false, code: 'CHANNEL_INVALID' })
      const { recipientId, data, type, deliveryId } = input
      const resource = input.resource as NotificationEmailJobInput['resource']
      const identity = { deliveryId, channel: adapter.id }
      const consent = async () => (await storage.preferences(recipientId)).some(item =>
        item.category === definition.category && item.channel === adapter.id && item.enabled)
      if (!await eligible(recipientId, definition.category, resource) || !await consent())
        return { state: await submitChannel(deliveries, identity) }
      let destination: string | undefined
      try {
        const target = await adapter.resolve(recipientId)
        if (target?.verified === true && typeof target.destination === 'string' && target.destination.trim() &&
            (adapter.id !== 'sms' || /^\+[1-9]\d{6,14}$/.test(target.destination)) && adapter.validate(target.destination) === true)
          destination = target.destination
      } catch {
        throw new JobError('Notification destination unavailable.', { retryable: false, code: 'CHANNEL_RESOLUTION_FAILED' })
      }
      if (!destination || !await consent()) return { state: await submitChannel(deliveries, identity) }
      const verified = destination
      ctx.signal.throwIfAborted()
      return { state: await submitChannel(deliveries, identity, attempt =>
        adapter.send({ ...attempt, type, destination: verified, data, resource, signal: ctx.signal })) }
    },
  })
}
