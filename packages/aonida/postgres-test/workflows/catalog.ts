import { Model, Operation } from 'aonida'
import { text } from 'aonida/fields'
import { z } from 'zod'
import { Step, Workflow } from './contracts.ts'

export const access = { permission: 'documents:read' } as const
const item = z.object({ title: z.string().min(1) })
const saved = z.object({ id: z.string(), version: z.number() })
export const catalog = ['article', 'product'].map(name =>
  Model({ name, localization: 'none', lifecycle: { drafts: true, revisions: true }, schema: { title: text({ required: false }) } }))
const create = (model: string) => Operation.mutation({
  name: model + '.draft', access, input: item, output: saved,
  async run({ ctx, input }) {
    const row = await ctx.documents.create({ model, data: input })
    return { id: row.id, version: row.version! }
  },
})
const draft = create('article'), product = create('product')
const publish = Operation.mutation({
  name: 'product.publish', access, input: saved, output: z.string(),
  async run({ ctx, input }) {
    const published = await ctx.documents.publish({ model: 'product', id: input.id, expectedVersion: input.version })
    return published.id
  },
})
export const actions = [draft, product, publish]
const fetchArticle = Step({
  name: 'article.fetch', mode: 'idempotent', input: z.string(), output: item,
  async run({ input }) { return { title: input.trim() } },
})
export const articles = Workflow({
  name: 'articles.import', version: 1, access, input: z.string(),
  async run({ input, step }) {
    const data = await step.run('fetch', fetchArticle, input)
    return step.run('draft', draft, data)
  },
})
export const products = Workflow({
  name: 'products.import', version: 1, access,
  input: z.array(z.object({ sku: z.string(), title: z.string(), publish: z.boolean() })),
  async run({ input, step }) {
    const ids = []
    for (const row of input) {
      const data = { title: row.title.trim().toUpperCase() }
      const result = await step.run('draft/' + row.sku, product, data)
      if (row.publish) ids.push(await step.run('publish/' + row.sku, publish, result))
    }
    return ids
  },
})
