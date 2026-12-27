import { expect, test } from 'vite-plus/test'
import { nativeModules } from '../src/application/native-modules.js'
import { runQuery } from '../src/application/query.js'
import { module } from '../src/application/facades.js'
import { createAppHost } from '../src/application/instance.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { aonidaRepositoryRoot, playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('Auth services preserve browser origin policy, user scope and revocation', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const tables = await sql`SELECT table_name, column_name, is_nullable, data_type FROM information_schema.columns WHERE table_schema = 'public'`
    const declarations = nativeModules.filter(owner => owner.name === 'auth')
      .flatMap(owner => owner.models ?? [])
    expect(new Set(declarations.map(model => model.tableName)).size).toBe(24)
    for (const model of declarations) {
      const fields = model.fields.map(field => ({
        name: field.name, required: field.required === true, type: field.type,
      })).sort((a, b) => a.name.localeCompare(b.name))
      const types = new Map([
        ['text', 'text'], ['timestamp with time zone', 'datetime'], ['boolean', 'checkbox'],
        ['jsonb', 'json'], ['integer', 'integer'], ['bigint', 'bigInteger'], ['bytea', 'bytea'],
      ])
      const columns = tables.filter(row => row.table_name === model.tableName)
        .map(row => ({
          name: String(row.column_name).replace(/_(.)/g, (_, letter: string) => letter.toUpperCase()),
          required: row.is_nullable === 'NO', type: types.get(String(row.data_type)),
        })).sort((a, b) => a.name.localeCompare(b.name))
      expect(fields, model.id).toEqual(columns)
    }
    const origin = 'http://127.0.0.1:4178'
    let failDelivery = false
    const host = await createAppHost({
      models: [], database: { url, migrations: playgroundMigrations },
      providers: { email: {
        name: 'capture', delivers: true, defaultFrom: 'auth@example.test',
        async send() {
          if (failDelivery) throw new Error('Delivery unavailable')
          return { accepted: true }
        },
      } },
      authentication: { baseURL: origin, secret: crypto.randomUUID() },
    }, { root: aonidaRepositoryRoot, production: false })
    try {
      expect('auth' in host.app).toBe(false)
      expect('modules' in host.app).toBe(false)
      expect(nativeModules.map(owner => owner.name)).not.toContain('rbac')
      const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
      const auth = module.get('auth')
      expect(await auth.getUser()).toBeUndefined()
      expect(auth.permissions()).toBeUndefined()
      await expect(auth.inviteUser({ email: 'new@example.test', expiresInDays: 2 }))
        .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(runQuery(() => auth.login(credentials))).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      const response = await auth.login(credentials)
      expect(response.status).toBe(200)
      const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
      const request = new Request(origin, { headers: { cookie, origin } })
      const result = await auth.authenticate(request)
      if (result.status !== 'ok') throw new Error('Expected authenticated session')
      const foreign = new Request(origin, { headers: { cookie, origin: 'https://other.example' } })
      await host.runRequest(result.actor, 'studio', async () => {
        expect((await auth.logout()).status).toBe(403)
      }, undefined, foreign)
      await host.runRequest(result.actor, 'studio', async () => {
        const user = await auth.getUser()
        const session = await auth.getSession()
        expect(auth.permissions()).toContain('documents:read')
        expect(user?.email).toBe(credentials.email)
        expect(session?.userId).toBe(user?.id)
        expect(session).not.toHaveProperty('token')
        const invitation = await auth.inviteUser({ email: 'new@example.test', expiresInDays: 2 })
        expect(invitation.status).toBe('pending')
        expect(invitation).not.toHaveProperty('token')
        failDelivery = true
        await expect(auth.inviteUser({ email: 'failed@example.test', expiresInDays: 2 })).rejects.toThrow()
        expect(await sql`SELECT status FROM cms_invitations WHERE email = 'failed@example.test'`)
          .toEqual([{ status: 'revoked' }])
        expect((await auth.logout()).status).toBe(200)
        expect(await auth.getSession()).toBeUndefined()
      }, undefined, request)
      expect((await auth.authenticate(new Request(request))).status).not.toBe('ok')
    } finally { await host.close() }
  })
})
