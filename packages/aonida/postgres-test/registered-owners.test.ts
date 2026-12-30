import { redirectsModule } from '../../modules/redirects/module.js'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { Model, media, reference, text } from '../src/models/declarations.js'
import { Module } from '../src/models/types.js'
import { preparePostgresSearch, backfillPostgresSearch, migrateOwner, postgres, migrate, migrationOwnerSchema, rollbackOwnerMigration } from '../src/database/postgres/index.js'
import { createRegisteredMigrations, migrateRegisteredOwners } from '../src/database/postgres/registered-owners.js'
import { aonidaRepositoryRoot, migrationFolder, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('registered owners isolate document persistence, status and reversible module changes', async () => {
  const fixture = await migrationFolder(undefined, true)
  const folder = fixture.folder
  const migration = 'Migration20261213000000_initial'
  const product = Model({ name: 'product', migrations: 'owners/product', localization: 'none', schema: { title: text({ required: false }) } })
  const settings = Model({ name: 'settings', localization: 'none', schema: { title: text({ required: false }) } })
  const config = { models: [], modules: [Module({ name: 'catalog', migrations: 'owners/catalog', models: [product, settings] })] }
  const schema = compileAppSchema(config)
  try {
    for (const [id, table, columns] of [
      ['catalog', 'settings', 'id text PRIMARY KEY, version integer NOT NULL DEFAULT 1, title text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()'],
      ['product', 'product', 'id text PRIMARY KEY, version integer NOT NULL DEFAULT 1, title text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()'],
    ] as const) {
      const dir = join(folder, 'owners', id, 'orm')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, migration + '.ts'), `import { Migration } from '@mikro-orm/migrations'
        export class Initial extends Migration {
          override up() { this.addSql('CREATE TABLE ${table} (${columns})') }
          override down() { this.addSql('DROP TABLE ${table}') }
        }`)
    }
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      const services = await createAppServices({ ...config, database: postgres({ url, migrations: { folder } }) })
      try {
        const status = () => services.database!.operations!.migrationStatus()
        expect(await status()).toMatchObject({ state: 'pending', pending: 2 })
        expect((await migrateRegisteredOwners(schema, { url, folder })).map(result => result.owner)).toEqual(['model:product', 'module:catalog'])
        expect(await status()).toMatchObject({ state: 'up-to-date' })
        const doc = await services.api.create({ model: 'product', data: { title: 'Blue' } })
        const owner = migrationOwnerSchema('model:product')
        expect(await sql.unsafe(`SELECT id FROM "${owner}".product`)).toEqual([{ id: doc.id }])
        const saved = await services.api.create({ model: 'settings', data: { title: 'Catalog' } })
        const catalog = migrationOwnerSchema('module:catalog')
        expect(await sql.unsafe(`SELECT id FROM "${catalog}".settings`)).toEqual([{ id: saved.id }])
        expect(await migrateRegisteredOwners(compileAppSchema({ models: [] }), { url, folder })).toEqual([])
        expect(await migrateRegisteredOwners(schema, { url, folder })).toEqual([])
        expect((await services.api.find({ model: 'settings' })).results.map(item => item.id)).toEqual([saved.id])
        await rollbackOwnerMigration({ url, folder: join(folder, 'owners/catalog'), owner: 'module:catalog', migration })
        expect(await status()).toMatchObject({ state: 'pending', pending: 1 })
        await migrateRegisteredOwners(schema, { url, folder })
        expect((await services.api.find({ model: 'product' })).results.map(item => item.id)).toEqual([doc.id])
        await sql.unsafe(`ALTER TABLE "${owner}".product RENAME COLUMN title TO previous_title`)
        expect(await status()).toMatchObject({ state: 'incompatible' })
        await sql.unsafe(`ALTER TABLE "${owner}".product RENAME COLUMN previous_title TO title`)
        const moved = compileAppSchema({ models: [Model({ name: 'product', localization: 'none', schema: { title: text({ required: false }) } })] })
        await expect(createRegisteredMigrations(moved, { url, folder })).rejects.toThrow('conflicting owner storage')
        await sql.unsafe('ALTER TABLE public.product RENAME TO displaced_product')
        expect(await status()).toMatchObject({ state: 'incompatible' })
        await expect(migrateRegisteredOwners(schema, { url, folder })).rejects.toThrow('incompatible')
      } finally { await services.close() }
    })
  } finally { await fixture.dispose() }
}, 30000)

