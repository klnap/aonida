import { MikroORM } from '@mikro-orm/postgresql'
import { expect, test } from 'vite-plus/test'
import { createAppServices, compileAppSchema } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { convertInitialTranslations } from '../../modules/content/postgres/revision-migration.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('reconstructs initial translations from retained rows even after the working shared value changes', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const model = 'migration_notes'
    const models = [{ id: model, publishing: true, localization: 'field' as const, fields: [
      { name: 'title', type: 'text' as const, localized: true },
      { name: 'slug', type: 'text' as const, localized: false },
    ] }]
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
    try { await orm.schema.create() } finally { await orm.close() }
    const runtime = await createAppServices({ models, database: postgres({ url }) })
    try {
      const { id } = await runtime.api.create({ model, locale: 'en', data: { title: 'Art', slug: 'first' } })
      await runtime.api.createLocale({ model, id, locale: 'pl', expectedVersion: 1, data: { title: 'Sztuka' } })
      await runtime.api.update({ model, id, locale: 'en', expectedVersion: 2, data: { slug: 'later' } })
      const rows = await sql`SELECT * FROM migration_notes_revisions WHERE document_id = ${id} ORDER BY version, id`
      const batches = [1, 2].map(v => rows.filter(row => row.version === v))
      const history = convertInitialTranslations(schema.models[0]!.model.fields,
        batches as unknown as Parameters<typeof convertInitialTranslations>[1])
      expect(history.map(item => item.snapshot)).toEqual([
        { title: 'Art', slug: 'first' }, { title: 'Sztuka', slug: 'first' },
      ])
      expect((await runtime.api.findById({ model, id, locale: 'pl' }))?.slug).toBe('later')
    } finally { await runtime.close() }
  })
})
