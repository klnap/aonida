import { describe, expect, test } from 'vite-plus/test'
import { cp, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createAuthentication } from '../../packages/modules/auth/authentication.js'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { createApp } from '../../packages/aonida/src/application/instance.js'
import { compilePostgresSchema } from '../../packages/aonida/src/database/postgres/schema.js'
import { diffSchema, migrate, readMigrationStatus } from '../../packages/aonida/src/database/postgres/migrations.js'
import { migrationOwnerSchema, migrateOwner, ownerMigrationStatus, rollbackOwnerMigration } from '../../packages/aonida/src/database/postgres/owner-migrations.js'
import { nativeBaseline } from '../../packages/aonida/src/database/postgres/native-owners.js'
import { createOrm, databaseOf } from '../../packages/aonida/src/database/postgres/orm/index.js'
import { aonidaRepositoryRoot, applyLegacy, fingerprint, migrationFolder, withDatabase } from '../../tooling/testing/postgres/support.js'

const status = async (url: string, folder: string) => {
  const orm = await createOrm({ url, maxConnections: 1 })
  try { return await readMigrationStatus(databaseOf(orm.em), folder) } finally { await orm.close() }
}

describe('migration adoption', () => {
  test('a new database gets the full history and the same schema as a database built by the legacy tool', async () => {
    const m = await migrationFolder()
    try {
      const fresh = await withDatabase(async (url, sql) => {
        const result = await migrate({ url, folder: m.folder })
        expect(result.adopted).toEqual([])
        expect(result.applied).toHaveLength(m.entries.length)
        expect(await status(url, m.folder)).toMatchObject({ state: 'up-to-date', pending: 0 })
        expect(await migrate({ url, folder: m.folder })).toEqual({ adopted: [], applied: [] })
        return fingerprint(sql)
      })
      const legacy = await withDatabase(async (_url, sql) => { await applyLegacy(sql, m.folder, m.entries); return fingerprint(sql) })
      expect(fresh).toEqual(legacy)
    } finally { await m.dispose() }
  }, 120_000)

  test('a fully migrated legacy database is adopted once, without replaying anything or changing the schema', async () => {
    const m = await migrationFolder()
    try {
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, m.folder, m.entries)
        await sql.unsafe(`INSERT INTO cms_content_locales (code, label, direction) VALUES ('zz', 'Test', 'ltr')`)
        const before = await fingerprint(sql)
        expect(await status(url, m.folder)).toMatchObject({ state: 'pending' })
        const first = await migrate({ url, folder: m.folder })
        expect(first.adopted).toHaveLength(m.entries.length)
        expect(first.applied).toEqual([])
        expect(await migrate({ url, folder: m.folder })).toEqual({ adopted: [], applied: [] })
        expect(await status(url, m.folder)).toMatchObject({ state: 'up-to-date', pending: 0 })
        expect(await fingerprint(sql)).toEqual(before)
        expect(await sql.unsafe(`SELECT code FROM cms_content_locales WHERE code = 'zz'`)).toEqual([{ code: 'zz' }])
        expect(await sql.unsafe(`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`)).toEqual([{ n: m.entries.length }])
      })
    } finally { await m.dispose() }
  }, 120_000)

  test('a legacy prefix is adopted and the remaining history runs exactly once', async () => {
    const full = await migrationFolder()
    const partial = await migrationFolder(20)
    try {
      const expected = await withDatabase(async (_u, sql) => { await applyLegacy(sql, full.folder, full.entries); return fingerprint(sql) })
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, partial.folder, partial.entries)
        const result = await migrate({ url, folder: full.folder })
        expect(result.adopted).toHaveLength(20)
        expect(result.applied).toEqual(full.entries.slice(20).map(entry => entry.tag))
        expect(await fingerprint(sql)).toEqual(expected)
      })
    } finally { await full.dispose(); await partial.dispose() }
  }, 120_000)

  test('an existing database adopts the legacy history and then receives migrations created since', async () => {
    const frozen = await migrationFolder()
    const current = await migrationFolder(undefined, true)
    const newMigrations = (await readdir(join(current.folder, 'orm'))).filter(name => /^Migration\d{14}_.+\.ts$/.test(name)).map(name => name.slice(0, -3)).sort()
    try {
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, frozen.folder, frozen.entries)
        const result = await migrate({ url, folder: current.folder })
        expect(result.adopted).toHaveLength(frozen.entries.length)
        expect(result.applied).toEqual(newMigrations)
        expect(await status(url, current.folder)).toMatchObject({ state: 'up-to-date', pending: 0 })
      })
    } finally { await frozen.dispose(); await current.dispose() }
  }, 120_000)

  test('divergent histories are refused and nothing is recorded', async () => {
    const m = await migrationFolder()
    try {
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, m.folder, m.entries)
        await sql.unsafe(`UPDATE drizzle.__drizzle_migrations SET hash = 'tampered' WHERE id = 3`)
        await expect(migrate({ url, folder: m.folder })).rejects.toThrow('diverges')
        expect(await status(url, m.folder)).toMatchObject({ state: 'incompatible' })
        expect((await sql.unsafe(`SELECT to_regclass('mikro_orm_migrations') AS t`) as { t: string | null }[])[0]!.t === null || (await sql.unsafe(`SELECT count(*)::int AS n FROM mikro_orm_migrations`) as { n: number }[])[0]!.n === 0).toBe(true)
      })
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, m.folder, m.entries)
        await sql.unsafe(`DROP TABLE content_trash`)
        await expect(migrate({ url, folder: m.folder })).rejects.toThrow('missing')
      })
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, m.folder, m.entries)
        await sql.unsafe(`UPDATE drizzle.__drizzle_migrations SET created_at = created_at + 1 WHERE id = 1`)
        await expect(migrate({ url, folder: m.folder })).rejects.toThrow('diverges')
      })
    } finally { await m.dispose() }
  }, 120_000)

  test('a failing migration leaves the schema and history unchanged and can be retried', async () => {
    const m = await migrationFolder()
    try {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: m.folder })
        const before = await fingerprint(sql)
        await mkdir(join(m.folder, 'orm'), { recursive: true })
        await writeFile(join(m.folder, 'orm', 'Migration20270101000000_broken.ts'),
          `import { Migration } from '@mikro-orm/migrations'\nexport class Broken extends Migration { override up() { this.addSql('CREATE TABLE zz_broken (id int)'); this.addSql('SELECT * FROM zz_missing') } }\n`)
        await expect(migrate({ url, folder: m.folder })).rejects.toThrow()
        expect(await fingerprint(sql)).toEqual(before)
        // A corrected migration is a new file: applied history is immutable and module loading is cached per path.
        await rm(join(m.folder, 'orm', 'Migration20270101000000_broken.ts'))
        await writeFile(join(m.folder, 'orm', 'Migration20270101000001_fixed.ts'),
          `import { Migration } from '@mikro-orm/migrations'\nexport class Fixed extends Migration { override up() { this.addSql('CREATE TABLE zz_fixed (id int)') } }\n`)
        expect((await migrate({ url, folder: m.folder })).applied).toEqual(['Migration20270101000001_fixed'])
        expect(await sql.unsafe(`SELECT to_regclass('zz_fixed') IS NOT NULL AS present`)).toEqual([{ present: true }])
      })
    } finally { await m.dispose() }
  }, 120_000)

  test('concurrent migrations apply every migration exactly once', async () => {
    const m = await migrationFolder()
    try {
      await withDatabase(async (url, sql) => {
        const results = await Promise.all([migrate({ url, folder: m.folder }), migrate({ url, folder: m.folder, lockWaitMs: 60_000 })])
        expect(results.flatMap(result => result.applied)).toHaveLength(m.entries.length)
        expect(await sql.unsafe(`SELECT count(*)::int AS n FROM mikro_orm_migrations`)).toEqual([{ n: m.entries.length }])
      })
    } finally { await m.dispose() }
  }, 180_000)

  test('recovers one explicitly named immutable migration missing behind later history', async () => {
    const old = await migrationFolder(undefined, true, nativeBaseline)
    const current = await migrationFolder(undefined, true, nativeBaseline)
    const recoveryName = 'Migration20261207005505_missing_revision_locale_indexes'
    const recoveryFile = join(current.folder, 'orm', `${recoveryName}.ts`)
    try {
      await rm(join(old.folder, 'orm', `${recoveryName}.ts`))
      const laterName = 'Migration20261213000000_recovery_followup'
      await writeFile(join(current.folder, 'orm', `${laterName}.ts`),
        `import { Migration } from '@mikro-orm/migrations'\nexport class RecoveryFollowup extends Migration { override up() { this.addSql('CREATE TABLE recovery_followup (id integer PRIMARY KEY)') } }\n`)
      await withDatabase(async (url, sql) => {
        const oldManifest = await migrate({ url, folder: old.folder })
        expect(oldManifest.applied).not.toContain(recoveryName)
        await sql`INSERT INTO articles (id) VALUES ('recovery-article')`
        await sql`INSERT INTO site_settings (id) VALUES ('recovery-settings')`
        await sql`INSERT INTO articles_revisions (id,document_id,status,locale,operation,version,snapshot)
          VALUES ('recovery-article-revision','recovery-article','historical','en','save',1,'{"title":"preserve"}'::jsonb)`
        await sql`INSERT INTO site_settings_revisions (id,document_id,status,locale,operation,version,snapshot)
          VALUES ('recovery-settings-revision','recovery-settings','historical','en','save',1,'{"site":"preserve"}'::jsonb)`
        const beforeRows = await sql`SELECT id,document_id,snapshot FROM articles_revisions UNION ALL
          SELECT id,document_id,snapshot FROM site_settings_revisions ORDER BY id`
        expect(await status(url, current.folder)).toMatchObject({ state: 'incompatible' })
        await expect(migrate({ url, folder: current.folder })).rejects.toThrow('explicit recovery')
        expect(await sql`SELECT to_regclass('ix_articles_revisions_locale') AS article_index`).toEqual([{ article_index: null }])

        const recovered = await migrate({ url, folder: current.folder, recoverOutOfOrder: [recoveryName] })
        expect(recovered.applied).toEqual([recoveryName])
        expect(await status(url, current.folder)).toMatchObject({ state: 'pending', pending: 1 })
        expect(await sql`SELECT to_regclass('recovery_followup') AS followup`).toEqual([{ followup: null }])
        expect((await migrate({ url, folder: current.folder })).applied).toEqual([laterName])
        expect(await status(url, current.folder)).toMatchObject({ state: 'up-to-date', pending: 0 })
        expect(await sql`SELECT to_regclass('ix_articles_revisions_locale')::text AS article_index,
          to_regclass('ix_site_settings_revisions_locale')::text AS settings_index`).toEqual([{
          article_index: 'ix_articles_revisions_locale', settings_index: 'ix_site_settings_revisions_locale',
        }])
        expect(await sql`SELECT id,document_id,snapshot FROM articles_revisions UNION ALL
          SELECT id,document_id,snapshot FROM site_settings_revisions ORDER BY id`).toEqual(beforeRows)

        // A pre-recovery process lacks the newly applied immutable migration and therefore fails closed.
        await expect(migrate({ url, folder: old.folder })).rejects.toThrow('not in the application manifest')
      })
    } finally { await old.dispose(); await current.dispose() }
  }, 180_000)

  test('upgrades a frozen pre-rename database without losing renamed-model rows', async () => {
    const previous = await migrationFolder(21)
    const current = await migrationFolder(undefined, true)
    try {
      await withDatabase(async (url, sql) => {
        await applyLegacy(sql, previous.folder, previous.entries)
        await sql`INSERT INTO settings (id, site_name) VALUES ('rename-preserve', 'A preserved value')`
        const before = await sql`SELECT id,site_name FROM settings WHERE id='rename-preserve'`
        expect(before).toEqual([{ id: 'rename-preserve', site_name: 'A preserved value' }])
        const result = await migrate({ url, folder: current.folder })
        expect(result.applied).toContain('0022_rename_settings_model')
        expect(await sql`SELECT id,site_name FROM site_settings WHERE id='rename-preserve'`).toEqual(before)
        expect(await sql`SELECT to_regclass('public.settings') AS old_table`).toEqual([{ old_table: null }])
        expect(await status(url, current.folder)).toMatchObject({ state: 'up-to-date' })
      })
    } finally { await previous.dispose(); await current.dispose() }
  }, 180_000)

  test('applies the historical field rename additively and preserves document and revision values', async () => {
    const previous = await migrationFolder(undefined, true)
    const current = await migrationFolder(undefined, true)
    const renameName = 'Migration20261208010000_document_identifiers'
    try {
      const previousFiles = await readdir(join(previous.folder, 'orm'))
      for (const file of previousFiles.filter(file => file.slice(0, -3) >= renameName)) await rm(join(previous.folder, 'orm', file))
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: previous.folder })
        await sql`INSERT INTO categories (id,code) VALUES ('rename-category','legacy-category')`
        await sql`INSERT INTO categories_published (id,code) VALUES ('rename-category','legacy-category')`
        await sql`INSERT INTO products (id,code) VALUES ('rename-product','legacy-product')`
        await sql`INSERT INTO products_published (id,code) VALUES ('rename-product','legacy-product')`
        await sql`INSERT INTO categories_revisions (id,document_id,status,locale,operation,version,snapshot)
          VALUES ('rename-category-rev','rename-category','historical','en','save',1,'{"code":"legacy-category"}'::jsonb)`
        await sql`INSERT INTO products_revisions (id,document_id,status,locale,operation,version,snapshot)
          VALUES ('rename-product-rev','rename-product','historical','en','save',1,'{"code":"legacy-product"}'::jsonb)`
        const draftBefore = await sql`SELECT id,code FROM categories WHERE id='rename-category' UNION ALL
          SELECT id,code FROM products WHERE id='rename-product' ORDER BY id`
        const revisionBefore = await sql`SELECT id,snapshot FROM categories_revisions WHERE id='rename-category-rev' UNION ALL
          SELECT id,snapshot FROM products_revisions WHERE id='rename-product-rev' ORDER BY id`

        const upgraded = await migrate({ url, folder: current.folder })
        expect(upgraded.applied).toContain(renameName)
        expect(await sql`SELECT id,identifier FROM categories WHERE id='rename-category' UNION ALL
          SELECT id,identifier FROM products WHERE id='rename-product' ORDER BY id`).toEqual([
          { id: 'rename-category', identifier: 'legacy-category' }, { id: 'rename-product', identifier: 'legacy-product' },
        ])
        expect(draftBefore).toEqual([{ id: 'rename-category', code: 'legacy-category' }, { id: 'rename-product', code: 'legacy-product' }])
        expect(await sql`SELECT id,identifier FROM categories_published WHERE id='rename-category' UNION ALL
          SELECT id,identifier FROM products_published WHERE id='rename-product' ORDER BY id`).toEqual([
          { id: 'rename-category', identifier: 'legacy-category' }, { id: 'rename-product', identifier: 'legacy-product' },
        ])
        expect(await sql`SELECT id,snapshot FROM categories_revisions WHERE id='rename-category-rev' UNION ALL
          SELECT id,snapshot FROM products_revisions WHERE id='rename-product-rev' ORDER BY id`).toEqual([
          { id: 'rename-category-rev', snapshot: { identifier: 'legacy-category' } },
          { id: 'rename-product-rev', snapshot: { identifier: 'legacy-product' } },
        ])
        expect(revisionBefore).toEqual([
          { id: 'rename-category-rev', snapshot: { code: 'legacy-category' } },
          { id: 'rename-product-rev', snapshot: { code: 'legacy-product' } },
        ])
      })
    } finally { await previous.dispose(); await current.dispose() }
  }, 180_000)
})