test('native Redirects uses the registered owner in and outside transactions and keeps data when disabled', async () => {
  const fixture = await migrationFolder(undefined, true)
  const folder = join(fixture.folder, 'fresh')
  await cp(join(aonidaRepositoryRoot, 'packages/create-aonida/starter/migrations'), folder, { recursive: true })
  const writer = Model({ name: 'writer', localization: 'none', migrations: 'owners/writer', hierarchy: true, orderable: true, schema: { name: text({ required: false }) } })
  const post = Model({ name: 'post', localization: 'none', search: { fields: { title: 'high' } }, schema: { title: text({ required: false }), writer: reference('writer', { required: false }) } })
  const config = { models: [writer], modules: [{ ...redirectsModule(), migrations: 'owners/redirects' },
    Module({ name: 'editorial', migrations: 'owners/editorial', models: [post] })] }
  const schema = compileAppSchema(config)
  try {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder, hierarchy: true })
      const plans = await createRegisteredMigrations(schema, { url, folder, name: 'initial' })
      expect(plans.filter(path => path.includes('/owners/'))).toHaveLength(3)
      await migrate({ url, folder })
      await migrateRegisteredOwners(schema, { url, folder })
      expect(await createRegisteredMigrations(schema, { url, folder })).toEqual([])
      const database = postgres({ url, migrations: { folder } })
      const app = await createAppServices({ ...config, database })
      try {
        expect(await app.database!.operations!.migrationStatus()).toMatchObject({ state: 'up-to-date' })
        await app.project.initialize({ projectName: 'Editorial', locale: { code: 'en' } })
        const author = await app.api.create({ model: writer.name, data: { name: 'Editor' } })
        expect(await sql`SELECT document_id FROM public.cms_hierarchy_nodes WHERE model='writer'`).toEqual([{ document_id: author.id }])
        await app.ordering.snapshot({ model: writer.name, source: 'global', contextId: '', offset: 0, limit: 20 })
        expect(await sql`SELECT document_id FROM public.cms_ordering_positions WHERE model='writer'`).toEqual([{ document_id: author.id }])
        const story = await app.api.create({ model: post.name, data: { title: 'First', writer: author.id } })
        expect(await app.api.findById({ model: post.name, id: story.id })).toMatchObject({ writer: author.id })
        const namespace = migrationOwnerSchema('module:editorial')
        expect(await sql.unsafe(`SELECT target_id FROM "${namespace}".post_writer`)).toEqual([{ target_id: author.id }])
        await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
        await sql`CREATE EXTENSION IF NOT EXISTS unaccent`
        await preparePostgresSearch({ url, schema })
        expect(await backfillPostgresSearch({ url, schema })).toMatchObject({ rows: 1 })
        expect(await sql`SELECT normalized FROM public.aonida_search_entries WHERE field='title'`).toEqual([{ normalized: 'first' }])
        if (story.version === undefined) throw new Error('Missing post version')
        await app.api.update({ model: post.name, id: story.id, expectedVersion: story.version, data: { title: 'Second' } })
        expect(await sql`SELECT normalized FROM public.aonida_search_entries WHERE field='title'`).toEqual([{ normalized: 'second' }])
        expect((await migrateOwner({ url, owner: 'module:editorial', folder: join(folder, 'owners/editorial') })).applied).toEqual([])
        const [trigger] = await sql`SELECT pg_get_triggerdef(oid) AS ddl FROM pg_trigger
          WHERE tgrelid=to_regclass(${namespace + '.post'}) AND tgname='write_record'`
        await sql.unsafe(`DROP TRIGGER write_record ON "${namespace}".post`)
        expect(await app.database!.operations!.migrationStatus()).toMatchObject({ state: 'incompatible' })
        await sql.unsafe(String(trigger!.ddl))
        await app.database!.transaction(tx => tx.redirects!.createScope({ key: 'catalog', name: 'Catalog' }))
        expect(await app.database!.redirects!.findScopeByKey('catalog')).toMatchObject({ name: 'Catalog' })
        expect(await sql`SELECT owner FROM public.aonida_storage_owners WHERE identity='cms_redirect_scope'`).toEqual([{ owner: 'module:redirects' }])
      } finally { await app.close() }
      await migrateRegisteredOwners(compileAppSchema({ models: [] }), { url, folder })
      expect(await migrateRegisteredOwners(schema, { url, folder })).toEqual([])
      const reinstalled = await createAppServices({ ...config, database })
      try {
        expect(await reinstalled.database!.redirects!.findScopeByKey('catalog')).toMatchObject({ name: 'Catalog' })
        await sql.unsafe('ALTER TABLE public.cms_redirect_rule RENAME TO displaced_rule')
        expect(await reinstalled.database!.operations!.migrationStatus()).toMatchObject({ state: 'incompatible' })
      } finally { await reinstalled.close() }
    })
  } finally { await fixture.dispose() }
}, 30000)

