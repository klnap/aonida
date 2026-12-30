import { createHash } from 'node:crypto'
import { createPasswordCodec } from './password.js'
import { hashPassword } from '../../../tooling/testing/legacy-password.js'
import { describe, expect, test } from 'vite-plus/test'
import { createElement } from 'react'
import { migrate } from 'aonida/database/postgres'
import { consoleEmailAdapter, createEmailService } from 'aonida/email'
import type { LogEntry } from 'aonida/logging'
import { createAuthentication } from './authentication.js'
import { createAuthenticationEmailService } from './email.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const request = (path: string) => new Request(`http://127.0.0.1:4178/api/auth${path}`, {
  method: 'POST', headers: { origin: 'http://127.0.0.1:4178', 'content-type': 'application/json' }, body: '{}',
})

describe('Authentication Email Service integration', () => {
  test('authentication owns safe transactional email rendering, translations, and overrides', async () => {
    let captured: import('aonida/email').EmailMessage | undefined
    const delivery = createEmailService({
      from: 'cms@example.test',
      adapter: { name: 'capture', delivers: true, async send(message) { captured = message; return { accepted: true } } },
    })
    const email = createAuthenticationEmailService(delivery, {
      brandName: 'Example <Application>', logoUrl: 'https://example.test/logo.png', defaultLocale: 'pl',
      translations: { pl: { 'password-recovery': { title: 'Zresetuj hasło', action: 'Resetuj' } } },
    })
    await email.sendTemplate({ kind: 'password-recovery', to: 'user@example.test', data: { url: 'https://example.test/reset?token=secret', expiresAt: '2026-12-15T12:00:00.000Z' } })
    expect(captured?.subject).toBe('Reset your password')
    expect(captured?.text).toContain('ZRESETUJ HASŁO')
    expect(captured?.html).toContain('Example &lt;Application&gt;')
    expect(captured?.html).toContain('lang="pl"')
    expect(captured?.html).toContain('alt="Example &lt;Application&gt;"')

    const overridden = createAuthenticationEmailService(delivery, {
      templates: { invitation: ({ locale, data }) => createElement('main', null, `Custom ${locale}: ${data.url}`) },
    })
    await overridden.sendTemplate({ kind: 'invitation', to: 'user@example.test', data: { url: 'https://example.test/invite' } })
    expect(captured?.subject).toBe('You are invited to aonida.')
    expect(captured?.html).toContain('<main>Custom en: https://example.test/invite</main>')
    expect(captured?.text).toContain('Custom en: https://example.test/invite')
  })

  test('app branding styles shared transactional layouts without changing trusted links or OTP data', async () => {
    let captured: import('aonida/email').EmailMessage | undefined
    const delivery = createEmailService({
      from: 'cms@example.test',
      branding: { name: 'Łąka Studio', logoUrl: 'https://example.test/brand.png', theme: {
        backgroundColor: '#f0f4f8', foregroundColor: '#202124', accentColor: '#143d59',
        button: { backgroundColor: '#143d59', foregroundColor: '#ffffff', borderRadius: 4 },
      } },
      adapter: { name: 'capture', delivers: true, async send(message) { captured = message; return { accepted: true } } },
    })
    const email = createAuthenticationEmailService(delivery)
    const trustedUrl = 'https://example.test/recover?token=trusted-secret&continue=%2Faccount'
    await email.sendTemplate({ kind: 'password-recovery', to: 'user@example.test', data: { url: trustedUrl } })
    expect(captured?.html).toContain('Łąka Studio')
    expect(captured?.html).toContain('background-color:#f0f4f8')
    expect(captured?.html).toContain('border-radius:4px')
    expect(captured?.html).toContain(trustedUrl.replaceAll('&', '&amp;'))
    expect(captured?.text).toContain(trustedUrl)
    expect(captured?.text).toContain('Łąka Studio')

    await email.sendTemplate({ kind: 'email-otp', to: 'user@example.test', data: { otp: '000042', expiresInMinutes: 9 } })
    expect(captured?.html).toContain('000042')
    expect(captured?.text).toContain('000042')
    expect(captured?.text).toContain('9 minutes')
  })

  test('console adapter never logs transactional secrets or message bodies', async () => {
    const entries: LogEntry[] = []
    const delivery = createEmailService({ adapter: consoleEmailAdapter(entry => entries.push(entry)), from: 'cms@example.test' })
    const email = createAuthenticationEmailService(delivery)
    const result = await email.sendTemplate({ kind: 'email-otp', to: 'user@example.test', data: { otp: '739164', expiresInMinutes: 5 } })
    expect(result.accepted).toBe(false)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toEqual({ level: 'info', component: 'email', event: 'delivery.skipped', recipients: 1 })
    expect(JSON.stringify(entries)).not.toContain('user@example.test')
    expect(JSON.stringify(entries)).not.toContain('Your sign-in code')
    expect(JSON.stringify(entries)).not.toContain('739164')
  })

  test('invitation links use the configured application origin and dashboard path', async () => {
    let captured: import('aonida/email').EmailMessage | undefined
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
      await migrate({ url, folder: playgroundMigrations })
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
        const credentials = await sql.unsafe(`SELECT identifier FROM public."verification" WHERE identifier = $1 OR identifier LIKE 'reset-password:%'`, [`sign-in-otp-${address}`]) as { identifier: string }[]
        expect(credentials.some(row => row.identifier === `sign-in-otp-${address}`)).toBe(false)
        expect(credentials.some(row => row.identifier.startsWith('reset-password:'))).toBe(false)
        expect(await sql`SELECT id FROM public.verification WHERE identifier LIKE 'mailbox:%' OR identifier LIKE 'recovery:%'`).toHaveLength(0)
        expect(JSON.stringify(events)).not.toContain('provider credential must stay private')
      } finally { await auth.close() }
    })
  }, 30_000)
})

