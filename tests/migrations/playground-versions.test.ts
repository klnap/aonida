import { copyFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { config } from '../../apps/playground/config.js'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { migrate, postgres } from '../../packages/aonida/src/database/postgres/index.js'
import { createRegisteredMigrations } from '../../packages/aonida/src/database/postgres/registered-owners.js'
import {
  migrationFolder,
  playgroundMigrations,
  withDatabase,
} from '../../tooling/testing/postgres/support.js'

const schema = compileAppSchema(config)
const repair = 'Migration20261220130000_parent_versions'
const previous = 'Migration20261218192719_page_order'

async function verifyBaseline(url: string, folder: string) {
  const db = await postgres({ url, migrations: { folder } }).initialize(schema)
  try {
    for (let pass = 0; pass < 2; pass++) {
      expect(await db.operations!.migrationStatus()).toMatchObject({
        state: 'up-to-date',
        pending: 0,
      })
      expect(await createRegisteredMigrations(schema, { url, folder })).toEqual([])
      expect((await migrate({ url, folder, hierarchy: true })).applied).toEqual([])
    }
  } finally {
    await db.close?.()
  }
}

test('complete Playground history converges and leaves future model additions visible', async () => {
  const fixture = await migrationFolder(undefined, true)
  const { folder } = fixture
  try {
    await withDatabase(async (url) => {
      expect((await migrate({ url, folder, hierarchy: true })).applied).toContain(repair)
      await verifyBaseline(url, folder)
      const changed = compileAppSchema({
        ...config,
        models: config.models.map((model) =>
          model.id === 'downloads'
            ? { ...model, fields: [...model.fields, { name: 'caption', type: 'text' as const }] }
            : model,
        ),
      })
      const plans = await createRegisteredMigrations(changed, { url, folder })
      expect(plans).toHaveLength(1)
      const sql = await readFile(plans[0]!, 'utf8')
      expect(sql).toMatch(/downloads.*add.*caption/i)
      expect(sql).not.toMatch(/\b(drop|cascade|rename)\b/i)
    })
  } finally {
    await fixture.dispose()
  }
}, 30000)

test('upgrades the historical assets view in place and preserves media, grants and dependent reads', async () => {
  const fixture = await migrationFolder(undefined, true, previous)
  const { folder } = fixture
  try {
    await withDatabase(async (url, sql) => {
      const options = { url, folder, hierarchy: true }
      await migrate(options)
      await expect(createRegisteredMigrations(schema, options)).rejects.toThrow(
        'Review changed or incomplete model-pair storage for assets',
      )
      await sql`INSERT INTO assets (id,name) VALUES ('cover','Cover')`
      await sql`INSERT INTO aonida_media.media (model,id,storage,object_key,state,kind,created_at)
        VALUES ('assets','cover','original','cover.jpg','ready','image',now())`
      await sql`INSERT INTO assets (id,name,poster) VALUES ('movie','Clip','cover')`
      await sql`INSERT INTO downloads (id,name) VALUES ('download','File')`
      await sql`INSERT INTO pages (id) VALUES ('page')`
      await sql`INSERT INTO example_records (id,name) VALUES ('example','Record')`
      await sql`GRANT SELECT (name) ON public.assets TO PUBLIC`
      await sql`CREATE VIEW public.poster_files AS SELECT a.id, a.name, a.poster, m.object_key, r.usage
        FROM public.assets a JOIN aonida_media.media_reference r ON r.owner_id=a.id AND r.owner_model='assets'
        JOIN aonida_media.media m ON m.model=r.asset_model AND m.id=r.asset_id WHERE r.field='poster'`
      const identity =
        () => sql`SELECT c.oid, c.relowner, c.relacl, a.attacl, p.oid AS writer, p.proacl
        FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='name'
        CROSS JOIN pg_proc p WHERE c.oid='public.assets'::regclass AND p.oid='public.assets_write()'::regprocedure`
      const read = () => sql`SELECT * FROM public.poster_files`
      const before = await identity()
      const files = await read()
      expect(files).toEqual([
        { id: 'movie', name: 'Clip', poster: 'cover', object_key: 'cover.jpg', usage: {} },
      ])
      await copyFile(
        join(playgroundMigrations, 'orm', repair + '.ts'),
        join(folder, 'orm', repair + '.ts'),
      )
      // Rehearse a database whose native content ledger predates collaborative editing and tags.
      await sql`DROP TABLE aonida_content.editorial_task_history, aonida_content.editorial_tasks,
        aonida_content.tag_operations, aonida_content.tag_assignments, aonida_content.tags,
        aonida_content.edit_evidence, aonida_content.field_leases`
      await sql`DELETE FROM aonida_content.mikro_orm_migrations WHERE name IN (
        'Native0002_content', 'Native0003_content', 'Native0004_content', 'Native0005_content', 'Native0006_content')`
      const transition = await migrate(options)
      expect(transition.native).toMatchObject([{ owner: 'native:content', applied: [
        'Native0002_content', 'Native0003_content', 'Native0004_content', 'Native0005_content', 'Native0006_content',
      ] }])
      expect(transition.applied).toEqual([repair])
      expect(await identity()).toEqual(before)
      expect(await read()).toEqual(files)
      expect(
        await sql`SELECT id,version FROM assets UNION ALL SELECT id,version FROM pages
        UNION ALL SELECT id,version FROM downloads UNION ALL SELECT id,version FROM example_records ORDER BY id`,
      ).toEqual(['cover', 'download', 'example', 'movie', 'page'].map((id) => ({ id, version: 1 })))
      expect(
        await sql`INSERT INTO assets (id,name) VALUES ('new','New') RETURNING version`,
      ).toEqual([{ version: 1 }])
      await sql`UPDATE assets SET version=version+1 WHERE id='movie' AND version=1`
      expect(await sql`SELECT version FROM assets_records WHERE id='movie'`).toEqual([
        { version: 2 },
      ])
      expect(await read()).toEqual(files)
      await verifyBaseline(url, folder)
    })
  } finally {
    await fixture.dispose()
  }
}, 30000)

test('refuses unmarked or incompatible assets projections without adopting or rewriting them', async () => {
  const fixture = await migrationFolder(undefined, true, previous)
  const { folder } = fixture
  try {
    await withDatabase(async (url, sql) => {
      const options = { url, folder, hierarchy: true }
      await migrate(options)
      await copyFile(
        join(playgroundMigrations, 'orm', repair + '.ts'),
        join(folder, 'orm', repair + '.ts'),
      )
      const definition = () => sql`SELECT pg_get_viewdef('public.assets'::regclass) AS body,
        obj_description('public.assets'::regclass,'pg_class') AS marker`
      const refuse = async () => {
        const before = await definition()
        await expect(migrate(options)).rejects.toThrow(/Review Playground assets ownership/)
        expect(await definition()).toEqual(before)
        expect(
          await sql`SELECT attname FROM pg_attribute WHERE attrelid='public.assets_records'::regclass AND attname='version'`,
        ).toEqual([])
      }
      await sql`COMMENT ON VIEW public.assets IS NULL`
      await refuse()
      await sql`COMMENT ON VIEW public.assets IS 'model-pair:837f001e22c64d31d8f7e3950689b84a28b5ef2d0cba73c68e945c78291e64dc'`
      await sql`ALTER TRIGGER write_record ON public.assets RENAME TO custom_writer`
      await refuse()
      await sql`ALTER TRIGGER custom_writer ON public.assets RENAME TO write_record`
      await sql`ALTER TABLE public.downloads ALTER COLUMN name TYPE varchar(100)`
      await refuse()
      await sql`ALTER TABLE public.downloads ALTER COLUMN name TYPE text`
      await sql`CREATE OR REPLACE VIEW public.assets AS SELECT id,name,alt,framing,NULL::text AS poster,
        poster_framing,created_at,updated_at FROM public.assets_records`
      await refuse()
    })
  } finally {
    await fixture.dispose()
  }
}, 30000)

test('M20–21 preserve localized records, revisions and native tag assignments on shared storage', async () => {
  const fixture = await migrationFolder(undefined, true, previous)
  const { folder } = fixture
  try {
    await withDatabase(async (url, sql) => {
      const options = { url, folder, hierarchy: true }
      await migrate(options)
      await sql`INSERT INTO articles (id) VALUES ('source')`
      await sql`INSERT INTO articles_locales (id,parent_id,locale,title) VALUES
        ('localized','source','en','Blue'), ('localized-pl','source','pl','Niebieski')`
      await sql`INSERT INTO articles_revisions (id,document_id,status,locale,operation,version,snapshot)
        VALUES ('rev','source','historical','pl','save',1,'{"title":"Błękitny"}')`
      await sql`INSERT INTO aonida_content.tags (id,name,color) VALUES ('tag','Ocean','#121ebf')`
      await sql`INSERT INTO aonida_content.tag_assignments VALUES ('articles','source','tag')`
      const before = await sql`SELECT t.tableoid AS catalog, a.tableoid AS assignments,
        t.id, t.name, t.color, a.model, a.document_id FROM aonida_content.tags t
        JOIN aonida_content.tag_assignments a ON t.id=a.tag_id`
      expect(before).toMatchObject([{ id: 'tag', name: 'Ocean', document_id: 'source' }])
      await copyFile(join(playgroundMigrations, 'orm', repair + '.ts'), join(folder, 'orm', repair + '.ts'))
      await migrate(options)
      expect(await sql`SELECT t.tableoid AS catalog, a.tableoid AS assignments,
        t.id, t.name, t.color, a.model, a.document_id FROM public.aonida_tags t
        JOIN public.aonida_tag_assignments a ON t.id=a.tag_id`).toEqual(before)
      expect(await sql`SELECT id,locale,title FROM articles_locales WHERE parent_id='source' ORDER BY locale`)
        .toEqual([{ id: 'localized', locale: 'en', title: 'Blue' }, { id: 'localized-pl', locale: 'pl', title: 'Niebieski' }])
      expect(await sql`SELECT id,version,snapshot FROM articles_revisions WHERE document_id='source'`)
        .toEqual([{ id: 'rev', version: 1, snapshot: { title: 'Błękitny' } }])
    })
  } finally { await fixture.dispose() }
}, 30000)
