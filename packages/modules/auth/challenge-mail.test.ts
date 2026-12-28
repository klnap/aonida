import { createElement } from 'react'
import { expect, test, vi } from 'vite-plus/test'
import { createEmailService, type EmailMessage } from 'aonida/email'
import { createAuthenticationEmailService, type AuthenticationEmailInput } from './email.js'

const to = 'local@example.test'
const code = { kind: 'email-otp', to, data: { otp: '001027', expiresInMinutes: 5 } } as const
const link = { url: 'https://app.example.test/control/#invitation=fixture', expiresAt: '2032-02-01T10:00:00Z' }

test('localized account mail uses regional, language and English keys without interpolating secrets', async () => {
  const sent: EmailMessage[] = []
  const service = createAuthenticationEmailService(createEmailService({
    from: 'sender@example.test',
    adapter: { name: 'capture', delivers: true, async send(message) { sent.push(message); return { accepted: true } } },
  }), {
    defaultLocale: 'fr-CA',
    translations: {
      fr: { invitation: { action: 'Continuer' }, 'email-otp': { title: 'Code' } },
      'fr-CA': { invitation: { subject: 'Bienvenue' }, 'email-otp': { subject: 'Connexion {{otp}}' } },
    },
  })
  const inputs: AuthenticationEmailInput[] = [
    { kind: 'invitation', to, data: link }, code, { kind: 'password-recovery', to, data: link }, { kind: 'set-password', to, data: link },
  ]
  for (const input of inputs) await service.sendTemplate(input)
  expect(sent.map(item => item.subject.trim())).toEqual(['Bienvenue', 'Connexion', 'Reset your password', 'Set your password'])
  expect(sent[0]?.html).toContain('Continuer')
  expect(sent[1]?.text).toContain(code.data.otp)
  for (const message of sent) {
    expect(message.to).toBe(to)
    expect(message.html).toContain('lang="fr-CA"')
    if (message !== sent[1]) {
      expect(message.html).toContain(link.url)
      expect(message.text).toContain('2032')
    }
  }
})

test.each(['retryable', 'unknown', 'terminal'] as const)('account delivery retries only proven pre-submission failures (%s)', async disposition => {
  const sent: EmailMessage[] = []
  const service = createAuthenticationEmailService(createEmailService({
    from: 'sender@example.test',
    adapter: { name: 'capture', delivers: true, async send(message) {
      sent.push(message)
      return sent.length === 1 ? { accepted: false, disposition } : { accepted: true }
    } },
  }))
  const result = await service.sendTemplate(code)
  expect(result.accepted).toBe(disposition === 'retryable')
  expect(sent).toHaveLength(disposition === 'retryable' ? 2 : 1)
  if (sent.length === 2) expect(sent[0]).toEqual(sent[1])
})

test('custom presentation cannot redirect a trusted invitation or replace its code', async () => {
  let calls = 0
  const service = createAuthenticationEmailService(createEmailService({
    from: 'sender@example.test',
    adapter: { name: 'capture', delivers: true, async send() { calls++; return { accepted: true } } },
  }), { templates: {
    invitation: ({ data }) => createElement('a', { href: 'https://other.example.test' }, data.url),
    'email-otp': () => createElement('span', null, '123456'),
  } })
  await expect(service.sendTemplate({ kind: 'invitation', to, data: link })).rejects.toThrow('issued action')
  await expect(service.sendTemplate(code)).rejects.toThrow('issued action')
  expect(calls).toBe(0)
})

test('a slow submission cannot retry an OTP past its database deadline', async () => {
  const deadline = Date.now() + 30_000
  const clock = vi.spyOn(Date, 'now')
  let attempts = 0
  try {
    const service = createAuthenticationEmailService(createEmailService({
      from: 'sender@example.test',
      adapter: { name: 'capture', delivers: true, async send() {
        attempts++
        clock.mockReturnValue(deadline)
        return { accepted: false, disposition: 'retryable' }
      } },
    }))
    const result = await service.sendTemplate({
      ...code, data: { ...code.data, expiresAt: new Date(deadline).toISOString() },
    })
    expect(result.accepted).toBe(false)
    expect(attempts).toBe(1)
  } finally { clock.mockRestore() }
})
