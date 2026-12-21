import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
const field = { path: 'name', read: true, write: false }
const matrix = { model: 'categories', fields: [field] }
const input = {
  name: 'Category reader',
  permissions: ['documents:read'],
  models: ['categories'],
  locales: ['en'],
  expiresInDays: 7,
  fieldGrants: [matrix],
}
const issue = { ...input, kind: 'secret' }
const publicGrant = {
  model: 'categories',
  operations: ['find'],
  locales: ['en'],
  fields: [{ path: 'name', read: true, filter: false, sort: false, search: false }],
}
const publishable = {
  name: 'Public reader',
  permissions: ['content:read'],
  models: ['categories'],
  locales: ['en'],
  expiresInDays: 7,
  contentGrants: [publicGrant],
}
function check(name, work) {
  test(
    name,
    () =>
      scenario(async ({ dashboard, sql, request }) => {
        const client = await dashboard()
        const state = () =>
          sql`SELECT id,enabled,name,permissions,metadata,"expiresAt" FROM public.apikey ORDER BY id`
        await work({ client, state, request })
      }),
    60000,
  )
}

check(
  'secret field matrices reject ambiguity and out-of-scope paths without mutating existing authority',
  async ({ client, state }) => {
    const { credential } = await client.createCredential(input)
    expect(credential.kind).toBe('secret')
    const before = await state()
    for (const patch of [
      { models: ['missing'] },
      { permissions: ['missing:read'] },
      { permissions: ['content:draft'] },
      { name: '  ' },
      { contentGrants: [publicGrant] },
      { fieldGrants: [matrix, matrix] },
      { fieldGrants: [{ ...matrix, model: 'other' }] },
      { fieldGrants: [{ ...matrix, fields: [field, field] }] },
      { fieldGrants: [{ ...matrix, fields: [{ ...field, path: 'unknown' }] }] },
    ]) {
      await expect(
        client.createCredential({ ...issue, ...patch }).then(() => true),
      ).rejects.toMatchObject({
        status: 400,
      })
      await expect(
        client.updateCredential(credential.id, { ...input, ...patch }),
      ).rejects.toMatchObject({ status: 400 })
      expect(await state()).toEqual(before)
    }
    await expect(
      client.createCredential({ ...issue, fieldGrants: undefined }).then(() => true),
    ).rejects.toMatchObject({ status: 400 })
    expect(await state()).toEqual(before)
  },
)

check(
  'omitting a field matrix preserves it while an explicit empty matrix revokes all field access',
  async ({ client, state }) => {
    const { credential } = await client.createCredential(issue)
    const { fieldGrants, ...rename } = input
    const updated = await client.updateCredential(credential.id, { ...rename, name: 'Renamed' })
    expect(updated.credential).toMatchObject({ name: 'Renamed', fieldGrants })
    const narrowed = await client.updateCredential(credential.id, { ...input, fieldGrants: [] })
    expect(narrowed.credential.fieldGrants).toEqual([])
    const replacement = await client.rotateCredential(credential.id)
    expect(replacement.credential.fieldGrants).toEqual([])
    expect((await state()).filter((row) => row.enabled).map((row) => row.id)).toEqual([
      replacement.credential.id,
    ])
  },
)

check(
  'publishable grants cannot acquire management permissions or secret matrices during edits',
  async ({ client, state }) => {
    const { credential } = await client.createCredential({ ...publishable, kind: 'publishable' })
    const before = await state()
    for (const patch of [
      { permissions: ['documents:read'] },
      { fieldGrants: [] },
      { contentGrants: [] },
      { contentGrants: [publicGrant, publicGrant] },
      { contentGrants: [{ ...publicGrant, locales: ['pl'] }] },
    ]) {
      await expect(
        client.updateCredential(credential.id, { ...publishable, ...patch }),
      ).rejects.toMatchObject({ status: 400 })
      expect(await state()).toEqual(before)
    }
  },
)

check(
  'duplicate canonical locales cannot create or replace a credential scope',
  async ({ client, state }) => {
    const { credential } = await client.createCredential(issue)
    const before = await state()
    const locales = ['en-us', 'en-US']
    await expect(
      client.createCredential({ ...issue, locales }).then(() => true),
    ).rejects.toMatchObject({
      status: 400,
    })
    await expect(
      client.updateCredential(credential.id, { ...input, locales }),
    ).rejects.toMatchObject({ status: 400 })
    expect(await state()).toEqual(before)
  },
)

check(
  'publishable key locale aliases resolve consistently in both scope and model grants',
  async ({ client, request }) => {
    await request('locales', 'POST', { code: 'en-US' }, 201)
    const locales = ['en-us']
    const contentGrants = [{ ...publicGrant, locales }]
    const { credential } = await client.createCredential({
      ...publishable,
      kind: 'publishable',
      locales,
      contentGrants,
    })
    expect(credential).toMatchObject({
      locales: ['en-US'],
      contentGrants: [{ locales: ['en-US'] }],
    })
    const result = await client.updateCredential(credential.id, {
      ...publishable,
      locales: ['en-US'],
      contentGrants,
    })
    expect(result.credential.contentGrants[0].locales).toEqual(['en-US'])
  },
)

check(
  'nested locale aliases are unique even when the credential covers all languages',
  async ({ client, request, state }) => {
    await request('locales', 'POST', { code: 'en-US' }, 201)
    const valid = {
      ...publishable,
      locales: '*',
      contentGrants: [{ ...publicGrant, locales: '*' }],
    }
    const { credential } = await client.createCredential({ ...valid, kind: 'publishable' })
    const before = await state()
    const invalid = { ...valid, contentGrants: [{ ...publicGrant, locales: ['en-us', 'en-US'] }] }
    await expect(client.updateCredential(credential.id, invalid)).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_OPERATION',
    })
    const result = await request('credentials/' + credential.id, 'PATCH', invalid, 400)
    expect(result.error.message).toMatch(/locale.*once/i)
    expect(await state()).toEqual(before)
  },
)
