import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
const email = 'staff@example.test'
async function join({ anonymous, request, password, deliveries, login }) {
  const { role } = await request(
    'access/roles',
    'POST',
    {
      name: 'Writer',
      permissions: [
        'documents:read',
        'model.categories:read',
        'field.categories.name:read',
        'field.categories.identifier:read',
        'field.categories.slug:read',
        'schema:read',
      ],
    },
    201,
  )
  await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
  const accepted = await anonymous(
    '/api/invitations/accept',
    'POST',
    { token: deliveries[0].token, password, firstName: 'Editorial', lastName: 'Staff' },
    201,
  )
  expect(accepted).toEqual({ accepted: true })
  const { results: users } = await request('access/users?q=staff')
  expect(users).toHaveLength(1)
  return { target: users[0], member: await login(email, true) }
}
test(
  'a stale activation cannot invalidate a current login',
  () =>
    scenario(async (f) => {
      const { target, member } = await join(f)
      const owner = await f.dashboard()
      const change = {
        expectedVersion: target.version,
        firstName: 'Revised',
        lastName: 'Staff',
        profile: {},
      }
      const path = 'access/users/' + target.userId
      const { user } = await f.request(path, 'PUT', change)
      expect(user.version).toBe(target.version + 1)
      await expect(
        owner.setUserStatus(user.userId, target.version, 'active'),
      ).rejects.toMatchObject({ status: 409 })
      expect(await account(f.sql, user.userId)).toEqual({
        status: 'active',
        version: user.version,
        sessions: 1,
      })
      expect((await member.getOwnProfile()).firstName).toBe('Revised')
    }),
  60000,
)
test(
  'a successful status change never revives a session, and a fresh login sees only its granted fields',
  () =>
    scenario(async (f) => {
      const { target, member } = await join(f)
      const owner = await f.dashboard()
      const inactive = await owner.setUserStatus(target.userId, target.version, 'inactive')
      expect(inactive.status).toBe('inactive')
      await expect(member.getOwnProfile()).rejects.toMatchObject({ status: 401 })
      // Disabled accounts now fail at login itself, before session issuance.
      const origin = 'http://127.0.0.1:4178'
      const blocked = await f.authentication.handle(
        new Request(origin + '/api/auth/sign-in/email', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ email, password: f.password }),
        }),
        '127.0.0.1',
      )
      expect(blocked.status).toBe(401)
      expect(await blocked.json()).toEqual({ code: 'INVALID_CREDENTIALS' })
      expect(blocked.headers.has('set-cookie')).toBe(false)
      expect((await account(f.sql, target.userId)).sessions).toBe(0)
      const active = await owner.setUserStatus(target.userId, inactive.version, 'active')
      expect(active.status).toBe('active')
      await expect(member.getOwnProfile()).rejects.toMatchObject({ status: 401 })
      expect(await account(f.sql, target.userId)).toEqual({
        status: 'active',
        version: target.version + 2,
        sessions: 0,
      })
      const fresh = await f.login(email)
      const { model } = await fresh('models/categories')
      expect(model.fields.map((field) => field.name).sort()).toEqual(['identifier', 'name', 'slug'])
    }),
  60000,
)
test(
  'a refused update of the protected administrator leaves existing logins usable',
  () =>
    scenario(async ({ dashboard, sql }) => {
      const owner = await dashboard()
      const second = await dashboard()
      const profile = await owner.getOwnProfile()
      const before = await account(sql, profile.userId)
      await expect(
        owner.setUserStatus(profile.userId, profile.version, 'active'),
      ).rejects.toMatchObject({ status: 400 })
      expect(await account(sql, profile.userId)).toEqual(before)
      const current = await second.getOwnProfile()
      expect(current.userId).toBe(profile.userId)
      expect(current.version).toBe(profile.version)
    }),
  60000,
)
test(
  'a failed attempt to reactivate an account must retain its inactive status',
  () =>
    scenario(async (f) => {
      const { target, member } = await join(f)
      const admin = await f.dashboard()
      const version = target.version + 1
      await f.sql.unsafe(
        `CREATE FUNCTION public.reject_session_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test cleanup failure'; END; $$`,
      )
      await f.sql.unsafe(
        `CREATE TRIGGER reject_cleanup BEFORE DELETE ON public.session FOR EACH ROW EXECUTE FUNCTION public.reject_session_cleanup()`,
      )
      try {
        await expect(
          admin.setUserStatus(target.userId, target.version, 'inactive'),
        ).rejects.toMatchObject({ status: 500 })
        expect(await account(f.sql, target.userId)).toEqual({
          status: 'inactive',
          version,
          sessions: 1,
        })
        await expect(member.getOwnProfile()).rejects.toMatchObject({ status: 403 })
        await expect(admin.setUserStatus(target.userId, version, 'active')).rejects.toMatchObject({
          status: 500,
        })
        expect(await account(f.sql, target.userId)).toEqual({
          status: 'inactive',
          version,
          sessions: 1,
        })
      } finally {
        await f.sql.unsafe('DROP TRIGGER reject_cleanup ON public.session')
      }
      const active = await admin.setUserStatus(target.userId, version, 'active')
      expect(active.status).toBe('active')
      await expect(member.getOwnProfile()).rejects.toMatchObject({ status: 401 })
    }),
  60000,
)

async function account(sql, id) {
  const [row] = await sql`SELECT status, version,
    (SELECT count(*)::int FROM public.session WHERE "userId" = ${id}) AS sessions
    FROM public.cms_users WHERE user_id = ${id}`
  return row
}

test(
  'invalid input and denied access preserve the account and both logins',
  () =>
    scenario(async (f) => {
      const { target, member } = await join(f)
      const { userId, version } = target
      const second = await f.login(email, true)
      const admin = await f.dashboard()
      for (const [expected, status] of [
        [0, 'active'],
        [version, 'disabled'],
        [1.5, 'active'],
      ]) {
        await expect(admin.setUserStatus(userId, expected, status)).rejects.toMatchObject({
          status: 400,
        })
      }
      await expect(member.setUserStatus(userId, version, 'active')).rejects.toMatchObject({
        status: 403,
      })
      expect(await account(f.sql, userId)).toEqual({ status: 'active', version, sessions: 2 })
      for (const client of [member, second])
        expect((await client.getOwnProfile()).userId).toBe(userId)
    }),
  60000,
)

test(
  'competing status changes consume one version and a stale retry preserves the new login',
  () =>
    scenario(async (f) => {
      const {
        target: { userId, version },
        member,
      } = await join(f)
      const a = await f.dashboard(),
        b = await f.dashboard()
      const attempts = await Promise.allSettled(
        [a, b].map((client) => client.setUserStatus(userId, version, 'inactive')),
      )
      expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      expect(attempts.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { status: 409 },
      })
      expect(await account(f.sql, userId)).toEqual({
        status: 'inactive',
        version: version + 1,
        sessions: 0,
      })
      await a.setUserStatus(userId, version + 1, 'active')
      const fresh = await f.login(email, true)
      await expect(b.setUserStatus(userId, version + 1, 'active')).rejects.toMatchObject({
        status: 409,
      })
      expect((await fresh.getOwnProfile()).version).toBe(version + 2)
      await expect(member.getOwnProfile()).rejects.toMatchObject({ status: 401 })
    }),
  60000,
)
