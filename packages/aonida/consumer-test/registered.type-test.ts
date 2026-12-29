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
    Model({ name: 'exhibit', schema: { weight: number({ required: false }), not: text({ required: false }) } }),
    Model({ name: 'folder', schema: { title: text({ required: false }), parent: reference('folder', { required: false }) } }),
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
await api.count({ model: 'exhibit', where: standaloneWhere('exhibit').and({ weight: { gte: 0 } }) })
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
void [name, count, bad]

await api.update({ model: 'article', id: 'a', data: { title: 'Updated' }, expectedVersion: 1 })
await api.delete({ model: 'article', id: 'a', expectedVersion: 2 })
// @ts-expect-error collection update requires a document ID
await api.update({ model: 'article', data: { title: 'Missing ID' } })
// @ts-expect-error undeclared field
await api.update({ model: 'article', id: 'a', data: { secret: true } })
// @ts-expect-error unknown model
await api.delete({ model: 'unknown', id: 'a' })
