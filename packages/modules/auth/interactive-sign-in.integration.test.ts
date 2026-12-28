import { createHash } from 'node:crypto'
import { createEmailService } from 'aonida/email'
import { createAuthenticationEmailService } from './email.js'
import { signInMethods } from './interactive-sign-in.js'
import { describe, expect, test } from 'vite-plus/test'
import { migrate } from 'aonida/database/postgres'
import { createAuthentication } from './authentication.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const origin = 'https://cms.example.test'

describe('interactive sign-in', () => {
  test('completes one verified method through native session policy and configured prefixes', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      let exchanged: { code: string; redirectURI: string; codeVerifier: string } | undefined
      const method = {
        id: 'fixture-idp', owner: 'fixture', label: 'Fixture Identity', issuer: 'https://id.example.test',
        clientId: 'fixture-client', authorizationEndpoint: 'https://id.example.test/authorize',
        async exchange(input: { code: string; redirectURI: string; codeVerifier: string }) {
          exchanged = input
          return input.code === 'valid-code' ? { issuer: 'https://id.example.test', subject: 'subject-1' } : undefined
        },
        async linkedUserId(subject: string) {
          if (subject !== 'subject-1') return undefined
          const rows = await sql`SELECT id FROM public."user" WHERE email = 'owner@example.test'`
          return rows[0]?.id as string | undefined
        },
      }
      const auth = createAuthentication({ databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true,
        apiPath: '/backend/api', dashboardPath: '/studio', secret: crypto.randomUUID(), logger: () => {}, signInMethods: [method] })
      const email = 'owner@example.test'
      try {
        await auth.provisionSuperAdmin({ name: 'Owner', email, password: crypto.randomUUID() })
        const start = await auth.handle(new Request(origin + '/backend/api/auth/sign-in/interactive', {
          method: 'POST', headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ method: 'fixture-idp' }),
        }), '127.0.0.1')
        expect(start.status).toBe(200)
        const startBody = await start.json() as { url?: string }
        expect(startBody.url).toMatch(/^https:\/\/id\.example\.test\/authorize\?/)
        const authorization = new URL(startBody.url!)
        expect(authorization.searchParams.get('redirect_uri')).toBe(origin + '/backend/api/auth/sign-in/interactive/callback')
        expect(authorization.searchParams.get('code_challenge_method')).toBe('S256')
        const stateCookie = start.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
        expect(stateCookie).not.toBe('')
        const callback = await auth.handle(new Request(origin + '/backend/api/auth/sign-in/interactive/callback?state=' +
          encodeURIComponent(authorization.searchParams.get('state')!) + '&code=valid-code', {
          headers: { cookie: stateCookie!, 'sec-fetch-site': 'same-origin' },
        }), '127.0.0.1')
        expect(callback.status).toBe(303)
        expect(callback.headers.get('location')).toBe(origin + '/studio/')
        expect(callback.headers.getSetCookie().some(value => value.startsWith('__Host-tbd.session_token='))).toBe(true)
        expect(exchanged?.code).toBe('valid-code')
        expect(exchanged?.redirectURI).toBe(origin + '/backend/api/auth/sign-in/interactive/callback')
        expect(createHash('sha256').update(exchanged!.codeVerifier).digest('base64url')).toBe(authorization.searchParams.get('code_challenge'))
        const sessions = await sql`SELECT "userId" FROM public.session`
        expect(sessions).toHaveLength(1)
        const replay = await auth.handle(new Request(origin + '/backend/api/auth/sign-in/interactive/callback?state=' +
          encodeURIComponent(authorization.searchParams.get('state')!) + '&code=valid-code', {
          headers: { cookie: stateCookie!, 'sec-fetch-site': 'same-origin' },
        }), '127.0.0.1')
        expect(replay.status).not.toBe(303)
        expect(await sql`SELECT id FROM public.session`).toHaveLength(1)
      } finally { await auth.close() }
    })
  }, 30_000)

  test('rejects identity evidence without an explicit existing account mapping', async () => {
    await withDatabase(async (url) => {
      await migrate({ url, folder: playgroundMigrations })
      const auth = createAuthentication({ databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true,
        secret: crypto.randomUUID(), logger: () => {}, signInMethods: [{
          id: 'unlinked-idp', owner: 'fixture', label: 'Unlinked Identity', issuer: 'https://id.example.test',
          clientId: 'fixture-client', authorizationEndpoint: 'https://id.example.test/authorize',
          async exchange() { return { issuer: 'https://id.example.test', subject: 'unlinked' } },
          async linkedUserId() { return undefined },
        }] })
      try {
        const start = await auth.handle(new Request(origin + '/api/auth/sign-in/interactive', {
          method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ method: 'unlinked-idp' }),
        }), '127.0.0.1')
        const authorization = new URL((await start.json() as { url: string }).url)
        const stateCookie = start.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
        const callback = await auth.handle(new Request(origin + '/api/auth/sign-in/interactive/callback?state=' +
          encodeURIComponent(authorization.searchParams.get('state')!) + '&code=valid-code', {
          headers: { cookie: stateCookie!, 'sec-fetch-site': 'same-origin' },
        }), '127.0.0.1')
        expect(callback.status).not.toBe(303)
        expect(callback.headers.getSetCookie().some(value => value.includes('session_token='))).toBe(false)
      } finally { await auth.close() }
    })
  }, 30_000)
})

