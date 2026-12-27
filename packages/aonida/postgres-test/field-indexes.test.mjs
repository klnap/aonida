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
      brand: text({ index: true }), sku: text(), serial: text({ unique: true, index: true }),
      label: text({ localized: true }), market: text({ localized: true }),
      metadata: group({ schema: { rank: integer() } }),
      ...extra,
    },
  })
  return compilePostgresSchema(compileAppSchema({ models: [product] }))
}

const declarations = [
  { on: ['brand', 'sku'], unique: true },
  { on: ['market', 'label'], unique: true },
  { on: ['metadata.rank', 'createdAt'], where: { field: 'sku', exists: true } },
]

test('compiles ordered physical keys and rejects incompatible declarations', () => {
  const model = schema(declarations).models[0]
  expect(model.document.indexes.map(index => index.properties)).toEqual([['brand'], ['brand', 'sku'], ['metadata_rank', 'created_at']])
  expect(model.localized.indexes[0].properties).toEqual(['locale', 'market', 'label'])
  for (const indexes of [
    [{ on: [] }], [{ on: ['brand', 'label'] }], [{ on: ['sku', 'sku'] }],
    [{ on: ['missing'] }], [declarations[0], declarations[0]],
    [{ on: ['sku'], where: { sql: 'true' } }],
    [{ on: ['sku'], where: { field: 'label', exists: true } }],
  ]) expect(() => schema(indexes)).toThrow(/Index/)
  expect(() => schema([], { items: array({ index: true, schema: { total: integer() } }) })).toThrow(/Index/)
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
      const indexes = await sql`select i.indisvalid, i.indisunique, pg_get_indexdef(i.indexrelid) as definition,
        pg_get_expr(i.indpred, i.indrelid) as predicate
        from pg_index i where i.indrelid = 'catalog_item'::regclass`
      expect(indexes.some(i => i.indisvalid && i.indisunique && i.definition.includes('(brand, sku)'))).toBe(true)
      expect(indexes.some(i => i.indisvalid && i.definition.includes('(metadata_rank, created_at)') &&
        i.predicate?.includes('sku IS NOT NULL'))).toBe(true)
      const identity = await sql`select a.attname from pg_constraint c
        join pg_attribute a on a.attrelid=c.conrelid and a.attnum=any(c.conkey)
        where c.conrelid='catalog_item'::regclass and c.contype='p'`
      expect(identity.map(row => row.attname)).toEqual(['id'])
      const insert = id => sql`insert into catalog_item (id, brand, sku) values (${id}, 'AB', '42')`
      const results = await Promise.allSettled([insert('one'), insert('two')])
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      expect(results.find(result => result.status === 'rejected').reason.code).toBe('23505')
      await sql`insert into catalog_item (id, brand) values ('three', 'AB'), ('four', 'AB')`
      await sql`insert into catalog_item_locales (id, parent_id, locale, market, label) values ('l1','three','pl','EU','A'), ('l2','four','en','EU','A')`
      await expect(sql`insert into catalog_item_locales (id, parent_id, locale, market, label) values ('l3','four','pl','EU','A')`).rejects.toMatchObject({ code: '23505' })
      await sql`insert into catalog_item(id, brand, sku) select 'id' || i, 'brand' || i, 'sku' || i from generate_series(1,10000) i`
      await sql`analyze catalog_item`
      const plan = await sql`explain (analyze, buffers) select id from catalog_item where brand='brand220' and sku='sku220'`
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