test('production sessions and recovery use host cookies and body-only reset credentials', async () => {
  await withDatabase(async (url) => {
    await migrate({ url, folder: playgroundMigrations })
    const origin = 'https://cms.example.test'
    let html = ''
    const delivery = createEmailService({
      from: 'cms@example.test',
      adapter: { name: 'capture', delivers: true, async send(message) { html = message.html ?? ''; return { accepted: true } } },
    })
    const auth = createAuthentication({
      databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true,
      secret: crypto.randomUUID(), logger: () => {}, email: createAuthenticationEmailService(delivery), emailOtp: true,
    })
    const post = (path: string, body: object, cookie = '') => auth.handle(new Request(origin + '/api/auth/' + path, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), '127.0.0.1')
    try {
      const email = 'editor@example.test'
      const password = crypto.randomUUID()
      await auth.provisionSuperAdmin({ name: 'Editor', email, password })
      const login = await post('sign-in/email', { email, password })
      expect(login.status).toBe(200)
      const session = login.headers.getSetCookie().find(value => value.startsWith('__Host-tbd.session_token='))
      expect(Boolean(session)).toBe(true)
      for (const attr of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) expect(session!.split('; ')).toContain(attr)
      expect(/domain=/i.test(session!)).toBe(false)
      const cookie = session!.split(';')[0]!
      const actor = () => auth.actor(new Request(origin, { headers: { cookie } }))
      expect((await actor()).status).toBe('ok')
      const second = await post('sign-in/email', { email, password })
      const listed = await auth.handle(new Request(origin + '/api/auth/list-sessions', { headers: { cookie, origin } }), '127.0.0.1')
      expect(listed.status).toBe(200)
      expect((await listed.json()).length).toBe(2)
      const tokenToRevoke = (await second.json()).token as string
      expect(Boolean(tokenToRevoke)).toBe(true)
      for (const path of ['revoke-session', 'revoke-other-sessions', 'revoke-sessions']) {
        expect((await post(path, { token: tokenToRevoke }, cookie)).status).toBe(403)
      }
      const secondCookie = second.headers.getSetCookie()[0]!.split(';')[0]!
      const other = () => auth.actor(new Request(origin, { headers: { cookie: secondCookie } }))
      expect((await post('revoke-session', { token: tokenToRevoke, currentPassword: crypto.randomUUID() }, cookie)).status).toBe(400)
      expect((await other()).status).toBe('ok')
      expect((await post('revoke-session', { token: tokenToRevoke, currentPassword: password }, cookie)).status).toBe(200)
      expect((await other()).status).not.toBe('ok')
      const third = await post('sign-in/email', { email, password })
      const thirdCookie = third.headers.getSetCookie()[0]!.split(';')[0]!
      const thirdActor = () => auth.actor(new Request(origin, { headers: { cookie: thirdCookie } }))
      expect((await thirdActor()).status).toBe('ok')
      expect((await post('revoke-other-sessions', { currentPassword: password }, cookie)).status).toBe(200)
      expect((await actor()).status).toBe('ok')
      expect((await thirdActor()).status).not.toBe('ok')
      // First proof of an unverified address replaces unproven account access.
      const sent = await post('email-otp/send-verification-otp', { email, type: 'sign-in' })
      expect(sent.status).toBe(200)
      const challenge = sent.headers.getSetCookie()[0]!.split(';')[0]!
      const otp = />([0-9]{8})</.exec(html)?.[1]
      expect(Boolean(otp)).toBe(true)
      expect((await post('sign-in/email-otp', { email, otp })).status).toBe(401)
      const attempts = await Promise.all([1, 2].map(() => post('sign-in/email-otp', { email, otp }, challenge)))
      expect(attempts.map(response => response.status).sort()).toEqual([200, 400])
      const verified = attempts.find(response => response.ok)!
      expect(verified.status).toBe(200)
      const otpCookie = verified.headers.getSetCookie()[0]!.split(';')[0]!
      const verifiedActor = () => auth.actor(new Request(origin, { headers: { cookie: otpCookie } }))
      expect((await verifiedActor()).status).toBe('ok')
      expect((await actor()).status).not.toBe('ok')
      expect((await post('sign-in/email', { email, password })).status).toBe(401)
      expect((await post('request-password-reset', { email })).status).toBe(200)
      const href = /href="([^"]*\/reset-password[^"]*)"/.exec(html)?.[1]
      expect(Boolean(href)).toBe(true)
      const link = new URL(href!)
      expect(link.search).toBe('')
      const token = new URLSearchParams(link.hash.slice(1)).get('token')
      expect(Boolean(token)).toBe(true)
      const newPassword = crypto.randomUUID()
      expect((await post('reset-password?token=invalid', { newPassword })).status).toBe(400)
      const confirmations = await Promise.all([1, 2].map(() => post('reset-password', { token, newPassword })))
      expect(confirmations.map(response => response.status).sort()).toEqual([200, 400])
      expect((await verifiedActor()).status).not.toBe('ok')
      const recovered = await post('sign-in/email', { email, password: newPassword })
      expect(recovered.status).toBe(200)
      const recoveredCookie = recovered.headers.getSetCookie()[0]!.split(';')[0]!
      expect((await post('revoke-sessions', { currentPassword: newPassword }, recoveredCookie)).status).toBe(200)
      expect((await auth.actor(new Request(origin, { headers: { cookie: recoveredCookie } }))).status).not.toBe('ok')
    } finally { await auth.close() }
  })
}, 30_000)