test('binds the required mailbox proof to the linked account and checks issuer before exchange', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    let html = ''
    let exchanges = 0
    const delivery = createEmailService({
      from: 'cms@example.test',
      adapter: { name: 'capture', delivers: true, async send(message) { html = message.html ?? ''; return { accepted: true } } },
    })
    const issuer = 'https://work.example.test'
    let linked: string | undefined
    const method = {
      id: 'work', owner: 'workforce', label: 'Work account', issuer,
      clientId: 'private-client', authorizationEndpoint: issuer + '/authorize',
      async exchange() { exchanges++; return { issuer, subject: 'verified-subject' } },
      async linkedUserId() { return linked },
    }
    expect(() => signInMethods([method, { ...method, owner: 'other' }])).toThrow('workforce and other')
    const config = {
      databaseUrl: url, baseURL: origin, trustedOrigins: [origin], production: true,
      secret: crypto.randomUUID(), logger: () => {}, email: createAuthenticationEmailService(delivery),
      signInMethods: [method, { ...method, id: 'second', issuer: 'https://second.example.test' }],
    }
    const email = 'owner@example.test'
    const auth = createAuthentication({ ...config, requireEmailCode: true, authorizePasswordRecovery: async () => false })
    const ordinary = createAuthentication(config)
    const post = (path: string, body: object, cookie = '', provider = auth) => provider.handle(new Request(origin + '/api/auth/' + path, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), '127.0.0.1')
    const cookieOf = (response: Response) => response.headers.getSetCookie()[0]!.split(';')[0]!
    const start = 'sign-in/interactive'
    const complete = async (response: Response, suffix: string, provider = auth) => {
      const state = new URL((await response.json() as { url: string }).url).searchParams.get('state')
      return provider.handle(new Request(origin + '/api/auth/' + start + '/callback?code=ok&state=' + state + suffix,
        { headers: { cookie: cookieOf(response) } }), '127.0.0.1')
    }
    try {
      await auth.provisionSuperAdmin({ name: 'Owner', email, password: crypto.randomUUID() })
      linked = (await sql`SELECT id FROM public."user"`)[0]!.id as string
      expect(auth.signInMethods[0]).toEqual({ id: 'work', label: 'Work account' })
      for (const suffix of ['', '&iss=wrong', '&iss=' + issuer + '&iss=' + issuer]) {
        expect((await complete(await post(start, { method: 'work' }, '', ordinary), suffix, ordinary)).status).toBe(401)
      }
      expect(exchanges).toBe(0)
      expect((await post(start, { method: 'work' })).status).toBe(401)
      const challenge = cookieOf(await post('email-otp/send-verification-otp', { email, type: 'email-verification' }))
      const otp = />([0-9]{8})</.exec(html)?.[1]
      expect(otp).toBeTruthy()
      const input = { method: 'work', email, otp }
      expect((await post(start, input)).status).toBe(401)
      const attempt = await post(start, input, challenge)
      expect(attempt.status).toBe(200)
      expect((await post(start, input, challenge)).status).toBe(401)
      expect(await sql`SELECT id FROM public.session`).toHaveLength(0)
      const response = await complete(attempt, '&iss=' + issuer)
      expect(response.status).toBe(303)
      expect(exchanges).toBe(1)
      const headers = { cookie: cookieOf(response) }
      const session = new Request(origin + '/api/auth/get-session', { headers })
      expect(await (await ordinary.handle(session, '127.0.0.1')).json()).toBeNull()
      expect(await (await auth.handle(session, '127.0.0.1')).json()).not.toBeNull()
      await auth.revokeUserSessions(linked)
      expect(await (await auth.handle(session, '127.0.0.1')).json()).toBeNull()
    } finally { await auth.close(); await ordinary.close() }
  })
}, 30_000)
