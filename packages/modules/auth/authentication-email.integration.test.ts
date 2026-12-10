import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { readFile } from 'node:fs/promises'
import { consoleEmailAdapter, createEmailService } from '@aonida/runtime'
import type { LogEntry } from '@aonida/runtime'
import { createAuthentication } from './authentication.js'
import { createAuthenticationEmailService } from './email.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const request = (path: string) => new Request(`http://127.0.0.1:4178/api/auth${path}`, {
  method: 'POST', headers: { origin: 'http://127.0.0.1:4178', 'content-type': 'application/json' }, body: '{}',
})

describe('Better Auth Email Service integration', () => {
  test('authentication owns safe transactional email rendering, translations, and overrides', async () => {
    let captured: import('@aonida/runtime').EmailMessage | undefined
    const delivery = createEmailService({
      from: 'cms@example.test',
      adapter: { name: 'capture', delivers: true, async send(message) { captured = message; return { accepted: true } } },
    })
    const email = createAuthenticationEmailService(delivery, {
      brandName: 'Example <CMS>', logoUrl: 'https://example.test/logo.png', defaultLocale: 'pl',
      translations: { pl: { 'password-recovery': { title: 'Zresetuj hasło', action: 'Resetuj' } } },
    })
    await email.sendTemplate({ kind: 'password-recovery', to: 'user@example.test', data: { url: 'https://example.test/reset?token=secret', expiresAt: '2026-12-15T12:00:00.000Z' } })
    expect(captured?.subject).toBe('Reset your password')
    expect(captured?.text).toContain('ZRESETUJ HASŁO')
    expect(captured?.html).toContain('Example &lt;CMS&gt;')
    expect(captured?.html).toContain('lang="pl"')
    expect(captured?.html).toContain('alt="Example &lt;CMS&gt;"')

    const overridden = createAuthenticationEmailService(delivery, {
      templates: { invitation: ({ locale, data }) => createElement('main', null, `Custom ${locale}: ${data.url}`) },
    })
    await overridden.sendTemplate({ kind: 'invitation', to: 'user@example.test', data: { url: 'https://example.test/invite' } })
    expect(captured?.subject).toBe('You are invited to aonida.')
    expect(captured?.html).toContain('<main>Custom en: https://example.test/invite</main>')
    expect(captured?.text).toContain('Custom en: https://example.test/invite')
  })

  test('console adapter never logs transactional secrets or message bodies', async () => {
    const entries: LogEntry[] = []
    const delivery = createEmailService({ adapter: consoleEmailAdapter(entry => entries.push(entry)), from: 'cms@example.test' })
    const email = createAuthenticationEmailService(delivery)
    const result = await email.sendTemplate({ kind: 'email-otp', to: 'user@example.test', data: { otp: '739164', expiresInMinutes: 5 } })
    expect(result.accepted).toBe(false)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ event: 'delivery.skipped', to: 'user@example.test', subject: 'Your sign-in code' })
    expect(JSON.stringify(entries)).not.toContain('739164')
  })

  test('invitation links use the configured application origin and dashboard path', async () => {
    let captured: import('@aonida/runtime').EmailMessage | undefined
    const delivery = createEmailService({
      from: 'cms@example.test',
      adapter: { name: 'capture', delivers: true, async send(message) { captured = message; return { accepted: true } } },
    })
    const auth = createAuthentication({
      databaseUrl: 'postgres://aonida:aonida@127.0.0.1:1/aonida', baseURL: 'https://cms.example.test',
      trustedOrigins: ['https://cms.example.test'], dashboardPath: '/control', production: false, logger: () => {},
      email: createAuthenticationEmailService(delivery),
    })
    try {
      await auth.sendInvitationEmail({ to: 'user@example.test', token: 'invite-token', expiresAt: '2026-12-15T12:00:00.000Z' })
      expect(captured?.subject).toBe('You are invited to aonida.')
      expect(captured?.html).toContain('https://cms.example.test/control/#invitation=invite-token')
    } finally { await auth.close() }
  })

  test('console delivery keeps password recovery and OTP routes disabled', async () => {
    const auth = createAuthentication({
      databaseUrl: 'postgres://aonida:aonida@127.0.0.1:1/aonida', baseURL: 'http://127.0.0.1:4178',
      trustedOrigins: ['http://127.0.0.1:4178'], production: false, logger: () => {},
      email: createAuthenticationEmailService(createEmailService(consoleEmailAdapter())),
    })
    try {
      expect(auth.recoveryEnabled).toBe(false)
      expect(auth.otpEnabled).toBe(false)
      expect((await auth.handle(request('/request-password-reset'), '127.0.0.1')).status).toBe(404)
      expect((await auth.handle(request('/email-otp/send-verification-otp'), '127.0.0.1')).status).toBe(404)
    } finally { await auth.close() }
  })

  test('explicit recovery disablement keeps recovery routes unavailable with a real adapter', async () => {
    const email = createAuthenticationEmailService(createEmailService({ adapter: { name: 'fixture', delivers: true, async send() { return { accepted: true } } } }))
    const auth = createAuthentication({
      databaseUrl: 'postgres://aonida:aonida@127.0.0.1:1/aonida', baseURL: 'http://127.0.0.1:4178',
      trustedOrigins: ['http://127.0.0.1:4178'], production: false, logger: () => {}, email,
      passwordRecovery: false,
    })
    try {
      expect(auth.recoveryEnabled).toBe(false)
      expect((await auth.handle(request('/request-password-reset'), '127.0.0.1')).status).toBe(404)
    } finally { await auth.close() }
  })

  test('delivery failures are logged and invalidate un-delivered OTP and recovery credentials', async () => {
    await withDatabase(async (url, sql) => {
      for (const file of ['0025_authentication.sql', '0026_api_keys.sql']) {
        const source = await readFile(`${playgroundMigrations}/${file}`, 'utf8')
        for (const statement of source.split('--> statement-breakpoint')) if (statement.trim()) await sql.unsafe(statement)
      }
      await sql.unsafe(`CREATE TABLE public.cms_users (
        user_id text PRIMARY KEY REFERENCES auth."user" (id) ON DELETE CASCADE,
        first_name text NOT NULL DEFAULT '', last_name text NOT NULL DEFAULT '',
        status text NOT NULL DEFAULT 'active', profile jsonb NOT NULL DEFAULT '{}'::jsonb,
        version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`)
      const events: LogEntry[] = []
      const email = createAuthenticationEmailService(createEmailService({ adapter: { name: 'failing-provider', delivers: true, async send() { throw new Error('provider credential must stay private') } } }))
      const auth = createAuthentication({
        databaseUrl: url, baseURL: 'http://127.0.0.1:4178', trustedOrigins: ['http://127.0.0.1:4178'],
        production: false, logger: entry => events.push(entry), email, emailOtp: true,
      })
      try {
        expect(auth.otpEnabled).toBe(true)
        const address = `email-failure-${crypto.randomUUID()}@example.test`
        await auth.provisionSuperAdmin({ name: 'Failure Fixture', email: address, password: 'Unique Test Password 2026!' })
        const headers = { origin: 'http://127.0.0.1:4178', 'content-type': 'application/json' }
        await auth.handle(new Request('http://127.0.0.1:4178/api/auth/email-otp/send-verification-otp', {
          method: 'POST', headers, body: JSON.stringify({ email: address, type: 'sign-in' }),
        }), '127.0.0.1')
        await auth.handle(new Request('http://127.0.0.1:4178/api/auth/request-password-reset', {
          method: 'POST', headers, body: JSON.stringify({ email: address }),
        }), '127.0.0.1')

        for (let attempt = 0; attempt < 50 && !events.some(event => event.event === 'otp-email.failed') ; attempt++) await new Promise(resolve => setTimeout(resolve, 20))
        for (let attempt = 0; attempt < 50 && !events.some(event => event.event === 'recovery-email.failed'); attempt++) await new Promise(resolve => setTimeout(resolve, 20))
        expect(events.some(event => event.event === 'otp-email.failed' && event.code === 'OTP_EMAIL_FAILED')).toBe(true)
        expect(events.some(event => event.event === 'recovery-email.failed' && event.code === 'RECOVERY_EMAIL_FAILED')).toBe(true)
        const credentials = await sql.unsafe(`SELECT identifier FROM auth."verification" WHERE identifier = $1 OR identifier LIKE 'reset-password:%'`, [`sign-in-otp-${address}`]) as { identifier: string }[]
        expect(credentials.some(row => row.identifier === `sign-in-otp-${address}`)).toBe(false)
        expect(credentials.some(row => row.identifier.startsWith('reset-password:'))).toBe(false)
        expect(JSON.stringify(events)).not.toContain('provider credential must stay private')
      } finally { await auth.close() }
    })
  }, 30_000)
})
