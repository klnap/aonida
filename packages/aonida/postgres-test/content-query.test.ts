import { compileAppSchema, createAppServices } from 'aonida/internal'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { MikroORM } from '@mikro-orm/postgresql'
import { describe, expect, test } from 'vite-plus/test'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

describe('PostgreSQL public Content query semantics', () => {
  test('filters and counts references before stable pagination and projects only visible related records', async () => {
    await withDatabase(async (url) => {
      await migrate({ url, folder: playgroundMigrations })
      const models = [
        {
          id: 'query_authors',
          content: { public: true },
          localization: 'none',
          fields: [
            {
              name: 'name',
              type: 'text',
              content: { public: true, filter: ['equals'], sort: true },
            },
          ],
        },
        {
          id: 'query_articles',
          content: { public: true },
          localization: 'none',
          fields: [
            { name: 'title', type: 'text', content: { public: true, sort: true } },
            {
              name: 'author',
              type: 'relationship',
              relationTo: 'query_authors',
              content: { public: true, filter: ['equals', 'exists'] },
            },
            {
              name: 'reviewers',
              type: 'relationship',
              relationTo: 'query_authors',
              hasMany: true,
              content: { public: true, filter: ['equals', 'exists'] },
            },
          ],
        },
      ] as const
      const compiled = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({
        clientUrl: url,
        entities: buildEntitySchemas(compiled),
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
      try {
        const ada = await runtime.api.create({ model: 'query_authors', data: { name: 'Ada' } })
        const bob = await runtime.api.create({ model: 'query_authors', data: { name: 'Bob' } })
        const articles = await Promise.all([
          runtime.api.create({
            model: 'query_articles',
            data: { title: 'Same', author: ada.id, reviewers: [ada.id, bob.id] },
          }),
          runtime.api.create({
            model: 'query_articles',
            data: { title: 'Same', author: ada.id, reviewers: [ada.id] },
          }),
          runtime.api.create({
            model: 'query_articles',
            data: { title: 'Same', author: ada.id, reviewers: [bob.id] },
          }),
          runtime.api.create({
            model: 'query_articles',
            data: { title: 'Other', author: bob.id, reviewers: [ada.id, bob.id] },
          }),
        ])

        const whereAda = { author: { name: { equals: 'Ada' } } }
        const firstPage = (await runtime.content.query({
          operation: 'find',
          model: 'query_articles',
          where: whereAda,
          sort: 'title',
          select: { id: true, title: true, author: { name: true } },
          pagination: { mode: 'page', page: 1, limit: 2, includeTotal: true },
        })) as {
          items: { id: string; title: string; author: { name: string } }[]
          pageInfo: { total: number; hasNextPage: boolean }
        }
        const secondPage = (await runtime.content.query({
          operation: 'find',
          model: 'query_articles',
          where: whereAda,
          sort: 'title',
          select: { id: true },
          pagination: { mode: 'page', page: 2, limit: 2 },
        })) as { items: { id: string }[]; pageInfo: { hasNextPage: boolean } }
        const count = await runtime.content.query({
          operation: 'count',
          model: 'query_articles',
          where: whereAda,
        })
        const manyCount = await runtime.content.query({
          operation: 'count',
          model: 'query_articles',
          where: { reviewers: { some: { name: { equals: 'Ada' } } } },
        })

        const adaIds = articles
          .slice(0, 3)
          .map((article) => article.id)
          .sort()
        expect(firstPage).toMatchObject({ pageInfo: { total: 3, hasNextPage: true } })
        expect(firstPage.items.map((item) => item.id)).toEqual(adaIds.slice(0, 2))
        expect(
          firstPage.items.every((item) => item.title === 'Same' && item.author.name === 'Ada'),
        ).toBe(true)
        expect(secondPage.items.map((item) => item.id)).toEqual(adaIds.slice(2))
        expect(secondPage.pageInfo.hasNextPage).toBe(false)
        expect(count).toBe(3)
        expect(manyCount).toBe(3)
      } finally {
        await runtime.close()
      }
    })
  })
})
