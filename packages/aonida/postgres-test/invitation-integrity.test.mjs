import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

const email = 'invited@example.test'
const names = { firstName: 'New', lastName: 'Reader' }
function invitation(exercise) {
  return scenario(
    async ({ request, anonymous, deliveries, sql, password, login, services, authentication }) => {
      const { role } = await request(
        'access/roles',
        'POST',
        { name: 'Reader', permissions: ['schema:read'] },
        201,
      )
      const issue = () =>
        request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
      await issue()
      const token = deliveries[0].token
      const accept = (input = {}, status = 201) =>
        anonymous(
          '/api/invitations/accept',
          'POST',
          { token, password, ...names, ...input },
          status,
        )
      const users = () => sql`SELECT id FROM public."user" WHERE email=${email}`
      const pending = () => services.accessManagement.inspectInvitation(token)
      await exercise({
        accept,
        users,
        pending,
        sql,
        token,
        password,
        role,
        login,
        services,
        authentication,
        issue,
        deliveries,
      })
    },
  )
}

for (const [field, value] of [
  ['firstName', 'A\nB'],
  ['lastName', 'A\rB'],
  ['firstName', '  '],
  ['lastName', '\t'],
]) {
  test(
    'invalid ' +
      field +
      ' ' +
      JSON.stringify(value) +
      ' cannot establish a password before invitation acceptance',
    () =>
      invitation(async ({ accept, users, pending, login }) => {
        const before = await pending()
        const rejected = await accept(
          { [field]: value, password: crypto.randomUUID() + 'B7!' },
          400,
        )
        expect(rejected.error.code).toBe('INVALID_OPERATION')
        expect(await users()).toEqual([])
        expect(await pending()).toEqual(before)
        await accept()
        expect(await users()).toHaveLength(1)
        await login(email)
      }),
    30000,
  )
}

test(
  'simultaneous acceptance assigns the invited role exactly once and never grants administrator access',
  () =>
    invitation(async ({ users, sql, token, role, password, services, authentication, pending }) => {
      const establish = () => authentication.establishInvitedAccount({ email, password, ...names })
      const ids = await Promise.all([establish(), establish()])
      expect(ids[0]).toBe(ids[1])
      expect(await users()).toEqual([{ id: ids[0] }])
      const accept = () =>
        services.accessManagement.acceptInvitation({ token, userId: ids[0], ...names })
      const results = await Promise.allSettled([accept(), accept()])
      expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
      expect(results.find((x) => x.status === 'rejected').reason.code).toBe('INVALID_OPERATION')
      expect(await pending()).toBeNull()
      expect(await sql`SELECT role_id FROM public.cms_user_roles WHERE user_id=${ids[0]}`).toEqual([
        { role_id: role.id },
      ])
      expect(
        await sql`SELECT user_id FROM public.cms_administrators WHERE user_id=${ids[0]}`,
      ).toEqual([])
    }),
  30000,
)

test(
  'unavailable account creation exposes no database details and leaves the invitation usable',
  () =>
    invitation(async ({ accept, users, pending, sql, login }) => {
      const before = await pending()
      await sql`ALTER TABLE public."user" ADD CONSTRAINT reject_invitee CHECK (email <> 'invited@example.test') NOT VALID`
      try {
        const response = await accept({}, 503)
        expect(response.error.code).toBe('AUTHENTICATION_UNAVAILABLE')
        expect(JSON.stringify(response)).not.toContain('reject_invitee')
        expect(await users()).toEqual([])
        expect(await pending()).toEqual(before)
      } finally {
        await sql`ALTER TABLE public."user" DROP CONSTRAINT reject_invitee`
      }
      await accept()
      await login(email)
    }),
  30000,
)

test(
  'a superseded invitation cannot create an account or consume the replacement',
  () =>
    invitation(async ({ accept, users, issue, deliveries, login }) => {
      await issue()
      await accept({}, 400)
      expect(await users()).toEqual([])
      await accept({ token: deliveries[1].token })
      expect(await users()).toHaveLength(1)
      await login(email)
    }),
  30000,
)

test(
  'password screening rejects the invitation attempt without creating an identity',
  () =>
    invitation(async ({ accept, users, pending }) => {
      const before = await pending()
      const rejected = await accept({ password: 'aonida-' + crypto.randomUUID() }, 400)
      expect(rejected.error.code).toBe('INVALID_OPERATION')
      expect(await users()).toEqual([])
      expect(await pending()).toEqual(before)
      await accept()
      expect(await users()).toHaveLength(1)
    }),
  30000,
)
