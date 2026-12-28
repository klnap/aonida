import { describe, expect, test } from 'vite-plus/test'
import { consoleEmailAdapter, createEmailService } from './index.js'
import { createAppServices } from '../../execution/internal.js'
import type { LogEntry } from '../../logging.js'

describe('native Email Service', () => {
  test('console adapter reports that it did not deliver and logs safe metadata only', async () => {
    const entries: LogEntry[] = []
    const email = createEmailService({ adapter: consoleEmailAdapter(entry => entries.push(entry)), from: 'cms@example.test' })
    const result = await email.send({ to: 'user@example.test', subject: 'Reset your password', text: 'SECRET_RESET_TOKEN' })
    expect(email.deliveryAvailable).toBe(false)
    expect(result.accepted).toBe(false)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ event: 'delivery.skipped', recipients: 1 })
    expect(JSON.stringify(entries)).not.toMatch(/user@example|Reset your password/)
    expect(JSON.stringify(entries)).not.toContain('SECRET_RESET_TOKEN')
  })

  test('the default adapter can safely accept a message without sender setup while reporting no delivery', async () => {
    const email = createEmailService()
    const result = await email.send({ to: 'user@example.test', subject: 'Local message', text: 'Not delivered.' })
    expect(email.adapterName).toBe('console')
    expect(result.accepted).toBe(false)
  })

  test('validates sender, recipients, subject, and body before calling the adapter', async () => {
    let calls = 0
    const email = createEmailService({ from: 'cms@example.test', adapter: { name: 'test', delivers: true, async send() { calls++; return { accepted: true } } } })
    await expect(email.send({ to: '', subject: 'Hi', text: 'body' })).rejects.toThrow('recipient')
    await expect(email.send({ to: 'a@example.test', subject: 'Hi\nBcc: evil@example.test', text: 'body' })).rejects.toThrow('subject')
    await expect(email.send({ to: 'a@example.test', subject: 'Hi' })).rejects.toThrow('body')
    expect(calls).toBe(0)
  })

  test('normalizes adapter errors without logging exception content', async () => {
    const entries: LogEntry[] = []
    const email = createEmailService({ from: 'cms@example.test', adapter: { name: 'test', delivers: true, async send() { throw new Error('SMTP password=very-secret') } } }, entry => entries.push(entry))
    await expect(email.send({ to: 'a@example.test', subject: 'Hi', text: 'body' })).rejects.toThrow('Email delivery failed.')
    expect(JSON.stringify(entries)).not.toContain('very-secret')
    expect(entries[0]).toMatchObject({ event: 'delivery.failed', code: 'EMAIL_DELIVERY_FAILED' })
  })

  test('exposes an independent consumer adapter through the public runtime', async () => {
    let subject = ''
    const runtime = await createAppServices({
      models: [],
      providers: { email: { adapter: { name: 'consumer', delivers: true, async send(message) { subject = message.subject; return { accepted: true } } }, from: 'cms@example.test' } },
    })
    try {
      const result = await runtime.email.send({ to: 'user@example.test', subject: 'Module message', text: 'Independent of authentication.' })
      expect(result.accepted).toBe(true)
      expect(subject).toBe('Module message')
    } finally { await runtime.close() }
  })
})

test('keeps recipient evidence distinct from acceptance and discards untrusted adapter details', async () => {
  const first = 'first@example.test'
  const second = 'second@example.test'
  const input = { to: [first, second], subject: 'Fixture', text: 'PRIVATE_BODY' }
  const service = createEmailService({ from: 'sender@example.test', adapter: {
    name: 'custom', delivers: true,
    async send() {
      return { accepted: true, acceptedRecipients: [first], rejectedRecipients: [second],
        outcomes: [{ address: second, disposition: 'retryable' as const }], messageId: 'private value\nunsafe', detail: 'PRIVATE_BODY' }
    },
  } })
  expect(await service.send(input)).toEqual({ accepted: true, disposition: 'accepted',
    acceptedRecipients: [first], rejectedRecipients: [second],
    outcomes: [{ address: second, disposition: 'retryable' }, { address: first, disposition: 'accepted' }] })
  const aggregate = createEmailService({ from: 'sender@example.test', adapter: {
    name: 'custom', delivers: true, async send() { return { accepted: true } },
  } })
  expect(await aggregate.send(input)).toEqual({ accepted: true, disposition: 'accepted' })
  await expect(aggregate.send({ ...input, deliveryKey: 'key\r\nheader' })).rejects.toThrow('delivery key')
  await expect(aggregate.send({ ...input, to: first + ',other' })).rejects.toThrow('recipient')
})