test('password enrollment, change and recovery share the local screen while legacy hashes still verify', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const origin = 'https://editor.example.test'
    const blocked = crypto.randomUUID()
    const additional = crypto.randomUUID()
    const email = 'account@example.test'
    let html = ''
    const delivery = createEmailService({
      from: 'cms@example.test',
      adapter: { name: 'capture', delivers: true, async send(message) { html = message.html ?? ''; return { accepted: true } } },
    })
    const auth = createAuthentication({
      databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true,
      secret: crypto.randomUUID(), logger: () => {}, email: createAuthenticationEmailService(delivery),
      legacyPasswordUntil: new Date(Date.now() + 600_000).toISOString(),
      blockedPasswordSha256: [blocked, additional].map(value => createHash('sha256').update(value).digest('hex')),
    })
    const post = (path: string, body: object, cookie = '') => auth.handle(new Request(origin + '/api/auth/' + path, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), '127.0.0.1')
    try {
      for (const password of [blocked, additional, 'AONIDA-' + crypto.randomUUID(), 'Editor-' + crypto.randomUUID()]) {
        await expect(auth.provisionSuperAdmin({ name: 'Account', email, password })).rejects.toThrow('Choose a different password')
        await expect(auth.establishInvitedAccount({ firstName: 'First', lastName: 'Last', email, password })).rejects.toThrow('Choose a different password')
      }
      const password = 'Ａ' + crypto.randomUUID()
      const normalized = password.normalize('NFKC')
      await auth.provisionSuperAdmin({ name: 'Account', email, password })
      await expect(auth.operatorResetPassword(email, blocked)).rejects.toThrow('Choose a different password')
      expect((await post('sign-in/email', { email, password: normalized })).status).toBe(401)
      const signed = await post('sign-in/email', { email, password })
      expect(signed.status).toBe(200)
      const cookie = signed.headers.getSetCookie()[0]!.split(';')[0]!
      expect((await post('change-password', { currentPassword: password, newPassword: blocked }, cookie)).status).toBe(400)
      expect((await post('request-password-reset', { email })).status).toBe(200)
      const token = /reset-password#token=([\w-]+)/.exec(html)?.[1]
      expect(Boolean(token)).toBe(true)
      const rejected = await post('reset-password', { token, newPassword: blocked })
      expect(rejected.status).toBe(400)
      expect((await rejected.json()).code).toBe('PASSWORD_BLOCKED')
      const next = crypto.randomUUID()
      expect((await post('reset-password', { token, newPassword: next })).status).toBe(200)
      const legacy = await hashPassword(password)
      await sql.unsafe('UPDATE public.account SET password = $1 WHERE "providerId" = $2', [legacy, 'credential'])
      const old = await post('sign-in/email', { email, password: normalized })
      expect(old.status).toBe(200)
      const oldCookie = old.headers.getSetCookie()[0]!.split(';')[0]!
      expect((await post('change-password', { currentPassword: normalized, newPassword: password }, oldCookie)).status).toBe(200)
      expect((await post('sign-in/email', { email, password: normalized })).status).toBe(401)
      expect((await post('sign-in/email', { email, password })).status).toBe(200)
    } finally { await auth.close() }
  })
}, 30_000)

