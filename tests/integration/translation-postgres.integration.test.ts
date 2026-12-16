import { getEventListeners } from 'node:events'
import { createAppServices, actorOperationContext } from 'aonida/internal'
import { expect, test } from 'vite-plus/test'
import { createTableRowId, deterministicTranslationProvider, table } from 'aonida'
import type { OperationContext, TranslationProvider } from 'aonida/internal'
import { createAdminAPI } from '../../packages/aonida/src/api/admin-api.js'
import type { AdminAuthentication } from '../../packages/modules/auth/authentication.js'
import { postgres, migrate } from 'aonida/database/postgres'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

test('translation authorizes both locale snapshots and reviews selected structures without saving', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    await sql`ALTER TABLE categories_locales ADD COLUMN specs jsonb, ADD COLUMN body jsonb, ADD COLUMN details_subtitle text`
    await sql`ALTER TABLE categories_locales_published ADD COLUMN specs jsonb, ADD COLUMN body jsonb, ADD COLUMN details_subtitle text`
    for (const id of ['translator', 'translation-owner']) {
      await sql`INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES (${id}, ${id}, ${`${id}@example.test`}, true)`
      await sql`INSERT INTO auth.cms_users (user_id) VALUES (${id})`
    }
    await sql`INSERT INTO auth.cms_administrators (user_id, origin) VALUES ('translation-owner', 'first-administrator')`
    const deterministic = deterministicTranslationProvider()
    const requests: string[][] = []
    let duringCall: (() => Promise<void>) | undefined
    const provider: TranslationProvider = {
      dataBoundary: 'local',
      async translate(request) {
        requests.push(request.units.map(unit => unit.text))
        await duringCall?.()
        return deterministic.translate(request)
      },
    }
    const runtime = await createAppServices({
      models: [{ id: 'categories', publishing: true, localization: 'field', access: {
        read: ({ user, locale }) => Boolean(locale && user?.permissions.includes(`read:${locale}`)) && { identifier: { eq: 'shared' } },
        update: ({ user, locale }) => Boolean(locale && user?.permissions.includes(`write:${locale}`)),
      }, fields: [
        { name: 'identifier', type: 'text', localized: false },
        { name: 'name', type: 'text', localized: true },
        { name: 'details', type: 'group', localized: true, fields: [{ name: 'subtitle', type: 'text' }] },
        { name: 'specs', ...table({ localized: true, columns: [{ name: 'label', type: 'text', label: 'Label' }, { name: 'quantity', type: 'number', label: 'Quantity' }] }) },
        { name: 'body', type: 'richText', localized: true },
      ] }],
      modules: [{ name: 'translationFixture', permissions: [
        { resource: 'read', action: 'en', id: 'read:en', label: 'Read English', group: 'fixture' },
        { resource: 'read', action: 'pl', id: 'read:pl', label: 'Read Polish', group: 'fixture' },
        { resource: 'write', action: 'pl', id: 'write:pl', label: 'Write Polish', group: 'fixture' },
      ] }],
      providers: { translation: provider },
      database: postgres({ url, maxConnections: 2 }),
    })
    const context = (...permissions: string[]): OperationContext => ({
      actor: { type: 'user', id: 'user:translator' },
      authorization: { superAdmin: false, permissions, roles: [] },
    })
    const owner: OperationContext = { actor: { type: 'user', id: 'user:owner' }, authorization: { superAdmin: true, permissions: [], roles: [] } }
    try {
      expect(runtime.translation.status().available).toBe(true)
      expect(requests).toEqual([])
      const row = createTableRowId()
      const document = await runtime.api.create({ model: 'categories', locale: 'en', context: owner, data: {
        name: 'Name', identifier: 'shared', details: { subtitle: 'Subtitle' },
        specs: { rows: [{ id: row, cells: { label: 'Label', quantity: 42 } }] },
        body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }] },
      } })
      const target = { model: 'categories', id: document.id, sourceLocale: 'en', targetLocale: 'pl' }
      const allowed = context('read:en', 'read:pl', 'write:pl')
      for (const grants of [['read:pl', 'write:pl'], ['read:en', 'write:pl'], ['read:en', 'read:pl']]) {
        await expect(runtime.translation.translateDocument({ ...target, context: context(...grants) })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      }
      const hidden = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Hidden', identifier: 'private' }, context: owner })
      await expect(runtime.translation.translateDocument({ ...target, id: hidden.id, context: allowed })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect(requests).toEqual([])

      const suggestion = await runtime.translation.translateDocument({ ...target, context: allowed, fields: ['details', 'specs', 'body'] })
      expect(suggestion).toMatchObject({
        version: document.version, targetExists: false,
        values: {
          details: { subtitle: '[pl] Subtitle' },
          specs: { rows: [{ id: row, cells: { label: '[pl] Label', quantity: 42 } }] },
          body: { content: [{ content: [{ text: '[pl] Body' }] }] },
        },
      })
      expect(Object.keys(suggestion.values).sort()).toEqual(['body', 'details', 'specs'])
      expect(requests.flat().sort()).toEqual(['Body', 'Label', 'Subtitle'])
      expect(await runtime.api.findById({ model: 'categories', id: document.id, locale: 'pl', stage: 'draft', context: allowed })).toBeNull()
      if (suggestion.version === undefined) throw new Error('Missing translation source version')
      const saved = await runtime.api.createLocale({ model: 'categories', id: document.id, locale: 'pl', data: suggestion.values, expectedVersion: suggestion.version, context: owner })
      expect(saved).toMatchObject({ identifier: 'shared', specs: suggestion.values.specs })
      const review = await runtime.translation.translateField({ ...target, context: allowed, field: 'body', overwrite: true })
      expect(review.fields[0]?.current).toEqual(saved.body)

      const permissions = ['translation:generate', 'documents:read', 'documents:write', 'model.categories:read',
        'model.categories:update', 'read:en', 'read:pl', 'write:pl', 'field.categories.details:read', 'field.categories.details:write']
      const actorId = 'translation-owner'
      const role = await runtime.accessManagement.createRole({ name: 'Selected translation', permissions, actorId })
      await runtime.accessManagement.assignRoles({ userId: 'translator', roleIds: [role.id], actorId })
      const authentication: Pick<AdminAuthentication, 'actor' | 'sessionIdentity'> = {
        actor: async () => ({ status: 'forbidden' }),
        sessionIdentity: async () => ({ status: 'ok', user: { id: 'translator', name: 'Translator', email: 'translator@example.test' }, setCookies: [] }),
      }
      const app = createAdminAPI(runtime, { authentication: authentication as AdminAuthentication, allowLocalMutations: true,
        runRequest: (actor, source, work) => actor
          ? runtime.execution.run({ actor, context: actorOperationContext(actor, source) }, () => work(actor))
          : Promise.reject(new Error('Fixture request has no authenticated actor.')) })
      const translate = (field: string) => app.request(`http://localhost/api/admin/management/v1/models/categories/documents/${document.id}/translation/field`, {
        method: 'POST', headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ field, sourceLocale: 'en', targetLocale: 'pl', overwrite: true }),
      })
      const providerCalls = requests.length
      expect((await translate('details')).status).toBe(403)
      expect(requests).toHaveLength(providerCalls)
      await runtime.accessManagement.updateRole({ id: role.id, name: role.name, expectedVersion: role.version,
        permissions: [...permissions, 'field.categories.details.subtitle:read', 'field.categories.details.subtitle:write'], actorId })
      const selected = await translate('details')
      expect(selected.status).toBe(200)
      expect(await selected.json()).toMatchObject({ suggestion: { values: { details: { subtitle: '[pl] Subtitle' } } } })
      expect((await translate('body')).status).toBe(403)

      const savedVersion = saved.version
      if (savedVersion === undefined) throw new Error('Missing saved document version')
      duringCall = async () => {
        await runtime.api.update({ model: 'categories', id: document.id, scope: 'shared', data: { identifier: 'newly-private' }, expectedVersion: savedVersion, context: owner })
      }
      await expect(runtime.translation.translateField({ ...target, context: allowed, field: 'name' })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    } finally { await runtime.close() }
  })
}, 25_000)

