import { MikroORM } from '@mikro-orm/postgresql'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { diffSchema, migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema, postgres } from '../src/database/postgres/index.js'
import { integer, Model, percentage, reference, text } from '../src/models/declarations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('association metadata uses stable pair occurrences and stays atomic on reorder or conflict', () => withDatabase(async (url, sql) => {
  const author = Model({ name: 'author', localization: 'none', schema: { title: text({ required: false }) } })
  const post = Model({ name: 'book', localization: 'none', lifecycle: { drafts: false, revisions: true }, schema: {
    authors: reference('author', { required: false, many: true, minItems: 1, maxItems: 4, fields: {
      contribution: percentage({ required: true }), pages: integer({ required: false, min: 1 }),
    } }),
  } })
  const models = [author, post]
  const schema = compilePostgresSchema(compileAppSchema({ models }))
  await migrate({ url, folder: playgroundMigrations })
  const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
  try { await orm.schema.create() } finally { await orm.close() }
  const plan = await diffSchema({ url, schema })
  await sql.begin(async transaction => {
    for (const statement of plan) await transaction.unsafe(statement)
  })
  expect(await diffSchema({ url, schema })).toEqual([])
  const app = await createAppServices({ models, database: postgres({ url }) })
  try {
    const target = async title => (await app.api.create({ model: 'author', data: { title } })).id
    const a = await target('First'), b = await target('Second')
    const row = (target, contribution) => ({ target, metadata: { contribution, pages: 5 } })
    const create = authors => app.api.create({ model: 'book', data: { authors } })
    await expect(create([row(a, 50), row(a, 50)])).rejects.toMatchObject({ validation: { reason: 'duplicateItem' } })
    await expect(create([row(a, 110)])).rejects.toThrow()
    const saved = await create([row(a, 40), row(b, 60)])
    const [first, second] = saved.authors
    const edges = () => sql`select field, target_id from book_author where source_id=${saved.id} order by target_id`
    const before = await edges()
    expect(before).toContainEqual({ field: 'authors[' + first.id + '].target', target_id: a })
    const update = authors => app.api.update({ model: 'book', id: saved.id, expectedVersion: saved.version, data: { authors } })
    const swapped = await update([second, first])
    expect(swapped.authors).toEqual([second, first])
    expect(await edges()).toEqual(before)
    await expect(update([first])).rejects.toThrow()
    expect((await app.api.findById({ model: 'book', id: saved.id })).authors).toEqual([second, first])
  } finally { await app.close() }
}), 60000)