test('combined policy requires both factors before issuing a session and preserves credential ownership', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const origin = 'https://cms.example.test'
    let html = ''
    const delivery = createEmailService({
      from: 'cms@example.test',
      adapter: { name: 'capture', delivers: true, async send(message) { html = message.html ?? ''; return { accepted: true } } },
    })
    const config = {
      databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true,
      secret: crypto.randomUUID(), logger: () => {}, email: createAuthenticationEmailService(delivery),
    }
    expect(() => createAuthentication({ ...config, requireEmailCode: true })).toThrow('authorizePasswordRecovery')
    let approvedId: string | undefined
    const auth = createAuthentication({ ...config, requireEmailCode: true, authorizePasswordRecovery: async account => {
      if (approvedId === 'unavailable') throw new Error('private proofing error')
      const approved = account.userId === approvedId && account.email === email
      approvedId = undefined
      return approved
    } })
    const email = 'owner@example.test'
    const password = crypto.randomUUID()
    const post = (path: string, body: object, code = '', cookie = '') => auth.handle(new Request(origin + '/api/auth/' + path, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json', 'x-aonida-login-code': code }, body: JSON.stringify(body),
    }), '127.0.0.1')
    try {
      await auth.provisionSuperAdmin({ name: 'Owner', email, password })
      expect(auth.recoveryEnabled).toBe(false)
      expect(auth.otpEnabled).toBe(false)
      expect((await post('request-password-reset', { email })).status).toBe(404)
      expect((await post('sign-in/email-otp', { email })).status).toBe(404)
      expect((await post('sign-in/email', { email, password })).status).toBe(401)
      expect((await sql.unsafe('select id from public.session')).length).toBe(0)
      const send = () => post('email-otp/send-verification-otp', { email, type: 'email-verification' })
      const first = await send()
      const previous = first.headers.getSetCookie()[0]!.split(';')[0]!
      const sent = await send()
      expect(sent.status).toBe(200)
      const header = sent.headers.getSetCookie()[0]!
      for (const attr of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=300']) expect(header.split('; ')).toContain(attr)
      const challenge = header.split(';')[0]!
      expect(challenge).not.toBe(previous)
      expect(html).not.toContain(challenge.split('=')[1]!)
      const code = />([0-9]{8})</.exec(html)?.[1]
      expect(Boolean(code)).toBe(true)
      const login = (binding: string) => post('sign-in/email', { email, password }, code, binding)
      expect((await login('')).status).toBe(401)
      expect((await login(previous)).ok).toBe(false)
      expect(await sql.unsafe('select id from public.session')).toHaveLength(0)
      const attempts = await Promise.all([login(challenge), login(challenge)])
      expect(attempts.map(response => response.status).sort()).toEqual([200, 400])
      const result = attempts.find(response => response.ok)!
      const cookie = result.headers.getSetCookie().find(item => item.startsWith('__Host-tbd.session_token='))!.split(';')[0]!
      expect((await auth.actor(new Request(origin, { headers: { cookie } }))).status).toBe('ok')
      expect(await sql.unsafe('select id from public.session')).toHaveLength(1)
      const replacement = crypto.randomUUID()
      await expect(auth.operatorResetPassword(email, replacement)).rejects.toThrow('identity proof')
      expect((await auth.actor(new Request(origin, { headers: { cookie } }))).status).toBe('ok')
      approvedId = 'different-account'
      await expect(auth.operatorResetPassword(email, replacement)).rejects.toThrow('identity proof')
      approvedId = 'unavailable'
      await expect(auth.operatorResetPassword(email, replacement)).rejects.toThrow('identity proof')
      expect((await post('revoke-sessions', { currentPassword: password }, '', cookie)).status).toBe(200)
      approvedId = String((await sql.unsafe('select id from public."user"'))[0]!.id)
      await auth.operatorResetPassword(email, replacement)
      await expect(auth.operatorResetPassword(email, password)).rejects.toThrow('identity proof')
      expect(await sql.unsafe('select id from public.session')).toHaveLength(0)
    } finally { await auth.close() }
  })
}, 30_000)

