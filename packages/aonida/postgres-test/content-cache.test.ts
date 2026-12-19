import { expect, test } from 'vite-plus/test'
import { MikroORM } from '@mikro-orm/postgresql'
import { compileAppSchema } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { compilePostgresSchema, postgres, migrate, diffSchema } from '../src/database/postgres/index.js'
import { provisionCache } from '../src/database/postgres/content-cache.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

const models = [
  { id: 'authors', localization: 'none' as const, content: { public: true }, fields: [{ name: 'name', type: 'text' as const, content: { public: true } }] },
  { id: 'briefs', localization: 'field' as const, content: { public: true }, lifecycle: { drafts: true, revisions: true },
    fields: [{ name: 'title', type: 'text' as const, localized: true, content: { public: true } },
      { name: 'author', type: 'relationship' as const, relationTo: 'authors', localized: false, content: { public: true } },
      { name: 'privateNote', type: 'text' as const, localized: false }] },
]
const schema = compileAppSchema({ models })
const physical = compilePostgresSchema(schema)
async function install(url: string) {
  await migrate({ url, folder: playgroundMigrations })
  const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(physical) })
  try { await orm.schema.create() } finally { await orm.close() }
}

test('cache provisioning, rollback, bulk versions and missing trigger detection', async () => {
  await withDatabase(async (url, sql) => {
    await install(url)
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const db = await postgres({ url }).initialize(schema)
    try {
      const current = () => db.content!.version!(['authors', 'briefs'])
      await provisionCache(url, schema)
      const empty = await current()
      expect(empty).toBeTruthy()
      await expect(sql.begin(async tx => {
        await tx`INSERT INTO authors (id,name) VALUES ('one','First')`
        expect(await current()).toBe(empty)
        throw new Error('rollback')
      })).rejects.toThrow('rollback')
      expect(await current()).toBe(empty)
      await sql`INSERT INTO authors(id,name) SELECT i::text,'Item' FROM generate_series(1,100) i`
      expect(await current()).not.toBe(empty)
      expect(await sql`SELECT model FROM aonida_cache.versions WHERE slot>=0`).toHaveLength(1)
      const populated = await current()
      await provisionCache(url, schema)
      expect(await current()).not.toBe(populated)
      expect(await diffSchema({ url, schema: physical })).toEqual([])
      await sql`ALTER TABLE authors DISABLE TRIGGER aonida_cache_version`
      expect(await current()).toBeUndefined()
    } finally { await db.close() }
  })
}, 30000)