describe('independent migration owners', () => {
  test('an unchanged external catalog survives different snapshot query plans', async () => {
    const fixture = await migrationFolder()
    const folder = join(fixture.folder, 'owner')
    try {
      await mkdir(join(folder, 'orm'), { recursive: true })
      await writeFile(join(folder, 'orm', 'Migration20261212000000_local.ts'), `
        import { Migration } from '@mikro-orm/migrations'
        export class Local extends Migration {
          override up() {
            this.addSql("SET LOCAL work_mem = '64kB'")
            this.addSql('SET LOCAL enable_hashjoin = off')
            this.addSql('CREATE TABLE records (id integer PRIMARY KEY)')
          }
        }`)
      await withDatabase(async url => {
        await migrate({ url, folder: join(aonidaRepositoryRoot, 'packages/create-aonida/starter/migrations') })
        const options = { url, owner: 'module:redirects', folder }
        expect((await migrateOwner(options)).applied).toEqual(['Migration20261212000000_local'])
        expect(await ownerMigrationStatus(options)).toMatchObject({ state: 'up-to-date', applied: 1 })
      })
    } finally { await fixture.dispose() }
  }, 30_000)

  test('owner checks retain the entire qualified name of external columns', async () => {
    const fixture = await migrationFolder()
    const folder = join(fixture.folder, 'owner')
    const schema = migrationOwnerSchema('module:other')
    try {
      await mkdir(join(folder, 'orm'), { recursive: true })
      await writeFile(join(folder, 'orm', 'Migration20261212000000_rename.ts'), `
        import { Migration } from '@mikro-orm/migrations'
        export class Rename extends Migration {
          override up() {
            this.addSql('ALTER TABLE "${schema}".records RENAME COLUMN title TO label')
          }
        }`)
      await withDatabase(async (url, sql) => {
        await sql.unsafe(`CREATE SCHEMA "${schema}"`)
        await sql.unsafe(`CREATE TABLE "${schema}".records (title text)`)
        const options = { url, owner: 'module:editorial', folder }
        await expect(migrateOwner(options)).rejects.toThrow('OWNER_SCHEMA_BOUNDARY_VIOLATION')
        expect(await sql.unsafe('SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2',
          [schema, 'records'])).toEqual([{ column_name: 'title' }])
        expect(await ownerMigrationStatus(options)).toMatchObject({ state: 'pending', applied: 0 })
      })
    } finally { await fixture.dispose() }
  }, 30_000)

  test('isolates histories and schema changes, guards cross-owner DDL, and supports latest reversible rollback', async () => {
    const fixture = await migrationFolder()
    const alpha = join(fixture.folder, 'owners', 'alpha')
    const beta = join(fixture.folder, 'owners', 'beta')
    const gamma = join(fixture.folder, 'owners', 'gamma')
    const alphaSchema = migrationOwnerSchema('module:alpha')
    const betaSchema = migrationOwnerSchema('model:beta')
    const write = async (folder: string, name: string, body: string) => {
      await mkdir(join(folder, 'orm'), { recursive: true })
      await writeFile(join(folder, 'orm', `${name}.ts`), `import { Migration } from '@mikro-orm/migrations'\n${body}`)
    }
    const initial = 'Migration20261212000000_initial'
    try {
      await write(alpha, initial, `export class Initial extends Migration { override up() { this.addSql('CREATE TABLE records (id text PRIMARY KEY, label text NOT NULL)') } override down() { this.addSql('DROP TABLE records') } }`)
      await write(beta, initial, `export class Initial extends Migration { override up() { this.addSql('CREATE TABLE records (id text PRIMARY KEY, label text NOT NULL)') } override down() { this.addSql('DROP TABLE records') } }`)
      await withDatabase(async (url, sql) => {
        expect(await ownerMigrationStatus({ url, owner: 'module:alpha', folder: alpha })).toMatchObject({ state: 'pending', applied: 0, pending: 1 })
        const appliedAlpha = await migrateOwner({ url, owner: 'module:alpha', folder: alpha })
        const appliedBeta = await migrateOwner({ url, owner: 'model:beta', folder: beta })
        expect(appliedAlpha.applied).toEqual([initial])
        expect(appliedBeta.applied).toEqual([initial])
        expect(appliedAlpha.schema).toBe(alphaSchema)
        expect(appliedBeta.schema).toBe(betaSchema)
        expect(alphaSchema).not.toBe(betaSchema)
        await sql.unsafe(`INSERT INTO "${betaSchema}".records VALUES ('kept','beta')`)

        const crossOwner = 'Migration20261212000001_cross_owner'
        await write(alpha, crossOwner, `export class CrossOwner extends Migration { override up() { this.addSql('ALTER TABLE "${betaSchema}".records ADD COLUMN forbidden text') } override down() { this.addSql('ALTER TABLE "${betaSchema}".records DROP COLUMN forbidden') } }`)
        await expect(migrateOwner({ url, owner: 'module:alpha', folder: alpha })).rejects.toThrow('OWNER_SCHEMA_BOUNDARY_VIOLATION')
        expect(await sql.unsafe(`SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='records' ORDER BY ordinal_position`, [betaSchema]))
          .toEqual([{ column_name: 'id' }, { column_name: 'label' }])
        expect(await sql.unsafe(`SELECT name FROM "${alphaSchema}".mikro_orm_migrations ORDER BY id`)).toEqual([{ name: initial }])

        await rm(join(alpha, 'orm', `${crossOwner}.ts`))
        const crossView = 'Migration20261212000002_cross_owner_view'
        await write(alpha, crossView, `export class CrossView extends Migration { override up() { this.addSql('CREATE VIEW leaked_records AS SELECT id FROM "${betaSchema}".records') } override down() { this.addSql('DROP VIEW leaked_records') } }`)
        await expect(migrateOwner({ url, owner: 'module:alpha', folder: alpha })).rejects.toThrow('cross-owner PostgreSQL dependency')
        expect(await sql`SELECT to_regclass(${`${alphaSchema}.leaked_records`}) AS leaked`).toEqual([{ leaked: null }])

        await rm(join(alpha, 'orm', `${crossView}.ts`))
        const externalView = 'Migration20261212000003_external_view'
        await write(alpha, externalView, `export class ExternalView extends Migration { override up() { this.addSql('CREATE VIEW public.aonida_owner_leaked_records AS SELECT id FROM "${betaSchema}".records') } override down() { this.addSql('DROP VIEW public.aonida_owner_leaked_records') } }`)
        await expect(migrateOwner({ url, owner: 'module:alpha', folder: alpha })).rejects.toThrow('OWNER_SCHEMA_BOUNDARY_VIOLATION')
        expect(await sql`SELECT to_regclass('public.aonida_owner_leaked_records') AS leaked`).toEqual([{ leaked: null }])

        await rm(join(alpha, 'orm', `${externalView}.ts`))
        const externalTrigger = 'Migration20261212000004_external_trigger'
        await write(alpha, externalTrigger, `export class ExternalTrigger extends Migration { override up() {
          this.addSql('CREATE FUNCTION ${alphaSchema}.aonida_owner_trigger() RETURNS trigger LANGUAGE plpgsql AS $body$ BEGIN RETURN NEW; END $body$')
          this.addSql('CREATE TRIGGER aonida_owner_trigger BEFORE UPDATE ON "${betaSchema}".records FOR EACH ROW EXECUTE FUNCTION ${alphaSchema}.aonida_owner_trigger()')
        } override down() { this.addSql('DROP TRIGGER aonida_owner_trigger ON "${betaSchema}".records'); this.addSql('DROP FUNCTION ${alphaSchema}.aonida_owner_trigger()') } }`)
        await expect(migrateOwner({ url, owner: 'module:alpha', folder: alpha })).rejects.toThrow('OWNER_SCHEMA_BOUNDARY_VIOLATION')
        expect(await sql`SELECT count(*)::int AS triggers FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
          JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=${betaSchema} AND t.tgname='aonida_owner_trigger'`).toEqual([{ triggers: 0 }])

        await rm(join(alpha, 'orm', `${externalTrigger}.ts`))
        expect((await rollbackOwnerMigration({ url, owner: 'module:alpha', folder: alpha, migration: initial })).applied).toEqual([initial])
        expect(await sql.unsafe(`SELECT to_regclass('${alphaSchema}.records') AS record_table`)).toEqual([{ record_table: null }])
        expect(await sql.unsafe(`SELECT * FROM "${betaSchema}".records`)).toEqual([{ id: 'kept', label: 'beta' }])
        expect(await ownerMigrationStatus({ url, owner: 'module:alpha', folder: alpha })).toMatchObject({ state: 'pending', applied: 0, pending: 1 })
        expect((await migrateOwner({ url, owner: 'module:alpha', folder: alpha })).applied).toEqual([initial])

        // A logical migration cannot create a PostgreSQL FK dependency on another owner's object.
        await write(gamma, initial, `export class Initial extends Migration { override up() { this.addSql('CREATE TABLE links (id text PRIMARY KEY, target text REFERENCES "${betaSchema}".records(id))') } override down() { this.addSql('DROP TABLE links') } }`)
        await expect(migrateOwner({ url, owner: 'module:gamma', folder: gamma })).rejects.toThrow('OWNER_SCHEMA_BOUNDARY_VIOLATION')
        const gammaSchema = migrationOwnerSchema('module:gamma')
        expect(await sql`SELECT to_regclass(${`${gammaSchema}.links`}) AS links`).toEqual([{ links: null }])
        expect(await sql.unsafe(`SELECT * FROM "${betaSchema}".records`)).toEqual([{ id: 'kept', label: 'beta' }])

        expect((await sql.unsafe(`SELECT count(*)::int AS owners FROM pg_namespace WHERE nspname IN ($1,$2,$3)`, [alphaSchema,betaSchema,gammaSchema]))[0]?.owners).toBe(3)
      })
    } finally { await fixture.dispose() }
  }, 180_000)

  test('refuses irreversible and non-latest owner rollback without changing owner history', async () => {
    const fixture = await migrationFolder()
    const folder = join(fixture.folder, 'owners', 'locked')
    const write = async (name: string, body: string) => {
      await mkdir(join(folder, 'orm'), { recursive: true })
      await writeFile(join(folder, 'orm', `${name}.ts`), `import { Migration } from '@mikro-orm/migrations'\n${body}`)
    }
    try {
      const first = 'Migration20261212000000_first'
      const second = 'Migration20261212000001_irreversible'
      await write(first, `export class First extends Migration { override up() { this.addSql('CREATE TABLE first_table (id int PRIMARY KEY)') } override down() { this.addSql('DROP TABLE first_table') } }`)
      await write(second, `export class Second extends Migration { override up() { this.addSql('CREATE TABLE second_table (id int PRIMARY KEY)') } }`)
      await withDatabase(async (url, sql) => {
        await migrateOwner({ url, owner: 'model:locked', folder })
        await expect(rollbackOwnerMigration({ url, owner: 'model:locked', folder, migration: first })).rejects.toThrow('latest owner migration')
        await expect(rollbackOwnerMigration({ url, owner: 'model:locked', folder, migration: second })).rejects.toThrow('irreversible')
        expect(await ownerMigrationStatus({ url, owner: 'model:locked', folder })).toMatchObject({ state: 'up-to-date', applied: 2, pending: 0 })
        expect(await sql`SELECT to_regclass(${`${migrationOwnerSchema('model:locked')}.first_table`}) IS NOT NULL AS first,
          to_regclass(${`${migrationOwnerSchema('model:locked')}.second_table`}) IS NOT NULL AS second`).toEqual([{ first: true, second: true }])
        const imitation = 'Migration20261212000002_imitation'
        await write(imitation, 'export class Imitation { up() {} down() {} addSql() {} getQueries() {} setTransactionContext() {} }')
        await expect(migrateOwner({ url, owner: 'model:locked', folder })).rejects.toThrow('MikroORM Migration class')
        await rm(join(folder, 'orm', `${imitation}.ts`))
        await rm(join(folder, 'orm', `${second}.ts`))
        await expect(migrateOwner({ url, owner: 'model:locked', folder })).rejects.toThrow('absent')
        await expect(rollbackOwnerMigration({ url, owner: 'model:locked', folder, migration: first })).rejects.toThrow('absent')
        expect(await ownerMigrationStatus({ url, owner: 'model:locked', folder })).toMatchObject({ state: 'incompatible' })
      })
    } finally { await fixture.dispose() }
  }, 120_000)
})