test('only explicit activity renews a live human session and rotation preserves its absolute deadline', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const origin = 'https://cms.example.test'
    const auth = createAuthentication({
      databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true,
      resolveUserAccess: async () => ({ status: 'active', superAdmin: true, permissions: [], roles: [] }),
      secret: crypto.randomUUID(), logger: () => {},
    })
    const email = 'session@example.test'
    const password = crypto.randomUUID()
    const replacement = crypto.randomUUID()
    let cookie = ''
    const post = (path: string, body: unknown) => auth.handle(new Request(origin + '/api/auth/' + path, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), '127.0.0.1')
    const sessionCookie = (response: Response) => response.headers.getSetCookie().find(value => value.startsWith('__Host-tbd.session_token='))!.split(';')[0]!
    const read = (activity = false, site = 'same-origin') => auth.handle(new Request(origin + '/api/auth/get-session', {
      headers: { cookie, 'sec-fetch-site': site, ...(activity ? { 'x-aonida-activity': '1' } : {}) },
    }), '127.0.0.1').then(response => response.json())
    const request = () => new Request(origin, { headers: { cookie } })
    const clocks = async () => (await sql.unsafe(`SELECT extract(epoch from ("expiresAt" - now()))::int AS remaining,
      extract(epoch from ("expiresAt" - "createdAt"))::int AS lifetime FROM public.session`))[0]!
    try {
      await auth.provisionSuperAdmin({ name: 'Owner', email, password })
      cookie = sessionCookie(await post('sign-in/email', { email, password }))
      expect((await clocks()).remaining).toBeGreaterThan(3590)
      expect((await clocks()).remaining).toBeLessThanOrEqual(3600)
      await sql.unsafe(`UPDATE public.session SET "createdAt" = now() - interval '2 hours',
        "updatedAt" = now() - interval '59 minutes', "expiresAt" = now() + interval '1 minute'`)
      expect(await read()).toBeTruthy()
      expect(await read(true, 'cross-site')).toBeTruthy()
      expect((await auth.actor(request())).status).toBe('ok')
      expect((await clocks()).remaining).toBeLessThanOrEqual(60)
      expect(await read(true)).toBeTruthy()
      expect((await clocks()).remaining).toBeGreaterThan(3590)
      await sql.unsafe(`UPDATE public.session SET "createdAt" = now() - interval '24 hours 1 second',
        "updatedAt" = now() - interval '59 minutes', "expiresAt" = now() + interval '1 minute'`)
      expect((await auth.actor(request())).status).toBe('unauthenticated')
      expect((await auth.humanActor(request())).status).toBe('unauthenticated')
      expect((await auth.sessionIdentity(request())).status).toBe('unauthenticated')
      expect((await auth.roleActor(request())).status).toBe('unauthenticated')
      expect(await read()).toBeNull()
      expect(await read(true)).toBeNull()
      const replacementCookie = sessionCookie(await post('sign-in/email', { email, password }))
      expect(replacementCookie).not.toBe(cookie)
      cookie = replacementCookie
      await sql.unsafe(`UPDATE public.session SET "createdAt" = now() - interval '23 hours 55 minutes',
        "expiresAt" = now() + interval '2 minutes'`)
      await Promise.all([read(true), read(true), read()])
      expect((await clocks()).lifetime).toBe(86400)
      const old = cookie
      cookie = sessionCookie(await post('change-password', { currentPassword: password, newPassword: replacement, revokeOtherSessions: true }))
      expect(cookie === old).toBe(false)
      expect((await clocks()).lifetime).toBe(86400)
      const actor = await auth.actor(request())
      if (actor.status !== 'ok') throw new Error('Expected authenticated session')
      await sql.unsafe(`UPDATE public.session SET "createdAt" = now() - interval '24 hours', "expiresAt" = now()`)
      expect(await Promise.all([read(true), read(true), read()])).toEqual([null, null, null])
      expect(await auth.currentActor(actor.actor)).toBeUndefined()
      expect((await auth.humanActor(request())).status).toBe('unauthenticated')
      expect((await auth.sessionIdentity(request())).status).toBe('unauthenticated')
      const previous = cookie
      cookie = sessionCookie(await post('sign-in/email', { email, password: replacement }))
      expect(cookie === previous).toBe(false)
      expect((await clocks()).remaining).toBeGreaterThan(3590)
      await sql.unsafe(`UPDATE public.session SET "updatedAt" = now() - interval '61 minutes', "expiresAt" = now() - interval '1 minute'`)
      expect(await read(true)).toBeNull()
      expect((await auth.actor(request())).status).toBe('unauthenticated')
    } finally { await auth.close() }
  })
}, 30_000)

