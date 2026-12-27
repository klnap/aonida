import { randomBytes } from 'node:crypto'
import { cp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { Model, text } from '../src/models/declarations.js'
import { Module } from '../src/models/types.js'
import { createRegisteredMigrations, migrateRegisteredOwners } from '../src/database/postgres/registered-owners.js'
import { migrate, postgres } from '../src/database/postgres/index.js'
import { aonidaRepositoryRoot, migrationFolder, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('one independent encrypted history binds to each installation and converges', async () => {
  const fixture = await migrationFolder(undefined, true)
  const folder = join(fixture.folder, 'portable')
  const inventory = Module({
    name: 'inventory', migrations: 'owners/inventory',
    models: [Model({
      name: 'stock', localization: 'field',
      schema: {
        serial: text({ required: false, encrypted: true, unique: true }),
        warehouse: text({ required: false }),
        code: text({ required: false, encrypted: true }),
        label: text({ required: false, encrypted: true, localized: true, unique: true }),
      },
      indexes: [{ fields: ['warehouse', 'code'], unique: true }],
    })],
  })
  const config = () => ({ models: [], modules: [inventory], encryption: { key: randomBytes(32).toString('base64') } })
  try {
    await cp(join(aonidaRepositoryRoot, 'packages/create-aonida/starter/migrations'), folder, { recursive: true })
    for (const generate of [true, false]) await withDatabase(async url => {
      const current = config()
      const schema = compileAppSchema(current)
      await migrate({ url, folder })
      if (generate) {
        const files = await createRegisteredMigrations(schema, { url, folder })
        expect(files).toHaveLength(1)
        const source = await readFile(files[0]!, 'utf8')
        expect(source).toContain('@exact:')
        expect(source).not.toContain(schema.models[0]!.indexKeyId!)
        expect(source).not.toContain(current.encryption.key)
      }
      await migrateRegisteredOwners(schema, { url, folder })
      expect(await createRegisteredMigrations(schema, { url, folder })).toEqual([])
      await expect(migrateRegisteredOwners(compileAppSchema(config()), { url, folder })).rejects.toThrow()
      const services = await createAppServices({ ...current, database: postgres({ url }) })
      try {
        const { api } = services
        await services.project.initialize({ projectName: 'Inventory', locale: { code: 'pl' } })
        const data = { serial: 'one', warehouse: 'west', code: 'blue', label: 'spring' }
        const model = 'stock'
        const item = await api.create({ model, data, locale: 'pl' })
        expect((await api.find({ model, locale: 'pl', where: { code: { eq: 'blue' } } })).results).toMatchObject([{ id: item.id }])
        for (const duplicate of [{ serial: 'one' }, { warehouse: 'west', code: 'blue' }, { label: 'spring' }])
          await expect(api.create({ model, data: duplicate, locale: 'pl' })).rejects.toMatchObject({ code: 'UNIQUE_CONFLICT' })
      } finally { await services.close() }
    })
  } finally { await fixture.dispose() }
}, 60000)
