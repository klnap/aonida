import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { Model, text } from '../src/models/declarations.js'
import { Module } from '../src/models/types.js'
import { migrate, postgres } from '../src/database/postgres/index.js'
import { createRegisteredMigrations, migrateRegisteredOwners, registeredOwners } from '../src/database/postgres/registered-owners.js'
import { adoptOwner } from '../src/database/postgres/adoption.js'
import { legacyOwnerSchema, ownerHistory } from '../src/database/postgres/owner-migrations.js'
import { migrationFolder, withDatabase } from '../../../tooling/testing/postgres/support.js'

const product = Model({ name: 'product', tableName: 'products', localization: 'none', schema: { title: text({ required: false }) } })
const root = { models: [product] }
const local = (name: string) => Module({ name, models: [product] })

test('M01–07, M25, M27 reorganize through the public API without DDL or extra queries', async () => {
  const fixture = await migrationFolder(undefined, true)
  const folder = join(fixture.folder, 'project')
  try {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      expect(await createRegisteredMigrations(compileAppSchema(root), { url, folder })).toHaveLength(1)
      await migrate({ url, folder })
      const replacement = Model({ name: 'other', tableName: 'products', localization: 'none', schema: { title: text({ required: false }) } })
      await expect(createRegisteredMigrations(compileAppSchema({ models: [replacement] }), { url, folder }))
        .rejects.toThrow('conflicting owner storage')
      await sql`CREATE TABLE ddl_trace (command text)`
      await sql`CREATE FUNCTION trace_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$
        BEGIN INSERT INTO ddl_trace VALUES (tg_tag); END $$`
      await sql`CREATE EVENT TRIGGER trace_changes ON ddl_command_end EXECUTE FUNCTION trace_ddl()`
      const original = await sql`SELECT 'products'::regclass::oid AS oid`
      let id = ''
      const counts: number[] = []
      const other = Module({ name: 'other' })
      for (const config of [root, { models: [], modules: [local('catalog'), other] },
        { models: [], modules: [other, local('catalog')] }, { models: [], modules: [local('shop')] }, root]) {
        const schema = compileAppSchema(config)
        expect(await migrate({ url, folder })).toEqual({ adopted: [], applied: [] })
        expect(await createRegisteredMigrations(schema, { url, folder })).toEqual([])
        let queries = 0
        const services = await createAppServices({ ...config, database: postgres({ url, migrations: { folder }, onQuery: () => queries++ }) })
        try {
          if (!id) await services.project.initialize({ projectName: 'Catalog', locale: { code: 'en' } })
          if (!id) id = (await services.api.create({ model: 'product', data: { title: 'Blue' } })).id
          queries = 0
          expect((await services.api.find({ model: 'product' })).results).toMatchObject([{ id, title: 'Blue' }])
          counts.push(queries)
          expect(await sql`SELECT 'products'::regclass::oid AS oid`).toEqual(original)
        } finally { await services.close() }
      }
      expect(counts[0]).toBeGreaterThan(0)
      expect(new Set(counts).size).toBe(1)
      expect(await sql`SELECT * FROM ddl_trace`).toEqual([])
      const extended = Model({ name: 'product', tableName: 'products', localization: 'none', schema: { title: text({ required: false }), sku: text({ required: false }) } })
      const schema = compileAppSchema({ models: [], modules: [Module({ name: 'catalog', models: [extended] })] })
      expect(await createRegisteredMigrations(schema, { url, folder, name: 'sku' })).toHaveLength(1)
      await migrate({ url, folder })
      expect(await sql`SELECT id,title,sku FROM products`).toEqual([{ id, title: 'Blue', sku: null }])
      await sql`CREATE TABLE unrelated(id integer)`
      await writeFile(join(folder, 'orm/Migration20990101000000_external.ts'), `import { Migration } from 'aonida/migrations'
        export class External extends Migration { up() { this.addSql('ALTER TABLE unrelated ADD COLUMN changed boolean') } }`)
      await expect(migrate({ url, folder })).rejects.toThrow('outside its ownership')
      expect(await sql`SELECT column_name FROM information_schema.columns WHERE table_name='unrelated'`).toEqual([{ column_name: 'id' }])
    })
  } finally { await fixture.dispose() }
}, 30000)

