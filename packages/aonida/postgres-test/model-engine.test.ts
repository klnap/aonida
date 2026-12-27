import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { compilePostgresSchema, postgres } from '../src/database/postgres/index.js'
import { diffSchema, migrate } from '../src/database/postgres/migrations.js'
import { Model, Module, FieldType } from 'aonida'
import { text } from 'aonida/fields'
import { createContentHTTPAPI } from '../src/api/content-api.js'
import { generateContentTypes } from '../src/typegen/typegen.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('extract a populated CRM model, then add a package field without changing prior history', async () => {
  const model = 'prospect'
  const prospect = Model({
    name: model,
    allowExtensions: ['zones'],
    content: { public: true },
    schema: {
      title: text({ unique: true, content: { public: true } }),
    },
  })
  const defaults = { model: { localization: false, lifecycle: { revisions: true } } }
  const direct = { defaults, models: [prospect] }
  const crm = Module({ name: 'crm', inheritDefaults: true, models: [prospect] })
  const packaged = { defaults, models: [], modules: [crm] }
  const local = compileAppSchema(direct)
  const reusable = compileAppSchema(packaged)
  expect(reusable.models).toEqual(local.models)
  expect(generateContentTypes(reusable, { cursorAvailable: false })).toBe(
    generateContentTypes(local, { cursorAvailable: false }),
  )
  const field = FieldType({
    type: 'postalZone',
    dataType: 'string',
    referenceFree: true,
    validateValue: (value) =>
      typeof value === 'string' && /^[A-Z]{2}$/.test(value)
        ? undefined
        : { key: 'modules.zones.invalid' },
  })
  const zones = Module({
    name: 'zones',
    modules: { required: ['crm'] },
    fields: [field],
    extensions: [prospect.extend({ schema: { region: { type: field.type, required: false } } })],
  })
  const extended = { ...packaged, modules: [zones, crm] }
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const apply = async (schema: typeof local) => {
      const plan = await diffSchema({ url, schema: compilePostgresSchema(schema) })
      await sql.begin(async (tx) => {
        for (const statement of plan) await tx.unsafe(statement)
      })
    }
    await apply(local)
    const source = await createAppServices({ ...direct, database: postgres({ url }) })
    try {
      const original = await source.api.create({ model, data: { title: 'First' } })
      const key = { model, id: original.id }
      async function publicTitle(runtime: typeof source) {
        const http = createContentHTTPAPI(
          runtime,
          {
            actor: async () => {
              throw new Error('Unexpected credential lookup')
            },
          },
          (actor, source, work) =>
            runtime.execution.run({ context: { source } }, () => work(actor)),
        )
        const response = await http.request('/api/content/v1/query', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ operation: 'findById', ...key, select: { title: true } }),
        })
        expect(response.status).toBe(200)
        return response.json()
      }
      expect(await publicTitle(source)).toEqual({ title: 'First' })
      expect(await diffSchema({ url, schema: compilePostgresSchema(reusable) })).toEqual([])
      const moved = await createAppServices({ ...packaged, database: postgres({ url }) })
      try {
        expect(moved.permissions.get('model.prospect:read')).toEqual(
          source.permissions.get('model.prospect:read'),
        )
        expect(await publicTitle(moved)).toEqual({ title: 'First' })
        expect(await moved.api.findById(key)).toMatchObject({ title: 'First' })
        await moved.api.update({ ...key, expectedVersion: 1, data: { title: 'Second' } })
        expect(await publicTitle(source)).toEqual({ title: 'Second' })
        await expect(moved.api.publish({ ...key, expectedVersion: 2 })).rejects.toMatchObject({
          code: 'PUBLISHING_DISABLED',
        })
      } finally {
        await moved.close()
      }
      await apply(compileAppSchema(extended))
      const app = await createAppServices({ ...extended, database: postgres({ url }) })
      try {
        await expect(
          app.api.update({ ...key, expectedVersion: 2, data: { region: 'invalid' } }),
        ).rejects.toThrow()
        expect(await app.api.findById(key)).toMatchObject({ title: 'Second', version: 2 })
        await app.api.update({ ...key, expectedVersion: 2, data: { region: 'PL' } })
        expect(await app.api.findById(key)).toMatchObject({ title: 'Second', region: 'PL' })
        expect(await source.api.findById(key)).not.toHaveProperty('region')
        await expect(app.api.create({ model, data: { title: 'Second' } })).rejects.toMatchObject({
          code: 'UNIQUE_CONFLICT',
        })
        expect(
          (await sql`SELECT snapshot FROM prospect_revisions WHERE document_id = ${key.id}`).map(
            (row) => row.snapshot.title,
          ),
        ).toContain('First')
      } finally {
        await app.close()
      }
    } finally {
      await source.close()
    }
  })
}, 60000)
