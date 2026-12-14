import {
  defineConfig, defineEvent, defineField, defineJob, defineModel, defineModule, integer, reference, text, richText,
  createApp, localStorage,
  array, blocks, decimal, defineOperation, group, media, table,
} from 'aonida'
import type { App, Model } from 'aonida'
import { defineDashboardExtension, defineWidget } from 'aonida/dashboard'
import { createClient, pagination } from '@aonida/sdk'
import { z } from 'zod'

const article = defineModel({
  name: 'article',
  fields: {
    title: text({ required: true }),
    rank: integer({ min: 0 }),
    body: richText(),
    destination: reference({ to: ['article', 'page'], many: true }),
  },
})
const name: 'article' = article.name
const models: readonly Model[] = [article, defineModel({ name: 'homepage', single: true, fields: { title: text() } })]
void [name, models]
// @ts-expect-error unknown option
text({ required: true, requred: true })
// @ts-expect-error incompatible numeric option
integer({ min: 'one' })
// @ts-expect-error reference targets must be nonempty
reference({ to: [] })
// @ts-expect-error legacy weak edges are not declarations
reference({ to: 'page', weak: true })
// @ts-expect-error redundant model identity
defineModel({ name: 'article', id: 'article', fields: {} })

const catalog = defineModule({ name: 'catalog', models: [article], modules: { optional: ['media'] } })
const config = defineConfig({ database: { url: 'postgres://localhost/example' }, modules: [catalog] })
const moduleName: 'catalog' = config.modules[0].name
void moduleName
// @ts-expect-error obsolete dependency key
defineModule({ name: 'catalog', dependencies: [] })
// @ts-expect-error typo in configuration
defineConfig({ database: { url: 'postgres://localhost/example' }, moduels: [] })
// @ts-expect-error obsolete target key
reference({ to: 'author', relationTo: 'author' })
const targets: readonly ['article', 'page'] = reference({ to: ['article', 'page'] }).targets
const required: true = text({ required: true }).required
void [targets, required]

const input = z.object({ id: z.string() })
const eventName: 'article.opened' = defineEvent({ name: 'article.opened', schema: input }).name
const jobName: 'article.index' = defineJob({
  name: 'article.index', input,
  async run({ input }) {
    const id: string = input.id
    return { id }
  },
}).name
void [eventName, jobName]
// @ts-expect-error positional events were removed
defineEvent('article.opened', input)

async function namedStorage() {
  const app = await createApp(defineConfig({
    database: { url: 'postgres://localhost/example' },
    providers: { storage: { default: localStorage(), backups: localStorage({ id: 'backups' }) } },
  }))
  await app.storage.use('backups').stat('report.pdf')
  // @ts-expect-error no implicit provider fallback
  app.storage.use('missing')
}
void namedStorage