test('M08–11, M15–18 package baseline, incompatible catalog, adoption, replay and upgrade', async () => {
  const fixture = await migrationFolder(undefined, true)
  const folder = join(fixture.folder, 'project')
  const directory = join(fixture.folder, 'package', 'migrations')
  const module = Module({ name: 'catalog', migrations: pathToFileURL(directory + '/'), models: [product] })
  const schema = compileAppSchema({ models: [], modules: [module] })
  const brand = Model({ name: 'brand', localization: 'none', schema: { title: text({ required: false }) } })
  const upgraded = compileAppSchema({ models: [], modules: [{ ...module, models: [product, brand] }] })
  try {
    await withDatabase(async url => {
      await migrate({ url, folder })
      const [path] = await createRegisteredMigrations(schema, { url, folder, module: 'catalog' })
      const source = await readFile(path!, 'utf8')
      await writeFile(path!, source.replace('override up()', () => `async adopt() {
        this.addSql("UPDATE products SET title = upper(title)")
        this.addSql("DO $$ BEGIN IF EXISTS (SELECT FROM products WHERE title='BLOCKED') THEN RAISE EXCEPTION 'blocked title'; END IF; END $$")
      }
      override up()`))
      await migrateRegisteredOwners(schema, { url, folder })
      const entry = registeredOwners(schema, { url, folder })[0]!
      const baseline = await adoptOwner(schema, entry, folder, 'baseline')
      await writeFile(join(directory, 'baseline.json'), JSON.stringify(baseline))
    })
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      await createRegisteredMigrations(compileAppSchema(root), { url, folder })
      await migrate({ url, folder })
      const history = await sql`SELECT * FROM mikro_orm_migrations ORDER BY id`
      const entry = registeredOwners(schema, { url, folder })[0]!
      await sql`INSERT INTO products(id,title) VALUES ('doc_keep','blue')`
      await sql`ALTER TABLE products ALTER COLUMN title SET DEFAULT 'unexpected'`
      await expect(adoptOwner(schema, entry, folder, 'apply')).rejects.toThrow('Catalog')
      await sql`ALTER TABLE products ALTER COLUMN title DROP DEFAULT`
      expect(await adoptOwner(schema, entry, folder, 'dry-run')).toMatchObject({ state: 'compatible' })
      expect(await sql`SELECT title FROM products`).toEqual([{ title: 'blue' }])
      await sql`UPDATE products SET title='blocked'`
      await expect(adoptOwner(schema, entry, folder, 'apply')).rejects.toThrow('blocked title')
      expect(await sql`SELECT title FROM products`).toEqual([{ title: 'blocked' }])
      expect(await sql`SELECT owner FROM aonida_storage_owners WHERE kind='relation' AND identity='products'`)
        .toEqual([{ owner: 'application' }])
      await sql`UPDATE products SET title='blue'`
      await adoptOwner(schema, entry, folder, 'apply')
      expect(await adoptOwner(schema, entry, folder, 'apply')).toMatchObject({ state: 'already-adopted' })
      expect(await sql`SELECT * FROM mikro_orm_migrations ORDER BY id`).toEqual(history)
      expect(await sql`SELECT id,title FROM products`).toEqual([{ id: 'doc_keep', title: 'BLUE' }])
      expect(await createRegisteredMigrations(upgraded, { url, folder, module: 'catalog', name: 'new_brand' })).toHaveLength(1)
      await writeFile(join(directory, 'orm/Migration20990101000000_stock.js'), `import { Migration } from 'aonida/migrations'
        export class Stock extends Migration { up() { this.addSql('ALTER TABLE products ADD COLUMN stock integer DEFAULT 1') } }`)
      const disabled = compileAppSchema({ models: [], modules: [{ ...module, enabled: false }] })
      expect(disabled.models).toHaveLength(0)
      for (const inactive of [disabled, compileAppSchema({ models: [] })])
        expect(await migrateRegisteredOwners(inactive, { url, folder })).toEqual([])
      await expect(createRegisteredMigrations(compileAppSchema(root), { url, folder })).rejects.toThrow('conflicting owner')
      await migrateRegisteredOwners(upgraded, { url, folder })
      expect(await sql`SELECT title,stock FROM products`).toEqual([{ title: 'BLUE', stock: 1 }])
    })
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      await migrateRegisteredOwners(upgraded, { url, folder })
      expect(await sql.unsafe('SELECT name FROM ' + ownerHistory('module:catalog'))).toHaveLength(3)
      expect(await sql`SELECT title FROM brand`).toEqual([])
      expect(await sql`SELECT stock FROM products`).toEqual([])
    })
  } finally { await fixture.dispose() }
}, 45000)

test('M24 move a verified registered history and owned sequence by OID', async () => {
  const fixture = await migrationFolder(undefined, true)
  const folder = join(fixture.folder, 'project')
  const schema = compileAppSchema({ models: [], modules: [Module({ name: 'inventory', migrations: 'inventory' })] })
  const ns = legacyOwnerSchema('module:inventory')
  const migration = 'Migration20261212000000_initial'
  try {
    await mkdir(join(folder, 'inventory/orm'), { recursive: true })
    await writeFile(join(folder, 'inventory/orm', migration + '.ts'), `import { Migration } from 'aonida/migrations'
      export class Initial extends Migration { up() { this.addSql('CREATE TABLE inventory_stock(id serial PRIMARY KEY, label text)') } }`)
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      await sql.unsafe('CREATE SCHEMA ' + ns)
      await sql.unsafe('CREATE TABLE ' + ns + '.inventory_stock(id serial PRIMARY KEY, label text)')
      await sql.unsafe('CREATE TABLE ' + ns + '.mikro_orm_migrations(id serial PRIMARY KEY, name text, executed_at timestamptz DEFAULT now())')
      await sql.unsafe('INSERT INTO ' + ns + '.mikro_orm_migrations(name) VALUES ($1)', [migration])
      await sql.unsafe("INSERT INTO " + ns + ".inventory_stock(label) VALUES ('kept')")
      const before = await sql.unsafe('SELECT tableoid,id,label FROM ' + ns + '.inventory_stock')
      await sql.unsafe('CREATE TABLE ' + ns + '.unrelated(id integer)')
      await expect(migrateRegisteredOwners(schema, { url, folder })).rejects.toThrow('undeclared')
      expect(await sql.unsafe('SELECT tableoid,id,label FROM ' + ns + '.inventory_stock')).toEqual(before)
      await sql.unsafe('ALTER TABLE ' + ns + '.unrelated SET SCHEMA public')
      await migrateRegisteredOwners(schema, { url, folder })
      expect(await sql`SELECT tableoid,id,label FROM public.inventory_stock`).toEqual(before)
      expect(await sql`INSERT INTO inventory_stock(label) VALUES ('new') RETURNING id`).toEqual([{ id: 2 }])
    })
  } finally { await fixture.dispose() }
})
