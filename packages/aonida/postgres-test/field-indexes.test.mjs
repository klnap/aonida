import { diffSchema } from '../src/database/postgres/migrations.js'
import { MikroORM } from '@mikro-orm/postgresql'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { Model, text, integer, group, array } from '../src/models/declarations.js'
import { withDatabase } from '../../../tooling/testing/postgres/support.js'

function schema(indexes, extra = {}) {
  const product = Model({
    name: 'catalogItem', localization: 'field', indexes,
    schema: {
      brand: text({ required: false, index: true }), sku: text({ required: false }), serial: text({ required: false, unique: true, index: true }),
      label: text({ required: false, localized: true }), market: text({ required: false, localized: true }),
      metadata: group({ required: false, fields: { rank: integer({ required: false }) } }),
      ...extra,
    },
  })
  return compilePostgresSchema(compileAppSchema({ models: [product] }))
}

const declarations = [
  { fields: ['brand', 'sku'], unique: true },
  { fields: ['market', 'label'], unique: true },
  { fields: ['metadata.rank', 'createdAt'], where: { field: 'sku', exists: true } },
]

test('compiles ordered physical keys and rejects incompatible declarations', () => {
  const model = schema(declarations).models[0]
  expect(model.document.indexes.map(index => index.properties)).toEqual([['brand'], ['brand', 'sku'], ['metadata_rank', 'created_at']])
  expect(model.localized.indexes[0].properties).toEqual(['locale', 'market', 'label'])
  for (const indexes of [
    [{ fields: [] }], [{ fields: ['brand', 'label'] }], [{ fields: ['sku', 'sku'] }],
    [{ fields: ['missing'] }], [declarations[0], declarations[0]],
    [{ fields: ['sku'], where: { sql: 'true' } }],
    [{ fields: ['sku'], where: { field: 'label', exists: true } }],
  ]) expect(() => schema(indexes)).toThrow(/Index/)
  expect(() => schema([], { items: array({ index: true, fields: { total: integer() } }) })).toThrow(/Index/)
})

test('applies an additive migration, converges and enforces compound uniqueness under concurrent inserts', () =>
  withDatabase(async (url, sql) => {
    const open = indexes => MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema(indexes)), pool: { min: 0, max: 2 } })
    const initial = await open([])
    try { await initial.schema.create() } finally { await initial.close() }
    const orm = await open(declarations)
    try {
      const diff = () => orm.schema.getUpdateSchemaMigrationSQL({ wrap: false, safe: true, dropTables: false })
      const migration = await diff()
      expect(migration.up).toMatch(/create unique index|unique \(/i)
      const planMigration = () => diffSchema({ url, schema: schema(declarations) })
      const statements = await planMigration()
      expect(statements.length).toBeGreaterThan(0)
      for (const statement of statements) await sql.unsafe(statement)
      expect(await planMigration()).toEqual([])
      expect((await diff()).up.trim()).toBe('')
      const insert = id => sql`insert into catalog_item (id, brand, sku) values (${id}, 'AB', '42')`
      const results = await Promise.allSettled([insert('one'), insert('two')])
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      expect(results.find(result => result.status === 'rejected').reason.code).toBe('23505')
      await sql`insert into catalog_item (id, brand) values ('three', 'AB'), ('four', 'AB')`
      await sql`insert into catalog_item_locales (id, parent_id, locale, market, label) values ('l1','three','pl','EU','A'), ('l2','four','en','EU','A')`
      await expect(sql`insert into catalog_item_locales (id, parent_id, locale, market, label) values ('l3','four','pl','EU','A')`).rejects.toMatchObject({ code: '23505' })
      await sql`insert into catalog_item(id, brand, sku) select 'id' || i, 'brand' || i, 'sku' || i from generate_series(1,10000) i`
      await sql`analyze catalog_item`
      const plan = await sql`explain select id from catalog_item where brand='brand220' and sku='sku220'`
      expect(JSON.stringify(plan)).toMatch(/Index Scan|Bitmap Index Scan/)
    } finally { await orm.close() }
  }), 60000)

test('existing duplicate keys block migration and preserve both source rows', () =>
  withDatabase(async (url, sql) => {
    const apply = async indexes => {
      const statements = await diffSchema({ url, schema: schema(indexes) })
      await sql.begin(async transaction => {
        for (const statement of statements) await transaction.unsafe(statement)
      })
    }
    await apply([])
    await sql`insert into catalog_item (id, brand, sku) values ('a','AB','1'),('b','AB','1')`
    await expect(apply(declarations)).rejects.toMatchObject({ code: '23505' })
    expect(await sql`select id from catalog_item order by id`).toEqual([{ id: 'a' }, { id: 'b' }])
    expect(await diffSchema({ url, schema: schema([]) })).toEqual([])
  }), 60000)
