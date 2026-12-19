import { createQueryId, PostgresQueryCompiler } from 'kysely'
import { expect, test } from 'vite-plus/test'
import { postgresDocuments } from '../../../../modules/content/postgres/documents.js'
import { compileAppSchema } from '../../application/app-services.js'
import { compilePostgresSchema } from './schema.js'
import type { Executor } from './types.js'

function fixture() {
  const { models } = compilePostgresSchema(compileAppSchema({
    models: [{ id: 'products', localization: 'none', fields: [{ name: 'title', type: 'text' }] }],
  }))
  const statements: string[] = []
  const executor: Executor = {
    async execute(query) {
      const { sql } = new PostgresQueryCompiler().compileQuery(query.toOperationNode(), createQueryId())
      statements.push(sql)
      return sql.includes('total_docs') ? [{ total_docs: 100000 }] : []
    },
  }
  const database = postgresDocuments(executor, new Map(models.map(item => [item.model.id, item])),
    work => work(executor), {
      async read() { throw new Error('Unlocalized reads must not load project locales') },
    } as unknown as Parameters<typeof postgresDocuments>[3], {} as Parameters<typeof postgresDocuments>[4])
  return { database, statements }
}

test('count-only requests read the filtered total without fetching documents', async () => {
  const { database, statements } = fixture()
  const result = await database.findDocuments({ model: 'products', limit: 0, offset: 0, sort: [] })
  expect(result).toEqual({ records: [], totalDocs: 100000 })
  expect(statements).toHaveLength(1)
  expect(statements[0]).toContain('content_trash')
})

test('deep offset limits the input to JSON conversion and retains the outer ordering', async () => {
  const { database, statements } = fixture()
  await database.findDocuments({ model: 'products', limit: 10, offset: 99990,
    sort: [{ path: ['title'], localized: false, direction: 'desc' }] })
  expect(statements).toHaveLength(2)
  expect(statements[1]).toMatch(/to_jsonb.*FROM \(SELECT p\.\* .*ORDER BY .* DESC LIMIT .* OFFSET .*\) AS p ORDER BY .* DESC/)
})

test('a filtered empty first page needs no second scan, but later pages retain the total', async () => {
  const { database, statements } = fixture()
  const input = { model: 'products', limit: 1, offset: 0, sort: [],
    where: { kind: 'condition' as const, path: ['title'], localized: false, operator: 'eq' as const, value: 'absent' } }
  expect(await database.findDocuments(input)).toEqual({ records: [], totalDocs: 0 })
  expect(statements).toHaveLength(1)
  expect(statements[0]).not.toContain('absent')
  expect(await database.findDocuments({ ...input, offset: 4 })).toEqual({ records: [], totalDocs: 100000 })
  expect(statements).toHaveLength(3)
})
