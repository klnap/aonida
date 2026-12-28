import { channelJobName } from './channel-delivery.js'
import type { DeliveryAttempt, DeliveryIdentity, DeliveryState, DeliveryStore } from './channel-types.js'
import { renderNotificationEmail } from './localized-email.js'
import { z } from 'zod'
import { Job, JobError } from '../jobs/jobs.js'
import type { JsonValue } from 'aonida/models'
import type { DatabaseTransaction } from 'aonida/database'
export { canDeliverCommentEmail } from './inbox-access.js'
import type { NotificationStorage, NotificationEmailDelivery, NotificationEmailEnqueueInput, NotificationEmailJobInput, NotificationEmailRecipient } from './types.js'
import { NotificationRegistry } from './registry.js'

const jobName = 'notifications.email.deliver'
const jobInput = z.object({
  owner: z.string().min(1).optional(),
  recipientId: z.string().min(1).max(128),
  type: z.string().min(1).max(120),
  data: z.record(z.string(), z.unknown()),
  resource: z.unknown().nullable(),
}).strict()

/** Durable, one-recipient-at-a-time email delivery using the application's shared Email Service. */
export function createNotificationEmailJob(registry: NotificationRegistry,
  resolveRecipient: (userId: string, category: string, resource: NotificationEmailJobInput['resource']) => Promise<NotificationEmailRecipient | null>,
  deliveries?: DeliveryStore) {
  return Job({
    name: jobName,
    input: jobInput,
    maxAttempts: 5,
    timeoutMs: 60_000,
    async run({ input, app, ctx }) {
      if (!app) throw new JobError('The application email capability is unavailable.', { retryable: true, code: 'EMAIL_UNAVAILABLE' })
      const definition = registry.queued(input.type, input.owner)
      if (!definition)
        throw new JobError('The original notification owner is unavailable.', { retryable: false, code: 'NOTIFICATION_OWNER_UNAVAILABLE' })
      if (!definition.channels.includes('email') || !definition.email || !definition.validate(input.data)) {
        throw new JobError('The notification email definition is unavailable or invalid.', { retryable: false, code: 'NOTIFICATION_EMAIL_INVALID' })
      }
      const resource = input.resource as NotificationEmailJobInput['resource']
      const recipient = await resolveRecipient(input.recipientId, definition.category, resource)
      const deliveryKey = ctx?.idempotencyKey && await idempotencyIdentity(input.recipientId, ctx.idempotencyKey)
      const identity = deliveryKey ? { channel: 'email' as const, deliveryId: deliveryKey.slice('notification-email:'.length) } : undefined
      if (!recipient || !recipient.emailEnabled) {
        if (deliveries && identity) await submitChannel(deliveries, identity)
        return { accepted: true, skipped: true }
      }
      if (!/^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/.test(recipient.email) || recipient.email.length > 320) {
        throw new JobError('The active notification recipient has an invalid email address.', { retryable: false, code: 'NOTIFICATION_RECIPIENT_INVALID' })
      }
      let rendered
      try {
        rendered = await renderNotificationEmail(input.type, registry.email(input.type, recipient.locale) ?? definition.email, {
          data: input.data, resource, ...(recipient.locale && { locale: recipient.locale }),
          ...(app.email.branding === undefined ? {} : { branding: app.email.branding }),
        })
      } catch (error) {
        const message = error instanceof TypeError && error.message.startsWith(input.type + ': ')
          ? error.message : 'The notification email could not be rendered.'
        throw new JobError(message, { retryable: false, code: 'EMAIL_RENDER_FAILED' })
      }
      const { subject, html, text } = rendered
      const send = async () => {
        let result
        try {
          result = await app.email.send({ to: recipient.email, subject, html, text,
            ...(deliveryKey && { deliveryKey }) })
        } catch {
          throw new JobError('Email submission requires reconciliation.', { retryable: false, code: 'EMAIL_OUTCOME_UNKNOWN' })
        }
        const address = recipient.email.toLowerCase()
        return result.outcomes?.find(item => item.address.toLowerCase() === address)?.disposition ??
          (result.rejectedRecipients?.some(item => item.toLowerCase() === address) ? 'terminal' :
            result.disposition ?? (result.accepted ? 'accepted' : 'unknown'))
      }
      const outcome = deliveries && identity ? await submitChannel(deliveries, identity, send) : await send()
      if (outcome === 'delivered') return { accepted: true }
      if (outcome === 'skipped') return { accepted: true, skipped: true }
      if (outcome !== 'accepted') {
        throw new JobError('The email provider did not confirm acceptance.', {
          retryable: outcome === 'retryable', code: outcome === 'unknown' ? 'EMAIL_OUTCOME_UNKNOWN' : 'EMAIL_DELIVERY_FAILED',
        })
      }
      return { accepted: true }
    },
  })
}

/**
 * Creates the transaction-bound enqueue contract consumed by NotificationAPI.
 */
export function createNotificationEmailDelivery(): NotificationEmailDelivery {
  return {
    async enqueue(transaction: DatabaseTransaction, input: NotificationEmailEnqueueInput) {
      if (!transaction.jobs) throw new JobError('Notification email requires durable job storage.', { retryable: false, code: 'QUEUE_NOT_CONFIGURED' })
      if (input.legacyKey && transaction.jobs.getByIdempotencyKey) {
        const previous = await transaction.jobs.getByIdempotencyKey(jobName, await idempotencyIdentity(input.recipientId, input.legacyKey))
        const prior = previous && jobInput.safeParse(previous.input)
        if (prior?.success && prior.data.type === input.type && prior.data.recipientId === input.recipientId) return
      }
      const identity = await idempotencyIdentity(input.recipientId, input.idempotencyKey)
      await transaction.jobs.enqueue({
        id: crypto.randomUUID(),
        name: jobName,
        scheduledAt: new Date().toISOString(),
        maxAttempts: 5,
        input: {
          ...(input.owner && { owner: input.owner }),
          recipientId: input.recipientId,
          type: input.type,
          data: input.data as JsonValue,
          resource: input.resource as JsonValue,
        } as JsonValue,
        idempotencyKey: identity,
      })
    },
  }
}

async function idempotencyIdentity(recipientId: string, key: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${recipientId}\0${key}`)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return `notification-email:${[...digest].map(value => value.toString(16).padStart(2, '0')).join('')}`
}

type Submission = Exclude<DeliveryState, 'delivered'>

/** Commit a one-use attempt before external IO. A lost response remains unknown, even on worker restart. */
async function submitChannel(store: DeliveryStore, identity: DeliveryIdentity,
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
    name: channelJobName,
    input: jobInput.extend({ channel: z.string().min(1).max(127), deliveryId: z.string().regex(/^[a-f0-9]{64}$/) }),
    maxAttempts: 5, timeoutMs: 60_000, manualRetry: false,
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
