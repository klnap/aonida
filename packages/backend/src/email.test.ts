import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { consoleEmailAdapter, createEmailService } from './email.js'
import { createRuntime } from './internal-runtime.js'
import type { LogEntry } from './logging.js'

describe('native Email Service', () => {
  test('console adapter reports that it did not deliver and logs safe metadata only', async () => {
    const entries: LogEntry[] = []
    const email = createEmailService({ adapter: consoleEmailAdapter(entry => entries.push(entry)), from: 'cms@example.test' })
    const result = await email.send({ to: 'user@example.test', subject: 'Reset your password', text: 'SECRET_RESET_TOKEN' })
    expect(email.deliveryAvailable).toBe(false)
    expect(result.accepted).toBe(false)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ event: 'delivery.skipped', to: 'user@example.test', subject: 'Reset your password' })
    expect(JSON.stringify(entries)).not.toContain('SECRET_RESET_TOKEN')
  })

  test('console adapter never logs transactional secrets or message bodies', async () => {
    const entries: LogEntry[] = []
    const email = createEmailService({ adapter: consoleEmailAdapter(entry => entries.push(entry)), from: 'cms@example.test' })
    const result = await email.sendTemplate({ kind: 'email-otp', to: 'user@example.test', data: { otp: '739164', expiresInMinutes: 5 } })
    expect(result.accepted).toBe(false)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ event: 'delivery.skipped', to: 'user@example.test', subject: 'Your sign-in code' })
    expect(JSON.stringify(entries)).not.toContain('739164')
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

  test('renders accessible HTML and plain text with brand, translated copy, and a consumer override', async () => {
    let captured: import('./email.js').EmailMessage | undefined
    const email = createEmailService({
      from: 'cms@example.test',
      brandName: 'Example <CMS>',
      logoUrl: 'https://example.test/logo.png',
      defaultLocale: 'pl',
      translations: { pl: { 'password-recovery': { title: 'Zresetuj hasło', action: 'Resetuj' } } },
      adapter: { name: 'capture', delivers: true, async send(message) { captured = message; return { accepted: true } } },
    })
    await email.sendTemplate({ kind: 'password-recovery', to: 'user@example.test', data: { url: 'https://example.test/reset?token=secret', expiresAt: '2026-12-15T12:00:00.000Z' } })
    expect(captured?.subject).toBe('Reset your password')
    expect(captured?.text).toContain('ZRESETUJ HASŁO')
    expect(captured?.html).toContain('Example &lt;CMS&gt;')
    expect(captured?.html).toContain('lang="pl"')
    expect(captured?.html).toContain('alt="Example &lt;CMS&gt;"')

    const overridden = createEmailService({
      from: 'cms@example.test',
      templates: { invitation: ({ locale, data }) => createElement('main', null, `Custom ${locale}: ${data.url}`) },
      adapter: { name: 'capture', delivers: true, async send(message) { captured = message; return { accepted: true } } },
    })
    await overridden.sendTemplate({ kind: 'invitation', to: 'user@example.test', data: { url: 'https://example.test/invite' } })
    expect(captured?.subject).toBe('You are invited to aonida.')
    expect(captured?.html).toContain('<main>Custom en: https://example.test/invite</main>')
    expect(captured?.text).toContain('Custom en: https://example.test/invite')
  })

  test('exposes an independent consumer adapter through the public runtime', async () => {
    let subject = ''
    const runtime = await createRuntime({
      models: [],
      email: { adapter: { name: 'consumer', delivers: true, async send(message) { subject = message.subject; return { accepted: true } } }, from: 'cms@example.test' },
    })
    try {
      const result = await runtime.email.send({ to: 'user@example.test', subject: 'Module message', text: 'Independent of Better Auth.' })
      expect(result.accepted).toBe(true)
      expect(subject).toBe('Module message')
    } finally { await runtime.close() }
  })
})
