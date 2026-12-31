import {
  api,
  jobs,
  modules,
  storage,
  workflows,
  Config,
  Job,
  Model,
  Module,
  Operation,
  Workflow,
  localStorage,
  where,
  whereFor,
  type Actor,
} from 'aonida'
import { number, reference, text } from 'aonida/fields'
import { z } from 'zod'

const access = { permission: 'documents:read' } as const
const input = z.object({ id: z.string() })
const config = Config({
  database: { url: 'postgres://localhost/example' },
  models: [
    Model({ name: 'article', schema: { title: text({ required: false }), slug: text({ required: false }) } }),
    Model({ name: 'exhibit', schema: { weight: number({ required: false }), amount: number({ required: false }), material: text({ required: false }), not: text({ required: false }) } }),
    Model({ name: 'folder', schema: {
      title: text({ required: false }),
      parent: reference('folder', { required: false }),
      children: reference('folder', { required: false, many: true }),
      related: reference(['article', 'folder'], { required: false }),
    } }),
  ],
  providers: { storage: { backups: localStorage({ id: 'backups' }) } },
  modules: [
    Module({
      name: 'catalog',
      api: () => ({ count: () => 1 }),
      operations: [
        Operation.mutation({ name: 'catalog.read', input, access, run: ({ input }) => input.id }),
      ],
      jobs: [Job({ name: 'catalog.sync', input, async run() {} })],
      workflows: [
        Workflow({
          name: 'catalog.copy',
          input,
          version: 1,
          access,
          async run({ input }) {
            return input.id
          },
        }),
      ],
    }),
  ],
})
declare module 'aonida' {
  interface RegisteredApplication {
    config: typeof config
  }
}

declare const actor: Actor
const count: number = modules.get('catalog').count()
const articleWhere = where('article')
const composed = articleWhere.and(
  { title: { contains: 'gold' } },
  articleWhere.or({ slug: { startsWith: 'modern-' } }, { title: { containsInsensitive: 'museum' } }),
  articleWhere.not({ title: { eq: 'archived' } }),
)
await api.find({ model: 'article', where: composed })
const standaloneWhere = whereFor<typeof config>()
await api.find({ model: 'folder', where: { children: { some: { parent: { title: { eq: 'Root' } } } } } })
// @ts-expect-error a collection requires exactly one quantifier
await api.count({ model: 'folder', where: { children: { none: {}, every: {} } } })
// @ts-expect-error nested conditions use the target model
await api.count({ model: 'folder', where: { children: { every: { weight: { gt: 0 } } } } })
await api.count({ model: 'exhibit', where: standaloneWhere('exhibit').and({ weight: { gte: 0 } }) })
await api.aggregate({ model: 'exhibit', aggregate: 'sum', field: 'amount', where: { weight: { gte: 10 } } })
const grouped = api.aggregate({ model: 'exhibit', aggregate: 'avg', field: 'weight', dimension: 'material' })
const scalar = api.aggregate({ model: 'exhibit', aggregate: 'countDistinct', field: 'material' })
const children = api.aggregate({ model: 'folder', aggregate: 'count', dimension: 'children' })
const groupedBuckets: Promise<readonly { readonly key: string | number | boolean | null; readonly value: number | string | null }[]> = grouped
const scalarValue: Promise<number | string | null> = scalar
const relationshipBuckets: Promise<readonly { readonly key: string | number | boolean | null; readonly value: number | string | null }[]> = children
// @ts-expect-error a grouped measure returns buckets
const groupedScalar: Promise<number | string | null> = grouped
// @ts-expect-error an ungrouped measure returns one scalar
const scalarBuckets: Promise<readonly { readonly key: string | number | boolean | null; readonly value: number | string | null }[]> = scalar
await api.aggregate({ model: 'exhibit', aggregate: 'count', where: { material: { eq: 'gold' } } })
// @ts-expect-error polymorphic references cannot be aggregate dimensions
await api.aggregate({ model: 'folder', aggregate: 'count', dimension: 'related' })
// @ts-expect-error numeric measures require a numeric model field
await api.aggregate({ model: 'exhibit', aggregate: 'sum', field: 'material' })
// @ts-expect-error aggregate fields must exist on the selected model
await api.aggregate({ model: 'exhibit', aggregate: 'countDistinct', field: 'missing' })
// @ts-expect-error count does not take a measure field
await api.aggregate({ model: 'exhibit', aggregate: 'count', field: 'amount' })
// @ts-expect-error framework context is supplied internally
await api.aggregate({ model: 'exhibit', aggregate: 'count', context: {} })
await api.find({ model: 'exhibit', where: { not: { contains: 'reserved' } } })
await api.find({ model: 'folder', where: { parent: { eq: 'parent-id' } } })
// @ts-expect-error a model field named not retains its scalar condition contract
standaloneWhere('exhibit').not({ weight: { eq: 3 } })
// @ts-expect-error unknown local predicate field
await api.find({ model: 'article', where: { missing: { eq: 'value' } } })
// @ts-expect-error field values keep their inferred scalar type
await api.find({ model: 'exhibit', where: { weight: { eq: 'heavy' } } })
// @ts-expect-error string operations do not apply to a numeric field
await api.find({ model: 'exhibit', where: { weight: { contains: 'heavy' } } })
const id: string = await api.execute('catalog.read', { id: '1' })
const hit = await api.search({ model: 'article', query: 'example' })
const name: 'article' | undefined = hit.results[0]?.model
for await (const row of api.paginate({
  model: 'article',
  select: { title: true },
  pagination: { mode: 'cursor' },
})) {
  const title: string | null | undefined = row.title
  // @ts-expect-error projection excludes slug
  row.slug
  void title
}
await jobs.enqueue('catalog.sync', { id })
await workflows.start('catalog.copy', { id }, { actor })
storage.use('backups')
// @ts-expect-error unregistered model
await api.find({ model: 'other' })
// @ts-expect-error unknown field
await api.find({ model: 'article', select: { missing: true } })
// @ts-expect-error wrong input
await api.execute('catalog.read', { id: false })
// @ts-expect-error unknown peer
modules.get('orders')
// @ts-expect-error wrong return type
const bad: string = modules.get('catalog').count()
// @ts-expect-error invalid job argument
await jobs.enqueue('catalog.sync', { id: false })
// @ts-expect-error invalid workflow input
await workflows.start('catalog.copy', { id: false }, { actor })
// @ts-expect-error unknown provider
storage.use('other')
void [name, count, bad, groupedBuckets, scalarValue, groupedScalar, scalarBuckets]

await api.update({ model: 'article', id: 'a', data: { title: 'Updated' }, expectedVersion: 1 })
await api.delete({ model: 'article', id: 'a', expectedVersion: 2 })
// @ts-expect-error collection update requires a document ID
await api.update({ model: 'article', data: { title: 'Missing ID' } })
// @ts-expect-error undeclared field
await api.update({ model: 'article', id: 'a', data: { secret: true } })
// @ts-expect-error unknown model
await api.delete({ model: 'unknown', id: 'a' })