const product = defineModel({
  name: 'product', label: 'Products',
  fields: {
    title: text({ required: true }), price: integer(), category: reference({ to: 'category' }),
    images: media({ many: true }), cover: media(), specs: table(),
    details: group({ fields: { weight: decimal({ scale: 2 }) } }),
    lines: array({ fields: { title: text() } }),
    body: blocks({ blocks: [{ id: 'hero', fields: { heading: text() } }] }),
  },
})
const productCreated = defineEvent({ name: 'catalog.productCreated', schema: input })
const createProduct = defineOperation({
  name: 'catalog.createProduct', input: z.object({ title: z.string() }),
  access: { permission: 'catalog:createProduct' },
  run: ({ input, app }) => app.api.create({ model: 'product', data: input }),
})
const operationName: 'catalog.createProduct' = createProduct.name
const syncProducts = defineJob({
  name: 'catalog.syncProducts', input,
  async run({ input, app, ctx }) {
    await app.storage.exists(input.id)
    return { attempt: ctx.attempt }
  },
})
const products = defineModule({
  name: 'products', modules: { required: ['catalog'] }, models: [product], operations: [createProduct],
  events: [productCreated], subscriptions: [app => app.events.on(productCreated, ({ payload }) => { void payload.id })],
  jobs: [syncProducts, defineJob({ name: 'catalog.refresh', input, async run({ ctx }) { ctx.signal.throwIfAborted() } })],
})
async function documents() {
  const app = await createApp(defineConfig({ database: config.database, modules: [products, catalog] }))
  const named = await app.api.execute('catalog.createProduct', { title: 'Ready' })
  const createdId: string = named.id
  // @ts-expect-error a registered operation requires its declared input
  await app.api.execute('catalog.createProduct', { title: false })
  // @ts-expect-error misspelled registered name
  await app.api.execute('catalog.cretaeProduct', { title: 'Ready' })
  const base: App = app
  await base.ready()
  await app.jobs.enqueue('catalog.syncProducts', { id: 'item' })
  await app.jobs.schedule('catalog.refresh', { id: 'item' }, new Date())
  // @ts-expect-error unregistered job
  await app.jobs.enqueue('catalog.missing', { id: 'item' })
  // @ts-expect-error scheduling requires the declared input
  await app.jobs.schedule('catalog.refresh', { id: 1 }, new Date())
  // @ts-expect-error invalid batch payload
  await app.jobs.batch([{ name: 'catalog.syncProducts', input: { id: false } }])
  await app.api.find({ model: 'product', where: { 'details.weight': { gte: '2.40' } }, sort: ['details.weight'] })
  // @ts-expect-error publication status has a dedicated query argument
  await app.api.find({ model: 'product', sort: ['status'] })
  // @ts-expect-error exact decimals have string operands
  await app.api.find({ model: 'product', where: { 'details.weight': { eq: 2.4 } } })
  const found = await app.api.find({ model: 'product', where: { price: { gte: 0 } }, select: { title: true }, sort: ['-price'] })
  const title: string | null | undefined = found.docs[0]?.title
  // @ts-expect-error omitted from selection
  found.docs[0]?.price
  const created = await app.api.create({ model: 'product', data: { title: 'Blue', details: { weight: '1.20' } } })
  await app.api.create({ model: 'product', data: { body: [{ type: 'hero', heading: 'Title' }] } })
  // @ts-expect-error block fields retain their inferred types
  await app.api.create({ model: 'product', data: { body: [{ type: 'hero', heading: 42 }] } })
  // @ts-expect-error managed Media requires a model and asset ID
  await app.api.create({ model: 'product', data: { cover: 'key' } })
  // @ts-expect-error polymorphic target must be registered in the declaration
  await app.api.create({ model: 'article', data: { destination: [{ model: 'product', id: 'key' }] } })
  const price: number | null | undefined = created.price
  // @ts-expect-error not a registered model
  await app.api.find({ model: 'missing' })
  // @ts-expect-error misspelled field
  await app.api.find({ model: 'product', select: { title: true, typo: true } })
  // @ts-expect-error field from another model
  await app.api.find({ model: 'product', sort: ['rank'] })
  // @ts-expect-error wrong filter operand
  await app.api.find({ model: 'product', where: { price: { eq: 'invalid' } } })
  // @ts-expect-error wrong data type
  await app.api.create({ model: 'product', data: { price: 'invalid' } })
  // @ts-expect-error wrong nested field
  await app.api.create({ model: 'product', data: { details: { typo: 'bad' } } })
  // @ts-expect-error payload must match event schema
  await app.events.emit(productCreated, { id: 1 })
  void [title, price]
}
void [documents, operationName]
// @ts-expect-error id is not a module declaration name
defineModule({ id: 'catalog' })
// @ts-expect-error event contracts use schema
defineEvent({ name: 'catalog.created', input })
// @ts-expect-error deletion policies are not a field option
reference({ to: 'product', onDelete: 'cascade' })