test('fresh application migration history installs only the framework schema and leaves setup uninitialized', async () => {
  const folder = join(tmpdir(), `aonida-migrations-${crypto.randomUUID()}`)
  try {
    await withDatabase(async (url, sql) => {
      const before = await status(url, folder)
      expect(before.state).toBe('pending')
      const result = await migrate({ url, folder })
      expect(result.applied[0]).toBe('FrameworkSchema0001')
      expect(result.applied).toHaveLength(before.pending!)
      expect(result.native?.some(entry => entry.owner === 'native:auth')).toBe(true)
      expect(await status(url, folder)).toMatchObject({ state: 'up-to-date', applied: before.pending, pending: 0 })
      const [installed] = await sql`SELECT to_regclass('public.articles') AS articles, to_regclass('auth.session')::text AS sessions`
      expect(installed).toMatchObject({ articles: null, sessions: 'auth.session' })
      expect(await sql`SELECT * FROM aonida_localization.cms_project_settings`).toHaveLength(0)
      expect(await sql`SELECT * FROM auth.cms_administrators`).toHaveLength(0)
      expect(await sql`SELECT * FROM aonida_content.query_playground_installation`).toHaveLength(1)
      expect(await migrate({ url, folder })).toEqual({ adopted: [], applied: [] })
      const models = [{ id: 'notes', fields: [{ name: 'title', type: 'text' }] }] as const
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const plan = await diffSchema({ url, schema })
      expect(plan.filter(statement => statement.includes('default_scheduling_time_zone'))).toHaveLength(0)
      for (const statement of plan) await sql.unsafe(statement)
      expect((await diffSchema({ url, schema })).some(statement => statement.includes('default_scheduling_time_zone'))).toBe(false)
      const app = await createApp({ models, database: { url, migrations: folder },
        authentication: { baseURL: 'https://app.example.test', secret: crypto.randomUUID() } }, { production: true })
      try { expect(await app.ready()).toBe(true) } finally { await app.close() }
    })
  } finally { await rm(folder, { recursive: true, force: true }) }
})