test('activity refresh respects a configured shorter absolute session deadline', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const origin = 'https://cms.example.test'
    const auth = createAuthentication({
      databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true, sessionDays: 0.5,
      secret: crypto.randomUUID(), logger: () => {},
    })
    const email = 'short-session@example.test'
    const password = crypto.randomUUID()
    try {
      await auth.provisionSuperAdmin({ name: 'Owner', email, password })
      const login = await auth.handle(new Request(origin + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
      }), '127.0.0.1')
      expect(login.status).toBe(200)
      const cookie = login.headers.getSetCookie().find(value => value.startsWith('__Host-tbd.session_token='))!.split(';')[0]!
      const read = () => auth.handle(new Request(origin + '/api/auth/get-session', {
        headers: { cookie, 'sec-fetch-site': 'same-origin', 'x-aonida-activity': '1' },
      }), '127.0.0.1')

      await sql.unsafe(`UPDATE public.session SET "createdAt" = now() - interval '11 hours 30 minutes',
        "updatedAt" = now() - interval '59 minutes', "expiresAt" = now() + interval '1 minute'`)
      expect((await read()).status).toBe(200)
      const [session] = await sql.unsafe(`SELECT extract(epoch from ("expiresAt" - now()))::int AS remaining,
        extract(epoch from ("expiresAt" - "createdAt"))::int AS lifetime FROM public.session`)
      expect(session!.remaining).toBeGreaterThan(1700)
      expect(session!.remaining).toBeLessThanOrEqual(1800)
      expect(session!.lifetime).toBe(43_200)

      await sql.unsafe(`UPDATE public.session SET "createdAt" = now() - interval '12 hours 1 second',
        "updatedAt" = now() - interval '59 minutes', "expiresAt" = now() + interval '1 minute'`)
      expect(await (await read()).json()).toBeNull()
    } finally { await auth.close() }
  })
}, 30_000)

test('setup identifies failed project initialization before account creation without disclosing the cause', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const origin = 'https://cms.example.test'
    const auth = createAuthentication({
      databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: false,
      secret: crypto.randomUUID(), logger: () => {},
    })
    const input = { name: 'Owner', email: 'owner@example.test', password: crypto.randomUUID() }
    try {
      await expect(auth.provisionSuperAdmin(input, async () => {
        throw new Error('private database details')
      })).rejects.toMatchObject({
        code: 'UNAVAILABLE',
        message: 'Project initialization failed. Check project settings and model migrations before retrying setup.',
      })
      expect(await sql.unsafe('select id from public."user"')).toHaveLength(0)
      await sql`ALTER TABLE public.cms_administrators ADD CONSTRAINT reject_setup CHECK (false)`
      await expect(auth.provisionSuperAdmin(input)).rejects.toMatchObject({ code: 'UNAVAILABLE' })
      expect(await sql`SELECT id FROM public."user"`).toHaveLength(0)
      expect(await sql`SELECT id FROM public.account`).toHaveLength(0)
      await sql`ALTER TABLE public.cms_administrators DROP CONSTRAINT reject_setup`
      await auth.provisionSuperAdmin(input, async () => {})
      const invite = { email: 'invited@example.test', firstName: 'New', lastName: 'Member', password: crypto.randomUUID() }
      const ids = await Promise.all([auth.establishInvitedAccount(invite), auth.establishInvitedAccount(invite)])
      expect(ids[0]).toBe(ids[1])
      expect(await sql`SELECT id FROM public.account WHERE "userId" = ${ids[0]!}`).toHaveLength(1)
    } finally { await auth.close() }
  })
})

test('two operators share one expiring approval and require fresh proof after interruption', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    // Application-owned proof store. Consumption must be atomic across independent processes.
    await sql.unsafe('create table trial_approval (account text primary key, deadline timestamptz not null)')
    const email = 'owner@example.test'
    const origin = 'https://cms.example.test'
    const secret = crypto.randomUUID()
    let interrupted = false
    const open = () => createAuthentication({
      databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true,
      secret, logger: () => {}, requireEmailCode: true,
      email: createAuthenticationEmailService(createEmailService({
        from: 'cms@example.test',
        adapter: { name: 'capture', delivers: true, async send() { return { accepted: true } } },
      })),
      async authorizePasswordRecovery(account) {
        if (account.email !== email) return false
        const rows = await sql.unsafe('delete from trial_approval where account = $1 and deadline > now() returning account', [account.userId])
        if (interrupted) throw new Error('proof response lost')
        return rows.length === 1
      },
    })
    const first = open()
    const second = open()
    try {
      await first.provisionSuperAdmin({ name: 'Owner', email, password: crypto.randomUUID() })
      await sql.unsafe('insert into trial_approval select id, now() from public."user"')
      const reset = (auth: typeof first) => auth.operatorResetPassword(email, crypto.randomUUID())
      await expect(reset(first)).rejects.toThrow('identity proof')
      await sql.unsafe("update trial_approval set deadline = now() + interval '1 minute'")
      interrupted = true
      await expect(reset(first)).rejects.toThrow('identity proof')
      interrupted = false
      await expect(reset(second)).rejects.toThrow('identity proof')
      await sql.unsafe(`insert into trial_approval select id, now() + interval '1 minute' from public."user"`)
      const results = await Promise.allSettled([reset(first), reset(second)])
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      const denied = results.find(result => result.status === 'rejected')
      expect(denied?.reason.message).toContain('identity proof')
      expect(await sql.unsafe('select account from trial_approval')).toHaveLength(0)
    } finally { await Promise.all([first.close(), second.close()]) }
  })
}, 30_000)

