import { MikroORM } from '@mikro-orm/postgresql'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { diffSchema, migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema, postgres } from '../src/database/postgres/index.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { catalog } from './field-consumer.mjs'

test('consumer field modules retain scalar storage, validation and typed query semantics', () => withDatabase(async url => {
  const definition = { models: [], modules: [catalog] }
  const compiled = compileAppSchema(definition)
  expect(compiled.models.find(model => model.id === 'venue').fields.find(field => field.name === 'code'))
    .toMatchObject({ dataType: 'string', rendererModule: 'catalog' })
  const schema = compilePostgresSchema(compiled)
  await migrate({ url, folder: playgroundMigrations })
  const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
  try { await orm.schema.create() } finally { await orm.close() }
  expect(await diffSchema({ url, schema })).toEqual([])
  const app = await createAppServices({ ...definition, database: postgres({ url }) })
  try {
    const create = (sku, code) => app.api.create({ model: 'venue', data: { sku, code } })
    await expect(create('example', '123')).rejects.toMatchObject({ validation: { path: 'document.code' } })
    const venue = await create(' ab-1 ', 'V123')
    expect(venue.sku).toBe('AB-1')
    await expect(create('AB-1', 'V124')).rejects.toMatchObject({ code: 'UNIQUE_CONFLICT' })
    const result = await app.api.find({ model: 'venue', where: { code: { eq: 'V123' } }, sort: 'code' })
    expect(result.results.map(item => item.id)).toEqual([venue.id])
  } finally { await app.close() }
}), 60000)