test('the default consumer migrates private transfer storage and provisions an active native Super Admin', async () => {
  const project = await mkdtemp(join(tmpdir(), 'aonida-starter-migrations-'))
  const folder = join(project, 'migrations')
  try {
    await cp(resolve(aonidaRepositoryRoot, 'packages/create-aonida/starter/migrations'), folder, { recursive: true })
    const packages = join(project, 'node_modules', '@aonida')
    await mkdir(packages, { recursive: true })
    await symlink(resolve(aonidaRepositoryRoot, 'packages/aonida'), join(project, 'node_modules', 'aonida'), 'dir')
    await symlink(resolve(aonidaRepositoryRoot, 'packages/aonida'), join(packages, 'runtime'), 'dir')
    const ormFiles = (await readdir(join(folder, 'orm'))).filter(name => /^Migration\d{14}_.+\.ts$/.test(name)).sort()
    await withDatabase(async (url, sql) => {
      const installed = await migrate({ url, folder })
      expect(installed.adopted).toEqual([])
      expect(installed.applied.slice(-ormFiles.length)).toEqual(ormFiles.map(name => name.slice(0, -3)))
      expect(installed.applied).toContain('Migration20261209232000_transfer_artifacts')
      expect(await migrate({ url, folder })).toEqual({ adopted: [], applied: [] })
      const [schema] = await sql`SELECT to_regclass('aonida_transfer.cms_transfer_artifact')::text AS artifacts`
      expect(schema?.artifacts).toBe('aonida_transfer.cms_transfer_artifact')
      const [referenceIndex] = await sql`SELECT to_regclass('aonida_content.content_reference_index')::text AS refs,
        to_regclass('aonida_content.content_reference_index_state')::text AS state`
      expect(referenceIndex).toEqual({ refs: 'aonida_content.content_reference_index', state: 'aonida_content.content_reference_index_state' })

      const email = 'starter-super-admin@example.test'
      const auth = createAuthentication({
        databaseUrl: url, baseURL: 'http://127.0.0.1:4178', trustedOrigins: ['http://127.0.0.1:4178'],
        production: false, logger: () => {},
      })
      try {
        await auth.provisionSuperAdmin({ name: 'Starter Super Admin', email, password: 'Starter Fixture 2026 Password!' })
        const users = await sql`SELECT u.status, a.origin
          FROM auth.cms_users u JOIN auth.cms_administrators a ON a.user_id = u.user_id
          JOIN auth."user" account ON account.id = u.user_id WHERE account.email = ${email}`
        expect(users).toEqual([{ status: 'active', origin: 'first-administrator' }])
        expect(await auth.status()).toMatchObject({ schema: 'available', superAdmin: 'provisioned' })
        await expect(auth.provisionSuperAdmin({ name: 'Duplicate', email: 'duplicate@example.test', password: 'Duplicate Fixture 2026 Password!' }))
          .rejects.toMatchObject({ code: 'ALREADY_PROVISIONED' })
      } finally { await auth.close() }
    })
  } finally { await rm(project, { recursive: true, force: true }) }
}, 25_000)

