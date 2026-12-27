import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../src/application/app-services.js'
import { Model, reference, text } from '../src/models/declarations.js'
import { Module } from '../src/models/types.js'
import {
  createRegisteredMigrations,
  migrateRegisteredOwners,
} from '../src/database/postgres/registered-owners.js'
import { migrate, migrationOwnerSchema } from '../src/database/postgres/index.js'
import {
  aonidaRepositoryRoot,
  migrationFolder,
  withDatabase,
} from '../../../tooling/testing/postgres/support.js'

test('disabled and removed module persistence remains intact without runtime registration', async () => {
  const fixture = await migrationFolder(undefined, true)
  const folder = join(fixture.folder, 'persistence-safety')
  await cp(join(aonidaRepositoryRoot, 'packages/create-aonida/starter/migrations'), folder, {
    recursive: true,
  })
  const item = Model({
    name: 'catalogItem',
    localization: 'none',
    schema: {
      title: text({ required: false }),
      related: reference('articles', { required: false, many: true }),
    },
  })
  const archive = Module({
    name: 'archive',
    migrations: 'owners/archive',
    models: [item],
    extensions: [
      { model: 'articles', fields: { legacyReference: text({ unique: true }) } },
    ],
  })
  const active = {
    models: [Model({ name: 'articles', allowExtensions: ['archive'], localization: 'none', schema: { title: text({ required: false }) } })],
    modules: [archive],
  }
  const activeSchema = compileAppSchema(active)
  try {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      expect(await createRegisteredMigrations(activeSchema, { url, folder })).toHaveLength(2)
      await migrate({ url, folder })
      await migrateRegisteredOwners(activeSchema, { url, folder })
      const owner = migrationOwnerSchema('module:archive')
      await sql.unsafe(
        `INSERT INTO "${owner}".catalog_item (id,title) VALUES ('catalogItem_keep','Preserved')`,
      )
      await sql.unsafe(
        `INSERT INTO "${owner}".catalog_item_related_relations (source_id,target_id,position) VALUES ('catalogItem_keep','articles_keep',0)`,
      )
      await sql`INSERT INTO public.articles (id, legacy_reference) VALUES ('articles_keep', 'old-module-value')`

      const disabled = compileAppSchema({ ...active, modules: [archive({ enabled: false })] })
      expect(disabled.models.map((model) => model.id)).toEqual(['articles'])
      expect(disabled.models[0]!.fields.map((field) => field.name)).toEqual(['title'])
      expect(
        disabled.retainedModels
          ?.find((model) => model.id === 'articles')
          ?.fields.map((field) => field.name),
      ).toEqual(['title', 'legacyReference'])
      expect(await createRegisteredMigrations(disabled, { url, folder })).toEqual([])
      expect(await migrateRegisteredOwners(disabled, { url, folder })).toEqual([])
      expect(await sql.unsafe(`SELECT id,title FROM "${owner}".catalog_item`)).toEqual([
        { id: 'catalogItem_keep', title: 'Preserved' },
      ])
      expect(
        await sql.unsafe(
          `SELECT source_id,target_id FROM "${owner}".catalog_item_related_relations`,
        ),
      ).toEqual([{ source_id: 'catalogItem_keep', target_id: 'articles_keep' }])
      expect(await sql`SELECT id, legacy_reference FROM public.articles`).toEqual([
        { id: 'articles_keep', legacy_reference: 'old-module-value' },
      ])

      // Removing the declaration also leaves its owner namespace and persisted rows untouched.
      const removed = compileAppSchema({ ...active, modules: [] })
      await expect(createRegisteredMigrations(removed, { url, folder })).rejects.toThrow(
        /ownership.*Restore missing module/,
      )
      const unique =
        await sql`SELECT conname FROM pg_constraint WHERE conrelid='public.articles'::regclass
        AND conname='uq_articles_legacy_reference'`
      expect(unique).toHaveLength(1)
      const restored = compileAppSchema({ ...active, modules: [archive()] })
      expect(restored.models.map((model) => model.id)).toContain('catalogItem')
      expect(await createRegisteredMigrations(restored, { url, folder })).toEqual([])
      expect(await migrateRegisteredOwners(restored, { url, folder })).toEqual([])
      expect(await sql.unsafe(`SELECT id FROM "${owner}".catalog_item`)).toEqual([
        { id: 'catalogItem_keep' },
      ])
      expect(
        await sql.unsafe(
          `SELECT source_id,target_id FROM "${owner}".catalog_item_related_relations`,
        ),
      ).toEqual([{ source_id: 'catalogItem_keep', target_id: 'articles_keep' }])
      expect(await sql`SELECT id, legacy_reference FROM public.articles`).toEqual([
        { id: 'articles_keep', legacy_reference: 'old-module-value' },
      ])
    })
  } finally {
    await fixture.dispose()
  }
}, 30000)
