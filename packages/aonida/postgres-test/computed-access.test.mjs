import { MikroORM } from '@mikro-orm/postgresql'
import { createAppServices } from '../src/application/app-services.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { expect, test } from 'vite-plus/test'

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
        await api.update({ model: 'writers', id: lead.id, locale: 'en', data: { listed: false } })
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