test('translation requires opt-in before using an external or undeclared provider', async () => {
  for (const provider of [{ ...deterministicTranslationProvider(), dataBoundary: 'external' as const }, { translate: deterministicTranslationProvider().translate }]) {
    await expect(createAppServices({ models: [], providers: { translation: provider } })).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    const runtime = await createAppServices({ models: [], providers: { translation: provider }, translation: { allowExternalContent: true } })
    try { expect(runtime.translation.status().available).toBe(true) }
    finally { await runtime.close() }
  }
})

test('translation releases cancellation listeners across failure, timeout and recovery', async () => {
  await withDatabase(async url => {
    await migrate({ url, folder: playgroundMigrations })
    const caller = new AbortController()
    const signals: AbortSignal[] = []
    const provider: TranslationProvider = {
      dataBoundary: 'local',
      translate(request) {
        signals.push(request.signal)
        switch (signals.length) {
          case 1: throw new Error('private provider details')
          case 2: return Promise.resolve({ units: [] })
          case 3: return new Promise<never>(() => {})
          case 4: return deterministicTranslationProvider().translate(request)
          default:
            caller.abort()
            throw new Error('synchronous provider failure after cancellation')
        }
      },
    }
    const runtime = await createAppServices({
      models: [{ id: 'categories', publishing: true, localization: 'field', fields: [
        { name: 'identifier', type: 'text', localized: false }, { name: 'name', type: 'text', localized: true },
      ] }],
      translation: { timeoutMs: 200 }, providers: { translation: provider }, database: postgres({ url }),
    })
    try {
      const context: OperationContext = { actor: { type: 'user', id: 'user:owner' }, authorization: { superAdmin: true, permissions: [], roles: [] } }
      const { id } = await runtime.api.create({ model: 'categories', locale: 'en', context, data: { name: 'Name', identifier: 'probe' } })
      const translate = () => runtime.translation.translateField({
        model: 'categories', id, field: 'name', sourceLocale: 'en', targetLocale: 'pl', context, signal: caller.signal,
      })
      for (const reason of ['provider failed', 'invalid result', 'did not respond']) {
        await expect(translate()).rejects.toMatchObject({ code: 'TRANSLATION_FAILED', message: expect.stringContaining(reason) })
        expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0)
      }
      // The third deadline also passes the deadlines of both earlier calls.
      expect(signals.map(signal => signal.aborted)).toEqual([false, false, true])
      await expect(translate()).resolves.toMatchObject({ values: { name: '[pl] Name' } })
      expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0)
      await expect(translate()).rejects.toThrow('cancelled. The provider may still process the request.')
      expect(signals).toHaveLength(5)
      expect(signals[4]!.aborted).toBe(true)
      expect(await runtime.api.findById({ model: 'categories', id, locale: 'pl', stage: 'draft', context })).toBeNull()
    } finally { await runtime.close() }
  })
}, 25_000)
