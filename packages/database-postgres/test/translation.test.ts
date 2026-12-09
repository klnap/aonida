import { expect, test } from 'bun:test'
import { createRuntime, createTableRowId, deterministicTranslationProvider, table } from '@aonida/backend'
import type { OperationContext, TranslationProvider } from '@aonida/backend'
import { postgres } from '../src/index.js'
import { migrate } from '../src/migrations.js'
import { playgroundMigrations, withDatabase } from './support.js'

test('translation authorizes both locale snapshots and reviews selected structures without saving', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    await sql`ALTER TABLE categories_locales ADD COLUMN specs jsonb, ADD COLUMN body jsonb, ADD COLUMN details_subtitle text`
    await sql`ALTER TABLE categories_locales_published ADD COLUMN specs jsonb, ADD COLUMN body jsonb, ADD COLUMN details_subtitle text`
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
    const runtime = await createRuntime({
      models: [{ id: 'categories', publishing: true, localization: 'field', access: {
        read: ({ user, locale }) => Boolean(locale && user?.permissions.includes(`read:${locale}`)) && { identifier: { eq: 'shared' } },
        update: ({ user, locale }) => Boolean(locale && user?.permissions.includes(`write:${locale}`)),
      }, fields: [
        { name: 'identifier', type: 'text', localized: false },
        { name: 'name', type: 'text', localized: true },
        { name: 'details', type: 'group', localized: true, fields: [{ name: 'subtitle', type: 'text' }] },
        table({ name: 'specs', localized: true, columns: [{ name: 'label', type: 'text', label: 'Label' }, { name: 'quantity', type: 'number', label: 'Quantity' }] }),
        { name: 'body', type: 'richText', localized: true },
      ] }],
      translation: { provider },
      database: postgres({ url, maxConnections: 2 }),
    })
    const context = (...permissions: string[]): OperationContext => ({
      actor: { type: 'user', id: 'user:translator' },
      authorization: { owner: false, permissions, roles: [] },
    })
    const owner: OperationContext = { actor: { type: 'user', id: 'user:owner' }, authorization: { owner: true, permissions: [], roles: [] } }
    try {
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
      const saved = await runtime.api.createLocale({ model: 'categories', id: document.id, locale: 'pl', data: suggestion.values, expectedVersion: suggestion.version, context: owner })
      expect(saved).toMatchObject({ identifier: 'shared', specs: suggestion.values.specs })
      const review = await runtime.translation.translateField({ ...target, context: allowed, field: 'body', overwrite: true })
      expect(review.fields[0]?.current).toEqual(saved.body)

      duringCall = async () => {
        await runtime.api.update({ model: 'categories', id: document.id, scope: 'shared', data: { identifier: 'newly-private' }, expectedVersion: saved.version, context: owner })
      }
      await expect(runtime.translation.translateField({ ...target, context: allowed, field: 'name' })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    } finally { await runtime.close() }
  })
}, 25_000)

test('translation requires opt-in before using an external or undeclared provider', async () => {
  for (const provider of [{ ...deterministicTranslationProvider(), dataBoundary: 'external' as const }, { translate: deterministicTranslationProvider().translate }]) {
    await expect(createRuntime({ models: [], translation: { provider } })).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    const runtime = await createRuntime({ models: [], translation: { provider, allowExternalContent: true } })
    try { expect(runtime.translation.status().available).toBe(true) }
    finally { await runtime.close() }
  }
})