test('operator reset rolls password and challenge retirement back when session deletion fails', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const origin = 'https://cms.example.test'
    const auth = createAuthentication({ databaseUrl: url, baseURL: origin, trustedOrigins: [origin],
      production: true, secret: crypto.randomUUID(), logger: () => {} })
    const email = 'owner@example.test'
    const password = crypto.randomUUID()
    const replacement = crypto.randomUUID()
    const login = (value: string) => auth.handle(new Request(origin + '/api/auth/sign-in/email', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: value }),
    }), '127.0.0.1')
    try {
      await auth.provisionSuperAdmin({ name: 'Owner', email, password })
      expect((await login(password)).status).toBe(200)
      await sql`INSERT INTO public.verification (id,identifier,value,"expiresAt")
        SELECT 'test','reset-password:fixture',id,now()+interval '1 hour' FROM public."user"`
      await sql`CREATE TABLE prevent_session_delete (id text REFERENCES public.session(id))`
      await sql`INSERT INTO prevent_session_delete SELECT id FROM public.session`
      await expect(auth.operatorResetPassword(email, replacement)).rejects.toThrow('could not be confirmed')
      expect(await sql`SELECT id FROM public.verification WHERE id='test'`).toHaveLength(1)
      expect((await login(password)).status).toBe(200)
      await sql`DROP TABLE prevent_session_delete`
      await auth.operatorResetPassword(email, replacement)
      expect(await sql`SELECT id FROM public.session`).toHaveLength(0)
      expect(await sql`SELECT id FROM public.verification WHERE id='test'`).toHaveLength(0)
      expect((await login(password)).status).toBe(401)
      expect((await login(replacement)).status).toBe(200)
    } finally { await auth.close() }
  })
}, 30000)

test('browser handles cannot replace the opaque cookie and concurrent activity updates coalesce', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const origin = 'https://cms.example.test'
    const options = { databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true,
      secret: crypto.randomUUID(), logger: () => {} }
    const first = createAuthentication(options)
    const second = createAuthentication(options)
    const email = 'owner@example.test'
    const password = crypto.randomUUID()
    try {
      await first.provisionSuperAdmin({ name: 'Owner', email, password })
      const signIn = () => first.handle(new Request(origin + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
      }), '127.0.0.1')
      const login = await signIn()
      const cookie = login.headers.getSetCookie()[0]!.split(';')[0]!
      const handle = (await login.json()).token
      const [row] = await sql`SELECT id, token, "userId" FROM public.session`
      expect(handle === row!.id && cookie.includes(handle) === false).toBe(true)
      expect(cookie.includes(String(row!.token))).toBe(false)
      const request = (value: string) => new Request(origin, { headers: { cookie: value } })
      for (const candidate of [handle, row!.token]) {
        expect((await second.sessionIdentity(request('__Host-tbd.session_token=' + candidate))).status).toBe('unauthenticated')
      }
      expect((await second.sessionIdentity(request(cookie))).status).toBe('ok')
      await sql`CREATE TABLE touches (at timestamptz)`
      await sql`UPDATE public.session SET "updatedAt" = now() - interval '20 minutes', "createdAt" = now() - interval '20 minutes', "expiresAt" = now() + interval '40 minutes'`
      await sql`CREATE FUNCTION track_touch() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN INSERT INTO public.touches VALUES (now()); RETURN NEW; END'`
      await sql`CREATE TRIGGER session_touch AFTER UPDATE ON public.session FOR EACH ROW EXECUTE FUNCTION track_touch()`
      const touch = (auth: typeof first) => auth.handle(new Request(origin + '/api/auth/get-session', {
        headers: { cookie, 'sec-fetch-site': 'same-origin', 'x-aonida-activity': '1' },
      }), '127.0.0.1')
      const responses = await Promise.all([touch(first), touch(second), touch(first)])
      expect(responses.map(response => response.status)).toEqual([200, 200, 200])
      expect(await sql`SELECT at FROM touches`).toHaveLength(1)
      const admitted = await first.humanActor(request(cookie))
      if (admitted.status !== 'ok') throw new Error('Expected authenticated session')
      for (const offset of ['-61 minutes', '5 minutes']) {
        await sql`UPDATE public.session SET "createdAt" = now() - interval '2 hours',
          "updatedAt" = now() + ${offset}::interval, "expiresAt" = now() + interval '30 minutes'`
        expect(await (await touch(second)).json()).toBeNull()
        expect(await first.currentActor(admitted.actor)).toBeUndefined()
        expect(await second.listUserSessions(String(row!.userId))).toEqual([])
      }
      await sql`UPDATE public.session SET "updatedAt" = now()`
      expect((await second.sessionIdentity(request(cookie))).status).toBe('ok')
      // Queue logout before renewal on the same row. Wait for the actual lock
      // chain so scheduler timing cannot turn this into two sequential requests.
      let logout!: Promise<Response>
      let renewal!: Promise<Response>
      // Commit the test clock adjustment before taking the barrier. A new tuple
      // version during the wait would let both writers race again on that version.
      await sql`UPDATE public.session SET "updatedAt" = now() - interval '20 minutes',
        "expiresAt" = now() + interval '40 minutes' WHERE id = ${row!.id}`
      await sql.begin(async tx => {
        await tx`SELECT id FROM public.session WHERE id = ${row!.id} FOR UPDATE`
        logout = first.handle(new Request(origin + '/api/auth/sign-out', {
          method: 'POST', headers: { origin, cookie },
        }), '127.0.0.1')
        const deadline = AbortSignal.timeout(8000)
        let blocker
        do {
          deadline.throwIfAborted()
          ;[blocker] = await tx`SELECT pid FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`
        } while (!blocker)
        renewal = touch(second)
        while (!(await tx`SELECT pid FROM pg_stat_activity WHERE ${blocker.pid}::int = ANY(pg_blocking_pids(pid))`).length) {
          deadline.throwIfAborted()
        }
      })
      expect((await logout).status).toBe(200)
      expect(await (await renewal).json()).toBeNull()
      expect(await sql`SELECT id FROM public.session`).toHaveLength(0)
      expect(await sql`SELECT at FROM touches`).toHaveLength(5)
      const other = (await signIn()).headers.getSetCookie()[0]!.split(';')[0]!
      expect((await second.sessionIdentity(request(other))).status).toBe('ok')
      await first.revokeUserSessions(String(row!.userId))
      expect((await second.sessionIdentity(request(other))).status).toBe('unauthenticated')
      expect(await (await touch(second)).json()).toBeNull()
      expect((await second.sessionIdentity(request(cookie))).status).toBe('unauthenticated')
      // The owner lock must fence login against a concurrent password replacement.
      // Let the verification finish, then commit a new credential while admission waits.
      let pending!: Promise<Response>
      const replacement = await createPasswordCodec().hash(crypto.randomUUID())
      await sql.begin(async tx => {
        await tx`SELECT id FROM public."user" WHERE id = ${row!.userId} FOR UPDATE`
        pending = signIn()
        const deadline = AbortSignal.timeout(8000)
        while (!(await tx`SELECT pid FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`).length) {
          deadline.throwIfAborted()
        }
        await tx`UPDATE public.account SET password = ${replacement} WHERE "userId" = ${row!.userId}`
      })
      const stale = await pending
      expect(stale.status).toBe(401)
      expect(stale.headers.has('set-cookie')).toBe(false)
      expect(await sql`SELECT id FROM public.session`).toHaveLength(0)
    } finally { await Promise.all([first.close(), second.close()]) }
  })
}, 30000)