test('interruption after DDL leaves the migration pending and safe to apply once', async () => {
  const { folder, dispose } = await migrationFolder(undefined, true)
  try {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder })
      const before = await fingerprint(sql)
      const name = 'Migration20270101000002_interruption'
      await writeFile(join(folder, 'orm', name + '.ts'), `
        import { Migration } from '@mikro-orm/migrations'
        export class Interrupted extends Migration {
          override up() {
            this.addSql('CREATE TABLE interruption_marker (id integer PRIMARY KEY)')
            this.addSql('SELECT pg_advisory_xact_lock(81017)')
          }
        }
      `)
      await expect(createApp({ models: [], database: { url, migrations: folder } }, { production: false }))
        .rejects.toMatchObject({ code: 'DATABASE_MIGRATION_ERROR' })
      await sql.begin(async gate => {
        await gate`SELECT pg_advisory_xact_lock(81017)`
        const attempt = migrate({ url, folder }).then(() => 'applied', () => 'interrupted')
        // Only cancel the disposable migration waiting on this transaction's gate.
        const deadline = Date.now() + 10_000
        while (Date.now() < deadline) {
          await gate`SELECT pg_stat_clear_snapshot()`
          const cancelled = await gate`SELECT pg_cancel_backend(pid) AS ok FROM pg_stat_activity
            WHERE datname = current_database() AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`
          if (cancelled.length) {
            expect(cancelled).toEqual([{ ok: true }])
            expect(await attempt).toBe('interrupted')
            return
          }
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        throw new Error('Migration did not reach the interruption gate')
      })
      expect(await fingerprint(sql)).toEqual(before)
      expect(await status(url, folder)).toMatchObject({ state: 'pending', pending: 1 })
      expect((await migrate({ url, folder })).applied).toEqual([name])
      expect((await migrate({ url, folder })).applied).toEqual([])
      expect(await status(url, folder)).toMatchObject({ state: 'up-to-date', pending: 0 })
    })
  } finally { await dispose() }
}, 60_000)
