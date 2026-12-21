import { expect, test } from 'vite-plus/test'
import { createAuthentication } from '../../modules/auth/authentication.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const origin = 'http://127.0.0.1:4178'
const identity = (email) => ({ email, name: 'Owner', password: crypto.randomUUID() + 'A9!' })
function provisioning(exercise) {
  return withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const auth = createAuthentication({
      databaseUrl: url,
      baseURL: origin,
      trustedOrigins: [origin],
      production: false,
      logger: () => {},
      secret: crypto.randomUUID(),
    })
    try {
      await exercise(auth, sql)
    } finally {
      await auth.close()
    }
  })
}

test(
  'failed setup and interrupted administrator grants can be retried without retaining the orphan account',
  () =>
    provisioning(async (auth, sql) => {
      const input = identity('owner@example.test')
      const accounts = () => sql`SELECT id FROM public."user" WHERE email=${input.email}`
      await expect(
        auth.provisionSuperAdmin(input, async () => {
          throw new Error('initialization aborted')
        }),
      ).rejects.toMatchObject({ code: 'UNAVAILABLE' })
      expect(await accounts()).toEqual([])
      await sql`ALTER TABLE public.cms_users ADD CONSTRAINT reject_profile CHECK (false) NOT VALID`
      try {
        await expect(auth.provisionSuperAdmin(input)).rejects.toMatchObject({ code: 'UNAVAILABLE' })
      } finally {
        await sql`ALTER TABLE public.cms_users DROP CONSTRAINT reject_profile`
      }
      // Account, credential, grant and profile now share one transaction.
      expect(await accounts()).toEqual([])
      expect(await sql`SELECT id FROM public.account`).toEqual([])
      expect(await auth.hasSuperAdmin()).toBe(false)
      expect(await sql`SELECT user_id FROM public.cms_administrators`).toEqual([])
      await auth.provisionSuperAdmin(identity(' OWNER@example.test '))
      const users = await accounts()
      expect(users).toHaveLength(1)
      expect(users[0].id).toBeTruthy()
      expect(await sql`SELECT user_id FROM public.cms_administrators`).toEqual([
        { user_id: users[0].id },
      ])
      expect(await sql`SELECT "userId" FROM public.account`).toEqual([{ userId: users[0].id }])
      expect(await auth.hasSuperAdmin()).toBe(true)
    }),
  30000,
)

test(
  'competing setup attempts initialize the project only for the winning account',
  () =>
    provisioning(async (auth, sql) => {
      const started = Promise.withResolvers()
      const release = Promise.withResolvers()
      const owners = []
      const first = auth.provisionSuperAdmin(identity('first@example.test'), async () => {
        owners.push('first')
        started.resolve()
        await release.promise
      })
      await started.promise
      const second = auth.provisionSuperAdmin(identity('second@example.test'), async () => {
        owners.push('second')
      })
      release.resolve()
      const outcomes = await Promise.allSettled([first, second])
      expect(outcomes).toMatchObject([
        { status: 'fulfilled' },
        { status: 'rejected', reason: { code: 'ALREADY_PROVISIONED' } },
      ])
      expect(owners).toEqual(['first'])
      expect(await sql`SELECT email FROM public."user"`).toEqual([{ email: 'first@example.test' }])
      expect(await sql`SELECT user_id FROM public.cms_administrators`).toHaveLength(1)
    }),
  30000,
)
