import { describe, expect, test } from 'vite-plus/test'
import type { DatabaseTransaction } from 'aonida/database'
import { nativeNotificationTypes } from './builtins.js'
import { createNotificationEmailDelivery, createNotificationEmailJob } from './email-delivery.js'
import { createNotificationAPI, NotificationRegistry } from './registry.js'
import type { NotificationPreference, NotificationStorage, StoredNotificationInput } from './types.js'

type ScopedPreference = NotificationPreference & { readonly recipient: string }
function fixture(preferences: readonly ScopedPreference[] = []) {
  const inserted = new Set<string>()
  const records: StoredNotificationInput[] = []
  const enqueued: Array<{ name: string; input: unknown; options: unknown }> = []
  const storage: NotificationStorage = {
    async create(input) {
      const key = `${input.recipientId}:${input.idempotencyKey}`
      if (inserted.has(key)) return 'duplicate'
      inserted.add(key); records.push(input); return 'created'
    },
    async preferences(recipientId) { return preferences.filter(item => item.category === 'collaboration.mentions' && item.recipient === recipientId) },
    async list() { throw new Error('unused') }, async linkedResources() { return [] }, async setRead() { return 0 },
    async markAllRead() { return 0 }, async savePreferences() {}, async prune() { return 0 },
  }
  const tx = { notifications: storage, jobs: { async enqueue(job: { name: string; input: unknown }) {
    enqueued.push({ name: job.name, input: job.input, options: job }); return {} as never
  } } } as unknown as DatabaseTransaction
  const emailDelivery = createNotificationEmailDelivery()
  const api = createNotificationAPI(new NotificationRegistry(nativeNotificationTypes), storage, async run => run(tx), emailDelivery)
  return { api, tx, records, enqueued }
}

const send = { type: 'comment.mentioned', recipients: ['user:alice', 'user:bob'], data: {}, idempotencyKey: 'comment-mention-1' }