test('fresh owners resolve forward references and project central Media without cross-owner constraints', async () => {
  const fixture = await migrationFolder(undefined, true)
  const folder = join(fixture.folder, 'fresh')
  try {
    await cp(join(aonidaRepositoryRoot, 'packages/create-aonida/starter/migrations'), folder, { recursive: true })
    const gallery = Model({ name: 'gallery', localization: 'none', migrations: 'owners/gallery', schema: {
      author: reference('writer', { required: false }), cover: media({ required: false }), attachments: reference('asset', { required: false, many: true }),
    } })
    const writer = Model({ name: 'writer', localization: 'none', migrations: 'owners/writer', schema: { title: text({ required: false }) } })
    const asset = Model({ name: 'asset', localization: 'none', upload: true, search: { filename: true }, schema: { title: text({ required: false }) } })
    const schema = compileAppSchema({ models: [gallery, writer, asset] })
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      await createRegisteredMigrations(schema, { url, folder })
      await migrate({ url, folder })
      await migrateRegisteredOwners(schema, { url, folder })
      expect(await createRegisteredMigrations(schema, { url, folder })).toEqual([])
      const ns = migrationOwnerSchema('model:gallery')
      const id = 'asset_01m9qxh9chen8t6p536wzprsvs'
      const cover = { model: 'asset', assetId: id, caption: 'Original' }
      await sql`INSERT INTO asset (id) VALUES (${id})`
      await sql`INSERT INTO public.media (model,id,storage,object_key,state,kind,created_at)
        VALUES ('asset',${id},'provider','image.jpg','ready','image',now())`
      await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
      await sql`CREATE EXTENSION IF NOT EXISTS unaccent`
      await sql`UPDATE public.media SET file='{"filename":"before.jpg"}' WHERE id=${id}`
      await preparePostgresSearch({ url, schema })
      for (let batch = 0; batch <= schema.models.length; batch++) {
        if ((await backfillPostgresSearch({ url, schema })).ready) break
      }
      expect(await sql`SELECT label FROM public.aonida_search_entries WHERE field='@filename'`).toEqual([{ label: 'before.jpg' }])
      await sql`UPDATE public.media SET file='{"filename":"after.jpg"}' WHERE id=${id}`
      expect(await sql`SELECT label FROM public.aonida_search_entries WHERE field='@filename'`).toEqual([{ label: 'after.jpg' }])
      await sql.unsafe(`INSERT INTO "${ns}".gallery (id,cover) VALUES ('g',$1::jsonb)`, [JSON.stringify(cover)])
      await sql.unsafe(`INSERT INTO "${ns}".gallery_attachments_relations VALUES ('g',$1,0)`, [id])
      expect(await sql.unsafe(`SELECT cover FROM "${ns}".gallery`)).toEqual([{ cover }])
      expect(await sql.unsafe(`SELECT target_id FROM "${ns}".gallery_attachments_relations`)).toEqual([{ target_id: id }])
      await sql.unsafe(`DELETE FROM "${ns}".gallery_attachments_relations WHERE source_id='g'`)
      expect(await sql`SELECT field FROM public.media_reference`).toEqual([{ field: 'cover' }])
      const app = await createAppServices({ models: [gallery, writer, asset], database: postgres({ url, migrations: { folder } }) })
      try {
        const usage = await app.database!.documents.media!.listUsage({ model: 'asset', id, limit: 1, offset: 0 })
        expect(usage).toMatchObject({ total: 1, working: 1, docs: [{ path: 'cover' }] })
      } finally { await app.close() }
      await sql.unsafe(`DELETE FROM "${ns}".gallery WHERE id='g'`)
      expect(await sql`SELECT field FROM public.media_reference`).toEqual([])
      expect(await sql`SELECT storage FROM public.media`).toEqual([{ storage: 'provider' }])
    })
  } finally { await fixture.dispose() }
}, 30000)
