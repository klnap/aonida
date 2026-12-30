import { compileAppSchema, createAppServices } from 'aonida/internal'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { createContentHTTPAPI } from '../src/api/content-api.js'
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
            { name: 'title', type: 'text', required: false, content: { public: true, sort: true } },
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
          runtime.api.create({
            model: 'query_articles',
            data: { author: bob.id, reviewers: [] },
          }),
        ])

        const http = createContentHTTPAPI(
          runtime,
          { actor: async () => ({ status: 'unauthenticated' }) },
          (actor, source, work) => runtime.execution.run({ context: { source } }, () => work(actor)),
        )
        const publicOrder = async (sort: string) => {
          const response = await http.request('/api/content/v1/query', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              operation: 'find',
              model: 'query_articles',
              sort,
              select: { id: true, title: true },
            }),
          })
          expect(response.status).toBe(200)
          return (await response.json() as { results: { id: string; title: string | null }[] }).results
        }
        const ascendingNullFirst = await publicOrder('title:nulls-first')
        const ascendingNullLast = await publicOrder('title:nulls-last')
        const descendingNullFirst = await publicOrder('-title:nulls-first')
        const descendingNullLast = await publicOrder('-title:nulls-last')
        const nullArticle = articles[4]!
        expect(ascendingNullFirst[0]).toMatchObject({ id: nullArticle.id, title: null })
        expect(ascendingNullLast.at(-1)).toMatchObject({ id: nullArticle.id, title: null })
        expect(descendingNullFirst[0]).toMatchObject({ id: nullArticle.id, title: null })
        expect(descendingNullLast.at(-1)).toMatchObject({ id: nullArticle.id, title: null })
        expect(ascendingNullFirst.find(item => item.title !== null)?.title).toBe('Other')
        expect(descendingNullFirst.find(item => item.title !== null)?.title).toBe('Same')

        const whereAda = { author: { name: { equals: 'Ada' } } }
        const firstPage = (await runtime.content.query({
          operation: 'find',
          model: 'query_articles',
          where: whereAda,
          sort: 'title',
          select: { id: true, title: true, author: { name: true } },
          pagination: { mode: 'page', page: 1, limit: 2, total: true },
        })) as {
          results: { id: string; title: string; author: { name: string } }[]
          pagination: { total: { items: number }; nav: { has: { next: boolean } } }
        }
        const secondPage = (await runtime.content.query({
          operation: 'find',
          model: 'query_articles',
          where: whereAda,
          sort: 'title',
          select: { id: true },
          pagination: { mode: 'page', page: 2, limit: 2 },
        })) as { results: { id: string }[]; pagination: { nav: { has: { next: boolean } } } }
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
        expect(firstPage).toMatchObject({ pagination: { total: { items: 3 }, nav: { has: { next: true } } } })
        expect(firstPage.results.map((item) => item.id)).toEqual(adaIds.slice(0, 2))
        expect(
          firstPage.results.every((item) => item.title === 'Same' && item.author.name === 'Ada'),
        ).toBe(true)
        expect(secondPage.results.map((item) => item.id)).toEqual(adaIds.slice(2))
        expect(secondPage.pagination.nav.has.next).toBe(false)
        expect(count).toBe(3)
        expect(manyCount).toBe(3)
      } finally {
        await runtime.close()
      }
    })
  })
})