describe('notification email delivery', () => {
  test('does not advertise email when host composition has no durable delivery worker', () => {
    const registry = new NotificationRegistry(nativeNotificationTypes)
    expect(registry.describe().find(item => item.name === 'comment.mentioned')?.channels).toEqual(['inApp'])
  })

  test('only advertises email when durable delivery is composed and keeps preferences recipient-scoped', async () => {
    const scoped = [
      { category: 'collaboration.mentions', channel: 'email', enabled: true, recipient: 'alice' },
      { category: 'collaboration.mentions', channel: 'email', enabled: false, recipient: 'bob' },
    ] as const satisfies readonly ScopedPreference[]
    const { api, records, enqueued } = fixture(scoped)
    expect(api.types.find(item => item.name === 'comment.mentioned')?.channels).toEqual(['inApp', 'email'])

    const result = await api.send(send)
    expect(result).toEqual({ created: 2, duplicates: 0, skipped: 0 })
    expect(records.map(record => record.recipientId)).toEqual(['alice', 'bob'])
    expect(enqueued).toHaveLength(1)
    expect(enqueued[0]).toMatchObject({ name: 'notifications.email.deliver', input: { recipientId: 'alice', type: 'comment.mentioned' } })
  })

  test('does not requeue an email when the in-app idempotency record already exists', async () => {
    const { api, enqueued } = fixture([
      { category: 'collaboration.mentions', channel: 'email', enabled: true, recipient: 'alice' },
      { category: 'collaboration.mentions', channel: 'email', enabled: true, recipient: 'bob' },
    ])
    await api.send(send)
    const second = await api.send(send)
    expect(second.duplicates).toBe(2)
    expect(enqueued).toHaveLength(2)
  })

  test('requires transaction-bound durable job storage when email is enabled', async () => {
    const storage = fixture().tx.notifications!
    const preferencesStorage = {
      ...storage,
      async preferences() { return [{ category: 'collaboration.mentions', channel: 'email', enabled: true }] as const },
    } as NotificationStorage
    const emailApi = createNotificationAPI(new NotificationRegistry(nativeNotificationTypes), preferencesStorage,
      async callback => callback({ notifications: preferencesStorage } as DatabaseTransaction),
      createNotificationEmailDelivery())
    await expect(emailApi.send(send)).rejects.toMatchObject({ code: 'QUEUE_NOT_CONFIGURED' })
  })

  test('job renders the registered React Email template and retries rejected delivery', async () => {
    const registry = new NotificationRegistry(nativeNotificationTypes)
    const resolved: Array<{ userId: string; category: string }> = []
    const job = createNotificationEmailJob(registry, async (userId, category) => {
      resolved.push({ userId, category })
      return { email: `${userId}@example.test`, emailEnabled: true }
    })
    const sent: unknown[] = []
    const app = { email: {
      branding: { name: 'Notifications App', theme: { accentColor: '#143d59' } },
      async send(message: unknown) { sent.push(message); return { accepted: true } },
    } }
    const result = await job.run({
      input: { recipientId: 'alice', type: 'comment.mentioned', data: {}, resource: null },
      app,
      ctx: {
        executionId: 'job-1', attempt: 1, signal: new AbortController().signal,
        idempotencyKey: 'id-1', actor: { type: 'system' }, async reportProgress() {},
      },
    } as never)
    expect(result).toEqual({ accepted: true })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ html: expect.stringContaining('Notifications App'), text: expect.stringContaining('Notifications App') })
    expect(resolved).toEqual([{ userId: 'alice', category: 'collaboration.mentions' }])

    const suppressed = createNotificationEmailJob(registry, async () => ({ email: 'alice@example.test', emailEnabled: false }))
    const skipped = await suppressed.run({
      input: { recipientId: 'alice', type: 'comment.mentioned', data: {}, resource: null },
      app,
      ctx: {
        executionId: 'job-suppressed', attempt: 1, signal: new AbortController().signal,
        idempotencyKey: 'id-suppressed', actor: { type: 'system' }, async reportProgress() {},
      },
    } as never)
    expect(skipped).toEqual({ accepted: true, skipped: true })
    expect(sent).toHaveLength(1)

    const failing = createNotificationEmailJob(registry, async userId => ({ email: `${userId}@example.test`, emailEnabled: true }))
    await expect(failing.run({
      input: { recipientId: 'alice', type: 'comment.mentioned', data: {}, resource: null },
      app: { email: { async send() { return { accepted: false, disposition: 'retryable' } } } },
      ctx: {
        executionId: 'job-2', attempt: 1, signal: new AbortController().signal,
        idempotencyKey: 'id-2', actor: { type: 'system' }, async reportProgress() {},
      },
    } as never)).rejects.toMatchObject({ options: { code: 'EMAIL_DELIVERY_FAILED', retryable: true } })
  })
})

test('retries only proven temporary rejection with a stable key and redacts uncertain failures', async () => {
  const registry = new NotificationRegistry(nativeNotificationTypes)
  const job = createNotificationEmailJob(registry, async () => ({ email: 'recipient@example.test', emailEnabled: true }))
  const keys: string[] = []
  const run = (status: string, attempt = 1) => job.run({
    input: { recipientId: 'user-id', type: 'comment.mentioned', data: {}, resource: null },
    ctx: { idempotencyKey: 'occurrence-1', attempt },
    app: { email: { async send(message: { deliveryKey: string }) {
      keys.push(message.deliveryKey)
      if (status === 'disconnect') throw new Error('PRIVATE_BODY')
      return { accepted: status === 'accepted', disposition: status }
    } } },
  } as never)
  await expect(run('retryable')).rejects.toMatchObject({ options: { retryable: true } })
  await expect(run('accepted', 2)).resolves.toEqual({ accepted: true })
  expect(keys[0]).toMatch(/^notification-email:[a-f0-9]{64}$/)
  expect(keys[0]).toBe(keys[1])
  for (const status of ['terminal', 'unknown', 'disconnect']) {
    await expect(run(status)).rejects.toMatchObject({ options: { retryable: false,
      code: status === 'terminal' ? 'EMAIL_DELIVERY_FAILED' : 'EMAIL_OUTCOME_UNKNOWN' } })
  }
})
