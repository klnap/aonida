import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
const origin = 'http://127.0.0.1:4178'

test(
  'trusted actors expire with the specific database session and cannot be reissued from copied data',
  () =>
    scenario(async ({ authentication: auth, password, sql, request }) => {
      const login = await auth.handle(
        new Request(origin + '/api/auth/sign-in/email', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'owner@example.test', password }),
        }),
        '127.0.0.1',
      )
      expect(login.status).toBe(200)
      const cookie = login.headers
        .getSetCookie()
        .map((value) => value.split(';', 1)[0])
        .join('; ')
      const fresh = (extra = {}) =>
        new Request(origin + '/api/admin/bootstrap', { headers: { cookie, ...extra } })
      const current = fresh()
      const result = await auth.humanActor(current)
      expect(result.status).toBe('ok')
      const { actor } = result
      expect(auth.isTrustedActor(actor)).toBe(true)
      const id = auth.sessionId(actor)
      expect(id).toBeTruthy()
      const refreshed = await auth.currentActor(actor)
      expect(auth.sessionId(refreshed)).toBe(id)
      for (const copy of [null, {}, structuredClone(actor)]) {
        expect(auth.isTrustedActor(copy)).toBe(false)
        expect(await auth.currentActor(copy)).toBeUndefined()
        expect(auth.sessionId(copy)).toBeUndefined()
      }
      expect((await auth.sessionIdentity(current)).status).toBe('ok')
      const mixed = fresh({ 'x-api-key': 'invalid' })
      expect((await auth.humanActor(mixed)).status).toBe('unauthenticated')
      expect((await auth.sessionIdentity(mixed)).status).toBe('unauthenticated')
      const sessions = await auth.listUserSessions(actor.id.slice(5))
      expect(sessions).toHaveLength(2)
      expect(sessions.some((entry) => entry.id === id)).toBe(true)
      for (const entry of sessions)
        expect(Object.keys(entry).sort()).toEqual([
          'createdAt',
          'expiresAt',
          'id',
          'ipAddress',
          'userAgent',
        ])
      await sql`UPDATE public.session SET "expiresAt"=now()-interval '1 minute' WHERE id=${id}`
      expect(await auth.currentActor(actor)).toBeUndefined()
      expect(await auth.currentActor(refreshed)).toBeUndefined()
      for (const method of ['actor', 'humanActor', 'sessionIdentity'])
        expect((await auth[method](fresh())).status, method).toBe('unauthenticated')
      await request('/api/admin/bootstrap')
    }),
  60000,
)

test(
  'authentication readiness distinguishes missing tables from a healthy provisioned owner and recovers after migration',
  () =>
    scenario(async ({ authentication: auth, sql }) => {
      const ready = { schema: 'available', superAdmin: 'provisioned' }
      expect(await auth.status()).toEqual(ready)
      expect(await auth.hasSuperAdmin()).toBe(true)
      await sql`ALTER TABLE public.cms_administrators RENAME TO unavailable_administrators`
      try {
        expect(await auth.status()).toEqual({ schema: 'incompatible', superAdmin: 'unknown' })
        await expect(auth.hasSuperAdmin()).rejects.toMatchObject({ code: 'UNAVAILABLE' })
      } finally {
        await sql`ALTER TABLE public.unavailable_administrators RENAME TO cms_administrators`
      }
      expect(await auth.status()).toEqual(ready)
    }),
  60000,
)

test('administrative revocation checks ownership and reports exactly one concurrent deletion', () =>
  scenario(async ({ authentication: auth, owner, dashboard, sql }) => {
    const second = await dashboard()
    const sessions = await auth.listUserSessions(owner.id)
    expect(sessions).toHaveLength(2)
    const target = sessions[0].id
    expect(await auth.revokeUserSession(crypto.randomUUID(), target)).toBe(false)
    const revoke = () => auth.revokeUserSession(owner.id, target)
    expect((await Promise.all([revoke(), revoke()])).sort()).toEqual([false, true])
    const [remaining] = await auth.listUserSessions(owner.id)
    await sql`UPDATE public.session SET "createdAt" = now() - interval '25 hours', "expiresAt" = now() + interval '10 minutes' WHERE id = ${remaining.id}`
    expect(await auth.listUserSessions(owner.id)).toEqual([])
    await auth.revokeUserSessions(owner.id)
    expect(await sql`SELECT id FROM public.session WHERE "userId" = ${owner.id}`).toEqual([])
    await expect(second.getOwnProfile()).rejects.toMatchObject({ status: 401 })
  }), 30000)