test('retries preserve recovery issuance, while supersession and expiry revoke it', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const origin = 'https://account.example.test'
    const email = 'recovery@example.test'
    const logs: LogEntry[] = []
    const tokens: string[] = []
    const delivery = createEmailService({
      from: 'sender@example.test',
      adapter: { name: 'capture', delivers: true, async send(message) {
        expect(message.to).toBe(email)
        tokens.push(/reset-password#token=([\w-]+)/.exec(message.html ?? '')?.[1] ?? '')
        return tokens.length === 1 ? { accepted: false, disposition: 'retryable' } : { accepted: true }
      } },
    })
    const auth = createAuthentication({
      databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true, dashboardPath: '/control',
      secret: crypto.randomUUID(), logger: entry => logs.push(entry), email: createAuthenticationEmailService(delivery),
    })
    const post = (path: string, body: object) => auth.handle(new Request(origin + '/api/auth/' + path, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), '127.0.0.1')
    try {
      await auth.provisionSuperAdmin({ name: 'Recovery', email, password: crypto.randomUUID() })
      const issue = () => post('request-password-reset', { email })
      const reset = (token: string) => post('reset-password', { token, newPassword: crypto.randomUUID() })
      expect((await issue()).status).toBe(200)
      expect(tokens.length === 2 && !!tokens[0] && tokens[0] === tokens[1]).toBe(true)
      expect(await sql`SELECT id FROM public.verification WHERE identifier LIKE 'recovery:%'`).toHaveLength(1)
      expect((await issue()).status).toBe(200)
      expect(!!tokens[2] && tokens[2] !== tokens[0]).toBe(true)
      expect((await reset(tokens[0]!)).status).toBe(400)
      await sql`UPDATE public.verification SET "expiresAt" = clock_timestamp() - interval '1 minute' WHERE identifier LIKE 'recovery:%'`
      expect((await reset(tokens[2]!)).status).toBe(400)
      expect(tokens.some(token => JSON.stringify(logs).includes(token))).toBe(false)
    } finally { await auth.close() }
  })
}, 30_000)
