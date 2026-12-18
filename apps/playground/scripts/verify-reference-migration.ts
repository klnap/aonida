import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { SQL } from 'bun'
import { preparePostgresSearch, compilePostgresSchema, createMigration, diffSchema, migrate, postgres } from 'aonida/database/postgres'
import { createAppServices } from 'aonida/internal'
import { config } from '../config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

// Keep the generated manifest outside migrations/ so no ordinary migrate can discover it.
const folder = await mkdtemp(join(import.meta.dir, '../.reference-check-'))
try {
  await cp(join(import.meta.dir, '../migrations'), folder, { recursive: true })
  for (const populated of [false, true]) {
    await withIsolatedFixture(async ({ url }) => {
      const sql = new SQL(url)
      const app = await createAppServices({ ...config, database: postgres({ url }) })
      try {
        const schema = compilePostgresSchema(app.schema)
        const options = { url, schema, folder, name: 'reference_storage' }
        const history = async () => [...await sql`SELECT id,name,executed_at FROM mikro_orm_migrations ORDER BY id`]
        const before = await history()
        if (!populated) {
          const plan = await diffSchema(options)
          assert.equal(plan.length, 111)
          assert.ok(await createMigration(options))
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
        assert.equal(result.applied.length, 1)
        const after = await history()
        assert.deepEqual(after.slice(0, -1), before)
        assert.equal(after.at(-1).name, result.applied[0])
        assert.deepEqual((await migrate(options)).applied, [])
        assert.deepEqual(await history(), after)
        assert.deepEqual(await diffSchema(options), [])
        assert.equal(await createMigration(options), undefined)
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
    })
  }
} finally { await rm(folder, { recursive: true, force: true }) }
