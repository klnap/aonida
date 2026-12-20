import { MikroORM } from '@mikro-orm/postgresql'
import { createAppServices } from '../src/application/app-services.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'

const models = [
  {
    id: 'writers',
    localization: 'field',
    access: { read: { listed: { eq: true } } },
    fields: [
      { name: 'listed', type: 'checkbox', localized: false },
      { name: 'name', type: 'text', localized: true },
    ],
  },
  {
    id: 'stories',
    localization: 'field',
    fields: [
      { name: 'title', type: 'text', localized: true },
      { name: 'lead', type: 'relationship', relationTo: 'writers', localized: true },
      {
        name: 'credits',
        type: 'relationship',
        relationTo: 'writers',
        hasMany: true,
        localized: true,
      },
      {
        name: 'byline',
        type: 'computed',
        localized: true,
        resultType: 'string',
        expression: { op: 'lookup', relation: 'lead', field: 'name' },
      },
      {
        name: 'leadCount',
        type: 'computed',
        localized: true,
        resultType: 'number',
        expression: { op: 'aggregate', relation: 'lead', operation: 'count' },
      },
      {
        name: 'contributors',
        type: 'computed',
        localized: true,
        resultType: 'number',
        expression: { op: 'aggregate', relation: 'credits', operation: 'count' },
      },
    ],
  },
]
test(
  'computed credits and bylines honor each reader, locale, record and dependency independently',
  () =>
    withDatabase(async (url) => {
      await migrate({ url, folder: playgroundMigrations })
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({
        clientUrl: url,
        entities: buildEntitySchemas(schema),
        pool: { min: 0, max: 2 },
      })
      try {
        await orm.schema.create()
      } finally {
        await orm.close()
      }
      const runtime = await createAppServices({
        models,
        database: postgres({ url, maxConnections: 4 }),
      })
      const { api } = runtime
      try {
        const writer = (name, listed) =>
          api.create({ model: 'writers', locale: 'en', data: { name, listed } })
        const lead = await writer('Alice', true)
        const hidden = await writer('Private', false)
        const english = await writer('Bob', true)
        await api.createLocale({
          expectedVersion: lead.version,
          model: 'writers',
          id: lead.id,
          locale: 'pl',
          data: { name: 'Alicja' },
        })
        const story = await api.create({
          model: 'stories',
          locale: 'en',
          data: { title: 'News', lead: lead.id, credits: [lead.id, hidden.id, english.id] },
        })
        await api.createLocale({
          expectedVersion: story.version,
          model: 'stories',
          id: story.id,
          locale: 'pl',
          data: { title: 'Wieści', lead: lead.id, credits: [lead.id] },
        })
        const grants = [
          'model.stories',
          'field.stories.lead',
          'field.stories.leadCount',
          'field.stories.credits',
          'field.stories.byline',
          'field.stories.contributors',
          'model.writers',
          'field.writers.name',
        ]
        const read = (id, locale, omit, locales = '*') =>
          api.findById({
            model: 'stories',
            id: story.id,
            locale,
            context: {
              actor: { type: 'user', id },
              authorization: {
                superAdmin: false,
                roles: ['reader'],
                models: '*',
                locales,
                permissions: grants.filter((g) => g !== omit).map((g) => g + ':read'),
              },
            },
          })
        const [en, pl, restricted] = await Promise.all([
          read('editor', 'en'),
          read('translator', 'pl', undefined, ['pl']),
          read('guest', 'en', 'model.writers'),
        ])
        expect(en).toMatchObject({ leadCount: 1, byline: 'Alice', contributors: 2 })
        expect(pl).toMatchObject({ byline: 'Alicja', contributors: 1 })
        expect.soft(restricted).toMatchObject({ leadCount: 0, byline: null, contributors: 0 })
        expect
          .soft(await read('limited', 'en', 'field.stories.lead'))
          .toMatchObject({ leadCount: 0 })
        expect(await read('limited', 'en', 'field.writers.name')).toMatchObject({
          leadCount: 1,
          byline: null,
          contributors: 2,
        })
        expect(await read('limited', 'en', 'field.stories.credits')).toMatchObject({
          byline: 'Alice',
          contributors: 0,
        })
        expect(await read('limited', 'pl', undefined, ['en'])).toMatchObject({
          byline: null,
          contributors: 0,
        })
        // A list owns its read-only snapshot. Both the visibility count and
        // the byline read Alice, but the storage lookup runs just once.
        const list = () => api.find({ model: 'stories', locale: 'en' })
        const query = Client.prototype.query
        const loads = []
        let metadata = 0
        const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (...args) {
          const text = typeof args[0] === 'string' ? args[0] : args[0].text
          if (text.includes('SELECT settings.project_name')) metadata++
          if (text.includes('AS parent_row') && text.includes('writers')) loads.push(text)
          return Reflect.apply(query, this, args)
        })
        try {
          expect((await list()).results[0]).toMatchObject({ byline: 'Alice', contributors: 2 })
          expect(loads).toHaveLength(3)
          expect(metadata).toBe(1)
          await Promise.all([list(), list()])
          expect(loads).toHaveLength(9)
          await runtime.database.readDocumentSnapshot(async db => {
            const target = { model: 'writers', id: lead.id, locale: 'en' }
            const [a, b] = await Promise.all([db.getDocumentWithLocale(target), db.getDocumentWithLocale(target)])
            a.localeDocument.data.name = 'modified'
            expect(b.localeDocument.data.name).toBe('Alice')
            expect((await db.getDocumentWithLocale(target)).localeDocument.data.name).toBe('Alice')
            expect(loads).toHaveLength(10)
            expect((await db.getDocumentWithLocale({ ...target, locale: 'pl' })).localeDocument.data.name).toBe('Alicja')
            expect(loads).toHaveLength(11)
          })
        } finally { spy.mockRestore() }
        await api.update({ atomic: true, model: 'writers', id: lead.id, locale: 'en', data: { listed: false } })
        expect((await list()).results[0]).toMatchObject({ byline: null, contributors: 1 })
        expect(await read('editor', 'en')).toMatchObject({
          leadCount: 0,
          byline: null,
          contributors: 1,
        })
      } finally {
        await runtime.close()
      }
    }),
  60000,
)
