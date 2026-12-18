import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { SQL } from 'bun'
import { preparePostgresSearch, compilePostgresSchema, createMigration, diffSchema, migrate, postgres } from 'aonida/database/postgres'
import { createAppServices } from 'aonida/internal'
import { config } from '../config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

// Exercise the committed cutover from the immediately preceding schema.
const folder = await mkdtemp(join(import.meta.dir, '../.reference-check-'))
try {
  const current = join(import.meta.dir, '../migrations')
  await cp(current, folder, { recursive: true })
  await rm(join(folder, 'orm', 'Migration20261218170338_reference_storage.ts'))
  await rm(join(folder, 'orm', 'Migration20261218192719_page_order.ts'))
  for (const populated of [false, true]) {
    await withIsolatedFixture(async ({ url }) => {
      const sql = new SQL(url)
      const app = await createAppServices({ ...config, database: postgres({ url }) })
      try {
        const schema = compilePostgresSchema(app.schema)
        const options = { url, schema, folder: current, name: 'reference_storage' }
        const history = async () => [...await sql`SELECT id,name,executed_at FROM mikro_orm_migrations ORDER BY id`]
        const before = await history()
        if (!populated) {
          const plan = await diffSchema(options)
          assert.equal(plan.filter(statement => !statement.includes('_page_order')).length, 66)
          assert.equal(plan.filter(statement => statement.includes('_page_order')).length, 3)
          assert.deepEqual(plan, await diffSchema(options))
          assert.ok(!plan.some(statement => /_published(?:_|\b)/.test(statement)))

        } else {
          await sql`INSERT INTO articles (id,category) VALUES ('source','category'),('other',null)`
          await sql`INSERT INTO articles_related_articles_relations (source_id,target_id,position) VALUES ('source','other',0)`
          await sql`INSERT INTO articles_revisions (id,document_id,status,locale,operation,version,snapshot)
            VALUES ('revision','source','historical','en','save',1,'{"category":"category"}')`
          await sql`INSERT INTO assets (id) VALUES ('image')`
          await sql`INSERT INTO articles_locales (id,parent_id,locale,illustration)
            VALUES ('localized','source','en','{"model":"assets","assetId":"image","caption":"Keep"}')`
          await assert.rejects(migrate(options), /Unresolved reference in articles.category/)
          await sql`INSERT INTO categories (id) VALUES ('category')`
          await assert.rejects(migrate(options), /Unresolved managed Media reference/)
          assert.deepEqual(await history(), before)
          assert.equal((await sql`SELECT to_regclass('articles_records') AS backing`)[0].backing, null)
          await sql`INSERT INTO aonida_media.media (model,id,storage,object_key,state,kind,created_at)
            VALUES ('assets','image','original','image.jpg','ready','image',now())`
        }
        const result = await migrate(options)
        assert.equal(result.applied.length, 2)
        assert.match(result.applied[0]!, /reference_storage/)
        assert.match(result.applied[1]!, /page_order/)
        const after = await history()
        assert.deepEqual(after.slice(0, -2), before)
        assert.deepEqual(after.slice(-2).map(row => row.name), result.applied)
        assert.deepEqual((await migrate(options)).applied, [])
        assert.deepEqual(await history(), after)
        assert.deepEqual(await diffSchema(options), [])
        assert.equal(await createMigration(options), undefined)
        const inventory = [...await sql`SELECT relname, relkind FROM pg_class WHERE relnamespace = 'public'::regnamespace
          AND relkind IN ('r','v','i') ORDER BY relname`]
        assert.deepEqual(inventory.filter(row => /_published(?:_|$)/.test(row.relname)), [])
        for (const name of ['ix_articles_page_order', 'ix_products_page_order', 'ix_categories_page_order', 'articles', 'articles_records', 'articles_locales', 'articles_locales_records', 'articles_revisions', 'articles_articles', 'articles_categories']) {
          assert.ok(inventory.some(row => row.relname === name), name)
        }
        console.log(JSON.stringify(inventory))
        if (populated) {
          await preparePostgresSearch({ url, schema: app.schema })
          assert.equal((await sql`SELECT count(*)::int AS n FROM pg_trigger
            WHERE tgrelid='articles_locales_records'::regclass AND tgname='tbd_search_sync'`)[0].n, 1)
          await sql`UPDATE articles_locales SET title='Reconciled' WHERE id='localized'`
          assert.equal((await sql`SELECT count(*)::int AS n FROM tbd_search.entries
            WHERE field='title' AND normalized='reconciled'`)[0].n, 1)
          assert.deepEqual([...await sql`SELECT category FROM articles WHERE id='source'`], [{ category: 'category' }])
          assert.deepEqual([...await sql`SELECT source_id,target_id,position FROM articles_articles`],
            [{ source_id: 'source', target_id: 'other', position: 0 }])
          assert.deepEqual([...await sql`SELECT illustration FROM articles_locales WHERE id='localized'`],
            [{ illustration: { model: 'assets', assetId: 'image', caption: 'Keep' } }])
          assert.deepEqual([...await sql`SELECT owner_id,locale,usage FROM aonida_media.media_reference WHERE asset_id='image'`],
            [{ owner_id: 'source', locale: 'en', usage: { caption: 'Keep' } }])
          assert.deepEqual([...await sql`SELECT snapshot FROM articles_revisions WHERE id='revision'`], [{ snapshot: { category: 'category' } }])
        }
        console.log('Verified reference migration on', populated ? 'populated history' : 'fresh history')
      } finally { await app.close(); await sql.close() }
    }, folder)
  }
} finally { await rm(folder, { recursive: true, force: true }) }
