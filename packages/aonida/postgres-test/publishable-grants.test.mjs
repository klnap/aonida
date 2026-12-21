import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
const field = { path: 'name', read: true, filter: true, sort: true, search: true }
const grant = {
  model: 'categories',
  operations: ['find', 'count'],
  locales: ['en'],
  fields: [field],
}
const input = {
  name: 'News reader',
  permissions: ['content:read'],
  models: ['categories'],
  locales: ['en'],
  expiresInDays: 7,
  contentGrants: [grant],
}
const issue = { ...input, kind: 'publishable' }
test(
  'publishable grants cannot exceed collection, locale, operation or field capabilities',
  () =>
    scenario(async ({ dashboard }) => {
      const client = await dashboard()
      for (const change of [
        { model: 'unknown' },
        { operations: ['singleton'] },
        { locales: ['pl'] },
        { fields: [{ ...field, path: 'slug' }] },
        { fields: [field, field] },
      ]) {
        await expect(
          client.createCredential({ ...issue, contentGrants: [{ ...grant, ...change }] }),
        ).rejects.toMatchObject({ status: 400 })
      }
      expect(await client.listCredentials()).toEqual([])
    }),
  60000,
)

test(
  'trusted machine identities refresh their scope and lose access on rotation and revocation',
  () =>
    scenario(async ({ dashboard, authentication, sql }) => {
      const client = await dashboard()
      const issued = await client.createCredential(issue)
      const resolve = (secret) =>
        authentication.actor(
          new Request('http://127.0.0.1:4178/api/content/v1/query', {
            headers: { 'x-api-key': secret },
          }),
        )
      const result = await resolve(issued.secret)
      expect(result.status).toBe('ok')
      expect(result.actor).toMatchObject({ kind: 'publishable', access: { content: [grant] } })
      const id = issued.credential.id
      const reduced = {
        ...grant,
        operations: ['find'],
        fields: [{ ...field, filter: false, sort: false, search: false }],
      }
      await client.updateCredential(id, { ...input, contentGrants: [reduced] })
      expect((await authentication.currentActor(result.actor)).access.content).toEqual([reduced])
      const replacement = await client.rotateCredential(id)
      expect(await authentication.currentActor(result.actor)).toBeUndefined()
      expect((await resolve(issued.secret)).status).toBe('unauthenticated')
      const fresh = await resolve(replacement.secret)
      expect(fresh.actor.access.content).toEqual([reduced])
      const records = await client.listCredentials()
      expect(records.some((record) => 'secret' in record)).toBe(false)
      for (const malformed of [
        null,
        {},
        [null, { ...grant, operations: ['delete'] }],
        [{ ...grant, fields: [{ ...field, read: 'yes' }] }],
      ]) {
        const metadata = JSON.stringify({
          kind: 'publishable',
          models: input.models,
          locales: input.locales,
          contentGrants: malformed,
        })
        await sql`UPDATE public.apikey SET metadata=${metadata} WHERE id=${replacement.credential.id}`
        expect((await authentication.currentActor(fresh.actor)).access.content).toEqual([])
      }
      await client.revokeCredential(replacement.credential.id)
      expect(await authentication.currentActor(fresh.actor)).toBeUndefined()
      expect((await resolve(replacement.secret)).status).toBe('unauthenticated')
    }),
  60000,
)

test(
  'credential mutations respect the same lock without blocking independent keys',
  () =>
    scenario(async ({ dashboard, sql }) => {
      const client = await dashboard()
      const { credential } = await client.createCredential(issue)
      const other = await client.createCredential({ ...issue, name: 'Other' })
      const id = credential.id
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 17291))`
        for (const change of [
          () => client.updateCredential(id, { ...input, name: 'Blocked' }),
          () => client.rotateCredential(id),
          () => client.revokeCredential(id),
        ])
          await expect(change()).rejects.toMatchObject({
            status: 409,
            code: 'CONCURRENCY_CONFLICT',
          })
        await client.revokeCredential(other.credential.id)
      })
      const records = await client.listCredentials()
      expect(records).toHaveLength(2)
      expect(records.find((item) => item.id === id)).toEqual(credential)
      expect(records.find((item) => item.id === other.credential.id).status).toBe('revoked')
      await client.updateCredential(id, { ...input, name: 'Unlocked' })
      expect((await client.listCredentials()).find((item) => item.id === id).name).toBe('Unlocked')
    }),
  30000,
)

for (const failure of ['exception', 'skipped update'])
  test(
    'rotation with ' + failure + ' leaves only the original usable and permits retry',
    () =>
      scenario(async ({ dashboard, sql }) => {
        const client = await dashboard()
        const { credential } = await client.createCredential(issue)
        if (failure === 'skipped update')
          await client.updateCredential(credential.id, { ...input, name: 'Skip' })
        const active = () => sql`SELECT id FROM public.apikey WHERE enabled`
        await sql`CREATE FUNCTION public.reject_retirement() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF OLD.name = 'News reader' THEN RAISE EXCEPTION 'private retirement failure'; END IF; RETURN NULL; END $$`
        await sql`CREATE TRIGGER reject_retirement BEFORE UPDATE ON public.apikey
      FOR EACH ROW WHEN (OLD.enabled AND NOT NEW.enabled)
      EXECUTE FUNCTION public.reject_retirement()`
        try {
          await expect(client.rotateCredential(credential.id)).rejects.toMatchObject({
            status: 500,
          })
        } finally {
          await sql`DROP TRIGGER reject_retirement ON public.apikey`
        }
        expect(await active()).toEqual([{ id: credential.id }])
        expect((await client.listCredentials()).map((item) => item.id)).toEqual([credential.id])
        const replacement = await client.rotateCredential(credential.id)
        expect(await active()).toEqual([{ id: replacement.credential.id }])
        await expect(client.rotateCredential(credential.id)).rejects.toMatchObject({ status: 404 })
        await expect(client.updateCredential(credential.id, input)).rejects.toMatchObject({
          status: 404,
        })
        expect(await active()).toEqual([{ id: replacement.credential.id }])
      }),
    30000,
  )