async function registeredExtensions() {
  const item = defineModel({ name: 'item', fields: { score: { type: 'customScore' }, body: blocks({ blocks: ['notice'] }) } })
  const extras = defineModule({
    name: 'extras',
    fields: [defineField({ type: 'customScore', dataType: 'number', referenceFree: true })],
    blocks: [{ id: 'notice', fields: [{ name: 'heading', type: 'text' }] }],
    extensions: [{ model: 'item', fields: [{ name: 'featured', type: 'checkbox' }] }],
  })
  const app = await createApp(defineConfig({ database: config.database, models: [item], modules: [extras] }))
  const row = await app.api.create({ model: 'item', data: { score: 2, featured: true, body: [{ type: 'notice', heading: 'Title' }] } })
  const score: number | null | undefined = row.score
  const heading: string | null | undefined = row.body?.[0]?.heading
  await app.api.find({ model: 'item', where: { score: { gte: 1 }, featured: { eq: true } }, select: { featured: true } })
  // @ts-expect-error registered scalar inputs follow their logical data type
  await app.api.create({ model: 'item', data: { score: '2' } })
  // @ts-expect-error registered blocks have known fields
  await app.api.create({ model: 'item', data: { body: [{ type: 'notice', heading: false }] } })
  // @ts-expect-error extensions participate in filter checking
  await app.api.find({ model: 'item', where: { featured: { eq: 'yes' } } })
}

async function consumerResultContracts(app: Awaited<ReturnType<typeof createApp<typeof config>>>) {
  const result = await app.api.find({ model: 'article', select: { title: true } })
  const title: string | null | undefined = result.docs[0]?.title
  // @ts-expect-error a collection can be empty, and a field may be absent from an existing document
  const requiredTitle: string = result.docs[0]?.title
  // @ts-expect-error selection does not return the unselected rank field
  result.docs[0]?.rank
  void [title, requiredTitle]
}

function extensionContracts() {
  const operationOutput = z.object({ id: z.string() })
  const operation = defineOperation({
    name: 'catalog.lookup', input, output: operationOutput, access: { permission: 'human' },
    async run({ input }) { return { id: input.id } },
  })
  const name: 'catalog.lookup' = operation.name
  void name
  defineOperation({
    name: 'catalog.invalidLookup', input, output: operationOutput, access: { permission: 'human' },
    // @ts-expect-error a declared string result cannot be replaced by a number
    async run() { return { id: 1 } },
  })
}
void [consumerResultContracts, extensionContracts]

function dashboardConsumer() {
  const widget = defineWidget({
    id: 'notes', zone: 'document.after',
    component: ({ context }) => {
      const stage: 'draft' | 'published' | undefined = context.stage
      // @ts-expect-error a widget need not be attached to a document
      const documentId: string = context.documentId
      void [stage, documentId]
      return null
    },
  })
  const extension = defineDashboardExtension({ id: 'editor', module: 'catalog', widgets: [widget] })
  const module: 'catalog' = extension.module
  const zone: 'document.after' = widget.zone
  void [module, zone]
}

async function sdkConsumer() {
  const shape = { fields: [], search: false, searchFields: [], publishing: false, localization: 'none' } as const
  const schema = { cursor: false, locales: [], models: [
    { ...shape, id: 'article', single: false }, { ...shape, id: 'homepage', single: true },
  ] } as const
  const client = createClient<typeof schema>({ url: 'https://example.test' })
  const page = pagination.pages({ limit: 5 })
  const limit: 5 = page.limit
  const result = await client.query({ queries: {
    articles: { model: 'article', pagination: page },
    total: { model: 'article', operation: 'count' },
  } })
  const total: number = result.total
  // @ts-expect-error a count is a number, while a list has items and page metadata
  const articles: number = result.articles
  // @ts-expect-error a singleton cannot be queried with the collection method
  await client.find({ model: 'homepage' })
  // @ts-expect-error request options do not accept write-only fields
  await client.find({ model: 'article', data: {} })
  void [limit, total, articles]
}
void [dashboardConsumer, sdkConsumer]
