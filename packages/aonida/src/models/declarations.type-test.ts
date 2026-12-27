import { Config, Event, FieldType, Job, Model, Module, createApp, localStorage, Operation, redisCache } from 'aonida'
import { select, computed, measurement, boolean, integer, reference, text, richText, array, blocks, decimal, group, media, table } from 'aonida/fields'
import type { App } from 'aonida'
import { createClient, pagination } from '@aonida/sdk'
import { z } from 'zod'

const article = Model({
  name: 'article',
  search: { fields: { title: 'high', body: 'low' } },
  dashboard: { search: { exclude: ['rank'] } },
  lifecycle: { actions: { create: false, delete: false, duplicate: true, update: true } },
  schema: {
    title: text({ required: true }),
    rank: integer({ required: false, min: 0 }),
    body: richText({ required: false }),
    destination: reference(['article', 'page'], { required: false, many: true }),
  },
})
const weight: 'high' = article.search.fields.title
void weight
// @ts-expect-error search weights are named levels
Model({ name: 'badSearch', schema: { title: text({ required: false }) }, search: { fields: { title: 3 } } })
// @ts-expect-error per-field search configuration is not a field option
text({ search: true })
const name: 'article' = article.name
const models: readonly Model[] = [article, Model({ singleton: true, name: 'homepage', lifecycle: { actions: { unpublish: false } }, schema: { title: text({ required: false }) } })]
void [name, models]
// @ts-expect-error lifecycle actions are static booleans
Model({ name: 'badAction', schema: { title: text({ required: false }) }, lifecycle: { actions: { delete: () => false } } })
// @ts-expect-error singleton actions do not coerce strings
Model({ singleton: true, name: 'badSingle', schema: { title: text({ required: false }) }, lifecycle: { actions: { create: 'false' } } })
// @ts-expect-error read is an access control concern
Model({ name: 'badRead', schema: { title: text({ required: false }) }, lifecycle: { actions: { read: true } } })
// @ts-expect-error unknown option
text({ required: true, requred: true })
// @ts-expect-error incompatible numeric option
integer({ min: 'one' })
// @ts-expect-error reference targets must be nonempty
reference([])
// @ts-expect-error legacy weak edges are not declarations
reference('page', { weak: true })
// @ts-expect-error redundant model identity
Model({ name: 'article', id: 'article', schema: {} })

const minimal = Config({ models: [article] })
const defaultPaths: ['/dashboard', '/api'] = [minimal.dashboard.path, minimal.api.path]
void defaultPaths
const deployed = Config({
  models: [article], modules: [Module({ name: 'editorial' })],
  dashboard: { path: '/studio/' }, api: { path: '/backend' },
  providers: { cache: redisCache({ url: 'redis://localhost', namespace: 'publisher', secret: 'x'.repeat(32) }) },
  defaults: { models: { localized: true, singleton: false, retention: { revisions: { limit: 100, maxAge: '180d' } } } },
})
const namesAndPaths: ['article', 'article', 'editorial', '/studio', '/backend'] = [
  minimal.models[0].name, deployed.models[0].name, deployed.modules[0].name, deployed.dashboard.path, deployed.api.path,
]
void namesAndPaths
// @ts-expect-error a deployment path must be a string
Config({ api: { path: false } })

const catalog = Module({ name: 'catalog', models: [article], modules: { optional: ['media'] } })
const config = Config({ database: { url: 'postgres://localhost/example' }, modules: [catalog] })
const moduleName: 'catalog' = config.modules[0].name
void moduleName
// @ts-expect-error obsolete dependency key
Module({ name: 'catalog', dependencies: [] })
// @ts-expect-error typo in configuration
Config({ database: { url: 'postgres://localhost/example' }, moduels: [] })
// @ts-expect-error obsolete target key
reference('author', { relationTo: 'author' })
const targets: readonly ['article', 'page'] = reference(['article', 'page']).targets
const required: true = text({ required: true }).required
void [targets, required]

const input = z.object({ id: z.string() })
const eventName: 'article.opened' = Event({ name: 'article.opened', schema: input }).name
const jobName: 'article.index' = Job({
  name: 'article.index', input,
  async run({ input }) {
    const id: string = input.id
    return { id }
  },
}).name
void [eventName, jobName]
// @ts-expect-error positional events were removed
Event('article.opened', input)

async function namedStorage() {
  const app = await createApp(Config({
    database: { url: 'postgres://localhost/example' },
    providers: { storage: { default: localStorage(), backups: localStorage({ id: 'backups' }) } },
  }))
  await app.storage.use('backups').stat('report.pdf')
  // @ts-expect-error no implicit provider fallback
  app.storage.use('missing')
}
void namedStorage

const product = Model({
  name: 'product', label: 'Products',
  schema: {
    title: text({ required: true }), price: integer({ required: false }), category: reference('category', { required: false }),
    images: media({ required: false, many: true }), cover: media({ required: false }), specs: table({ required: false }),
    details: group({ required: false, fields: { weight: decimal({ required: false, scale: 2 }) } }),
    lines: array({ required: false, fields: { title: text({ required: false }) } }),
    body: blocks({ required: false, blocks: [{ id: 'hero', fields: { heading: text({ required: false }) } }] }),
  },
})
const productCreated = Event({ name: 'catalog.productCreated', schema: input })
const createProduct = Operation.mutation({
  name: 'catalog.createProduct', input: z.object({ title: z.string() }),
  access: { permission: 'catalog:createProduct' },
  run: ({ input, app }) => app.api.create({ model: 'product', data: input }),
})
const operationName: 'catalog.createProduct' = createProduct.name
const syncProducts = Job({
  name: 'catalog.syncProducts', input,
  async run({ input, app, ctx }) {
    await app.storage.exists(input.id)
    return { attempt: ctx.attempt }
  },
})
const products = Module({
  name: 'products', modules: { required: ['catalog'] }, models: [product], operations: [createProduct],
  events: [productCreated], subscriptions: [app => app.events.on(productCreated, ({ payload }) => { void payload.id })],
  jobs: [syncProducts, Job({ name: 'catalog.refresh', input, async run({ ctx }) { ctx.signal.throwIfAborted() } })],
})
async function documents() {
  const app = await createApp(Config({ database: config.database, modules: [products, catalog] }))
  const named = await app.api.execute('catalog.createProduct', { title: 'Ready' })
  const createdId: string = named.id
  // @ts-expect-error a registered operation requires its declared input
  await app.api.execute('catalog.createProduct', { title: false })
  // @ts-expect-error misspelled registered name
  await app.api.execute('catalog.cretaeProduct', { title: 'Ready' })
  const base: App = app
  const url: string = await base.withRequest(new Request('https://example.test/'), ({ request, auth }) => {
    void auth.user
    return request.url
  })
  void url
  // @ts-expect-error a background execution has no request
  await app.run(context => context.request)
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
  const single = await app.api.search({ model: 'product', query: 'blue' })
  const singleModel: 'product' | undefined = single.results[0]?.model
  const selected = ['article', 'product'] as const
  const multiple = await app.api.search({ model: selected, query: 'blue' })
  const selectedModel: 'article' | 'product' | undefined = multiple.results[0]?.model
  const all = await app.api.search({ query: 'blue' })
  const allModel: 'article' | 'product' | undefined = all.results[0]?.model
  void [singleModel, selectedModel, allModel]
  const matches = await app.api.search({ model: ['product'], query: 'blue' })
  const hitModel: 'product' | undefined = matches.results[0]?.model
  void hitModel
  // @ts-expect-error global search can only select registered models
  await app.api.search({ model: ['unregistered'], query: 'blue' })
  // @ts-expect-error a single identifier must also be registered
  await app.api.search({ model: 'unregistered', query: 'blue' })
  // @ts-expect-error the plural selector is not a search option
  await app.api.search({ models: ['product'], query: 'blue' })
  // @ts-expect-error callers cannot elevate their search scope
  await app.api.search({ query: 'blue', scope: 'admin' })
  // @ts-expect-error internal ranking scores are not an application contract
  matches.results[0]?.relevance
  const found = await app.api.find({ model: 'product', search: 'blue', where: { price: { gte: 0 } }, select: { title: true }, sort: ['-price'] })
  const title: string | null | undefined = found.results[0]?.title
  // @ts-expect-error omitted from selection
  found.results[0]?.price
  const created = await app.api.create({ model: 'product', data: { title: 'Blue', details: { weight: '1.20' } } })
  await app.api.create({ model: 'product', data: { title: 'Blue', body: [{ type: 'hero', heading: 'Title' }] } })
  // @ts-expect-error block fields retain their inferred types
  await app.api.create({ model: 'product', data: { title: 'Blue', body: [{ type: 'hero', heading: 42 }] } })
  // @ts-expect-error managed Media requires a model and asset ID
  await app.api.create({ model: 'product', data: { title: 'Blue', cover: 'key' } })
  // @ts-expect-error polymorphic target must be registered in the declaration
  await app.api.create({ model: 'article', data: { title: 'Blue', destination: [{ model: 'product', id: 'key' }] } })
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
  await app.api.create({ model: 'product', data: { title: 'Blue', price: 'invalid' } })
  // @ts-expect-error wrong nested field
  await app.api.create({ model: 'product', data: { title: 'Blue', details: { typo: 'bad' } } })
  // @ts-expect-error payload must match event schema
  await app.events.emit(productCreated, { id: 1 })
  void [title, price]
}
void [documents, operationName]
// @ts-expect-error id is not a module declaration name
Module({ id: 'catalog' })
// @ts-expect-error event contracts use schema
Event({ name: 'catalog.created', input })
// @ts-expect-error deletion policies are not a field option
reference('product', { onDelete: 'cascade' })

async function registeredExtensions() {
  const item = Model({ name: 'item', schema: { score: { type: 'customScore' }, body: blocks({ required: false, blocks: ['notice'] }) } })
  const extras = Module({
    name: 'extras',
    fields: [FieldType({ type: 'customScore', dataType: 'number', referenceFree: true })],
    blocks: [{ id: 'notice', fields: { heading: text() } }],
    extensions: [{ model: 'item', fields: { featured: boolean() } }],
  })
  const app = await createApp(Config({ database: config.database, models: [item], modules: [extras] }))
  const row = await app.api.create({ model: 'item', data: { score: 2, featured: true, body: [{ type: 'notice', heading: 'Title' }] } })
  const score: number | null | undefined = row.score
  const heading: string | null | undefined = row.body?.[0]?.heading
  await app.api.find({ model: 'item', where: { score: { gte: 1 }, featured: { eq: true } }, select: { featured: true } })
  // @ts-expect-error registered scalar inputs follow their logical data type
  await app.api.create({ model: 'item', data: { score: '2', featured: true } })
  // @ts-expect-error a module block requires its declared heading
  await app.api.create({ model: 'item', data: { score: 2, featured: true, body: [{ type: 'notice' }] } })
  // @ts-expect-error registered blocks have known fields
  await app.api.create({ model: 'item', data: { score: 2, featured: true, body: [{ type: 'notice', heading: false }] } })
  // @ts-expect-error extensions participate in filter checking
  await app.api.find({ model: 'item', where: { featured: { eq: 'yes' } } })
}

async function consumerResultContracts(app: Awaited<ReturnType<typeof createApp<typeof config>>>) {
  for await (const item of app.api.paginate({ model: 'article', select: { title: true } })) {
    const text: string | null | undefined = item.title
    // @ts-expect-error iteration preserves the field projection
    item.rank
    void text
  }
  const result = await app.api.find({ model: 'article', select: { title: true } })
  const title: string | null | undefined = result.results[0]?.title
  // @ts-expect-error a collection can be empty, and a field may be absent from an existing document
  const requiredTitle: string = result.results[0]?.title
  // @ts-expect-error selection does not return the unselected rank field
  result.results[0]?.rank
  void [title, requiredTitle]
}

function extensionContracts() {
  const operationOutput = z.object({ id: z.string() })
  const operation = Operation.mutation({
    name: 'catalog.lookup', input, output: operationOutput, access: { permission: 'human' },
    async run({ input }) { return { id: input.id } },
  })
  const name: 'catalog.lookup' = operation.name
  void name
  // @ts-expect-error a declared string result cannot be replaced by a number
  Operation.mutation({
    name: 'catalog.invalidLookup', input, output: operationOutput, access: { permission: 'human' },
    async run() { return { id: 1 } },
  })
}
void [consumerResultContracts, extensionContracts]

async function sdkConsumer() {
  const shape = { fields: [], search: false, searchFields: [], publishing: false, lifecycle: { drafts: false, revisions: false }, localization: 'none' } as const
  const field = { type: 'text', dataType: 'string', localized: false, nullable: false, required: true, filterable: false, filter: [], sort: false } as const
  const schema = { cursor: true, locales: [], models: [
    { ...shape, id: 'product', single: false, search: true, searchFields: ['name'], fields: [
      { ...field, name: 'name' }, { ...field, name: 'thumbnail', type: 'media' },
      { ...field, name: 'price', type: 'number', dataType: 'number' },
      { ...field, name: 'active', type: 'boolean', dataType: 'boolean', filterable: true, filter: ['equals'] },
    ] },
    { ...shape, id: 'article', single: false, search: true, searchFields: ['title'], fields: [
      { ...field, name: 'title' }, { ...field, name: 'slug' }, { ...field, name: 'cover', type: 'media' },
    ] },
    { ...shape, id: 'author', single: false, search: true, searchFields: ['name'] },
    { ...shape, id: 'homepage', single: true },
  ] } as const
  const client = createClient<typeof schema>({ url: 'https://example.test' })
  await client.search({ query: 'christmas' })
  await client.search({ query: 'christmas', model: 'article' })
  await client.search({ query: 'christmas', model: ['article', 'product'] })
  const dynamic = await client.search({ query: 'christmas', model: 'article', highlight: Boolean(Date.now()) })
  void dynamic.results[0]?.meta?.highlights.title
  const website = await client.search({ query: 'christmas', highlight: true, model: {
    product: { select: { name: true, thumbnail: true, price: true }, where: { active: { eq: true } } },
    article: { select: { title: true, slug: true, cover: true } },
  }, pagination: { limit: 20, total: true } })
  for (const hit of website.results) {
    const label: string = hit.model === 'product' ? hit.data.name : hit.data.title
    const matched: boolean | undefined = hit.meta.highlights[hit.model === 'product' ? 'name' : 'title']?.[0]?.matched
    // @ts-expect-error a predicate does not project the filtered field
    hit.data.active
    void label
    void matched
  }
  const shop = await client.search({ query: 'christmas', highlight: true, groupBy: 'model', model: {
    product: { select: { name: true, thumbnail: true }, pagination: { mode: 'cursor', limit: 12 } },
    article: { select: { title: true, slug: true }, pagination: { page: 1, limit: 5 } },
  } })
  const after = shop.pagination.product.nav.cursors.next
  if (after) await client.search({ query: 'christmas', highlight: true, groupBy: 'model', model: {
    product: { select: { name: true, thumbnail: true }, pagination: { mode: 'cursor', limit: 12, after } },
  } })
  void shop.meta.highlights.article[0]?.title
  const groups = await client.search({ query: 'blue', groupBy: 'model', model: {
    article: { pagination: { mode: 'cursor', total: true } }, author: { pagination: false },
  } })
  const next: string | null = groups.pagination.article.nav.cursors.next
  const disabled: false = groups.pagination.author
  const count: number = groups.pagination.article.total.items
  // @ts-expect-error cursor totals have no page count
  groups.pagination.article.total.pages
  for await (const batch of client.paginate({ model: 'article', pagination: { mode: 'cursor' } }).pages()) {
    const continuation: string | null = batch.pagination.nav.cursors.next
    // @ts-expect-error only numbered windows report ranges
    batch.pagination.range
    void continuation
  }
  void [next, disabled, count]
  const page = pagination.pages({ limit: 5 })
  const limit: 5 = page.limit
  const result = await client.query({ queries: {
    articles: { model: 'article', pagination: page, search: 'architecture' },
    authors: { model: 'author', search: 'architecture' },
    total: { model: 'article', operation: 'count' },
  } })
  const total: number = result.total
  // @ts-expect-error a count is a number, while a list has items and page metadata
  const articles: number = result.articles
  // @ts-expect-error public search cannot select an administrative scope
  await client.find({ model: 'article', search: 'blue', scope: 'admin' })
  // @ts-expect-error a singleton cannot be queried with the collection method
  await client.find({ model: 'homepage' })
  // @ts-expect-error request options do not accept write-only fields
  await client.find({ model: 'article', data: {} })
  void [limit, total, articles]
}
void sdkConsumer

const homepage = Model({ singleton: true, name: 'homepage', schema: { featured: boolean({ required: false, defaultValue: false }) } })
const editorial = [article] as const
const registered = Config({ database: config.database, models: [...editorial, homepage] })
const collectionKind: false | undefined = registered.models[0].singleton
const singletonKind: true = registered.models[1].singleton
const fieldName: 'featured' = homepage.fields[0]!.name
const initial: false = homepage.fields[0]!.defaultValue
const target: 'author' = reference('author', { required: true }).relationTo
void [collectionKind, singletonKind, fieldName, initial, target]
// @ts-expect-error cardinality is selected by the declaration
Model({ name: 'article', single: true, schema: {} })
// @ts-expect-error only collections support uploads
Model({ singleton: true, name: 'homepage', upload: true, schema: {} })
// @ts-expect-error declare the target once
reference('author', { to: 'page' })
// @ts-expect-error module contributions use keyed fields
Module({ name: 'extra', extensions: [{ model: 'article', fields: [{ name: 'title', type: 'text' }] }] })

Model({
  name: 'typedChecks',
  schema: {
    title: text({ required: false, validate: ({ schema }) => schema.min(3).refine(async value => value.trim() !== '') }),
    rank: integer({ required: false, validate: ({ schema }) => schema.positive() }),
    // @ts-expect-error numeric validation has no string methods
    invalidRank: integer({ required: false, validate: ({ schema }) => schema.trim() }),
  },
})

Model({
  name: 'inventory',
  schema: {
    sku: text({ required: false, immutable: true, defaultValue: ({ actor, locale }) => actor.id ?? locale }),
    // @ts-expect-error structural defaults cannot invent persistent row IDs
    variants: array({ required: false, fields: { code: text({ required: false }) }, defaultValue: [] }),
    // @ts-expect-error initializer must be synchronous
    invalid: text({ required: false, defaultValue: async () => 'late' }),
  },
})

Model({
  name: 'indexedProducts',
  indexes: [{ fields: ['brand', 'sku'], unique: true }],
  schema: { brand: text({ required: false, index: true }), sku: text({ required: false }) },
})
// @ts-expect-error unknown root index field
Model({ name: 'badIndex', indexes: [{ fields: ['missing'] }], schema: { sku: text({ required: false }) } })
// @ts-expect-error structural rows use uniqueBy
array({ unique: true, fields: { sku: text() } })

import { convert } from 'aonida/units'
const mass = measurement({ unit: 'kg', units: ['mg', 'g', 'kg', 'oz', 'lb'], precision: 3, min: 0, index: true })
const originalUnit: 'kg' = mass.unit
const pounds: string = convert('22', originalUnit, 'lb', { precision: 2 })
void pounds
// @ts-expect-error Packaging quantities are not conversion units.
measurement({ unit: 'box' })
// @ts-expect-error The reference unit must be declared.
measurement({})

reference('author', { many: true, fields: { role: text(), pages: integer({ min: 1 }) } })
// @ts-expect-error Association metadata belongs to a to-many relationship.
reference('author', { fields: { role: text() } })
// @ts-expect-error An association row has one target model.
reference(['user', 'author'], { many: true, fields: { role: text() } })

const choices = select({ options: ['author', 'editor'] })
const role: 'author' | 'editor' = choices.options[0]!.value
void role
select({ dependsOn: ['country'], options: async ({ document, actor, signal }) =>
  actor.id && document.country === 'PL' && !signal?.aborted ? ['Warsaw'] : [] })
// @ts-expect-error Static choices cannot register source dependencies.
select({ dependsOn: ['country'], options: ['Warsaw'] })

import { defineUnitFamily } from 'aonida/units'
const reels = defineUnitFamily('film.v1', { frame: '1', reel: '2400' })
Model({ name: 'film', schema: { length: reels.measurement({ required: false, unit: 'frame', index: true }) } })
// @ts-expect-error a unit must belong to this module family
reels.measurement({ unit: 'kg' })

// A reusable declaration must infer callbacks even without a surrounding model.
const normalizedSku = text({ required: true, normalize: value => value.replaceAll(' ', '-') })
const requiredSku: true = normalizedSku.required
const editorialTitle = text({
  validate: ({ schema, warning, info }) => schema.superRefine(value => {
    if (value.length > 60) warning('Long title')
    if (!value.includes(' ')) info('Review the headline')
  }),
})
void [requiredSku, editorialTitle]

import { email, telephone } from 'aonida/fields'
const customer = Model({
  name: 'customer',
  encrypted: true,
  schema: {
    firstName: text({ required: false }),
    lastName: text({ required: false }),
    email: email({ required: true, unique: true }),
    phone: telephone({ required: false }),
    internalNotes: text({ required: false, sensitive: true }),
    publicName: text({ required: false, encrypted: false }),
  },
})
Config({ models: [customer], encryption: { key: process.env.AONIDA_ENCRYPTION_KEY! } })
Config({ models: [customer], encryption: {
  activeKey: 'next',
  keys: { default: process.env.OLD_KEY!, next: process.env.NEW_KEY! },
  indexKey: process.env.OLD_KEY!,
} })

async function independentApps() {
  const exhibit = Model({ name: 'exhibit', allowExtensions: ['museum', 'loans'], schema: { title: text() } })
  const inventory = exhibit.extend({ schema: { inventoryNumber: text({ required: false }) } })
  const atlas = Module({ name: 'atlas', models: [exhibit] })
  const museum = Module({ name: 'museum', modules: { required: ['atlas'] }, extensions: [inventory] })
  const base = await createApp(Config({ modules: [atlas] }))
  const local = await createApp(Config({ modules: [atlas], extensions: [inventory] }))
  const packaged = await createApp(Config({ modules: [museum, atlas] }))
  const input = { model: 'exhibit', data: { title: 'Vase', inventoryNumber: 'A01' } } as const
  await local.api.create(input)
  await packaged.api.create(input)
  // @ts-expect-error a separate app does not inherit extension fields
  await base.api.create({ model: 'exhibit', data: { title: 'Vase', inventoryNumber: 'A01' } })
  // @ts-expect-error the extension is typed through its module
  await packaged.api.create({ model: 'exhibit', data: { title: 'Vase', inventoryNumber: 23 } })
}
void independentApps

const canonicalInvoice = Model({
  name: 'invoice',
  schema: {
    title: text().trim().min(1).max(200).regex(/^[A-Z]/).refine(async value => value !== 'Duplicate'),
    subtitle: text().nullable(),
    price: decimal().optional(),
    paid: boolean().default(false),
    lines: array({ fields: { count: integer().min(1), notes: text().nullish() } }),
  },
})
Config({ models: [canonicalInvoice] })
// @ts-expect-error a decimal is a precision-preserving string
decimal().default(2.5)
// @ts-expect-error text normalization must return a string
text().transform(value => value.length)
// @ts-expect-error numeric fields do not have string validators
integer().regex(/a/)

async function strictWrites() {
  const app = await createApp(Config({ models: [canonicalInvoice] }))
  const data = { title: 'Example', subtitle: null, lines: [{ count: 3 }] }
  await app.api.create({ model: 'invoice', data })
  // @ts-expect-error a nullable field still requires a key
  await app.api.create({ model: 'invoice', data: { title: 'Example', lines: [] } })
  // @ts-expect-error optional exact decimal excludes explicit null
  await app.api.create({ model: 'invoice', data: { ...data, price: null } })
  // @ts-expect-error required row values cannot be omitted
  await app.api.create({ model: 'invoice', data: { ...data, lines: [{}] } })
  // @ts-expect-error required text is not nullable
  await app.api.create({ model: 'invoice', data: { ...data, title: null } })
  const drafts = await createApp(Config({ defaults: { models: { lifecycle: { drafts: true } } }, models: [canonicalInvoice] }))
  await drafts.api.create({ model: 'invoice', data: {} })
}
void strictWrites

async function lifecycleContracts() {
  const account = Model({ name: 'account', lifecycle: { revisions: true }, schema: { name: text() } })
  const post = Model({ name: 'post', lifecycle: { drafts: true, actions: { delete: false } }, schema: { body: text() } })
  const app = await createApp(Config({ models: [account, post, homepage] }))
  await app.api.get({ model: 'homepage' })
  const record = await app.api.findById({ model: 'account', id: 'key' })
  const name: string | null | undefined = record?.name
  const postRecord = await app.api.findOne({ model: 'post', where: { body: { eq: 'text' } } })
  void [name, postRecord?.body]
  // @ts-expect-error a collection has no singleton read
  await app.api.get({ model: 'post' })
  // @ts-expect-error reads preserve model identity
  await app.api.findById({ model: 'unknown', id: 'key' })
  // @ts-expect-error fields are scoped to one model
  postRecord?.name
  // @ts-expect-error count uses the same filter as find
  await app.api.count({ model: 'account', where: { body: { eq: 'text' } } })
  await app.api.findRevisions({ model: 'account', id: 'key' })
  await app.api.publish({ model: 'post', id: 'key' })
  await app.api.create({ model: 'post', duplicate: true, data: {} })
  // @ts-expect-error history-only models cannot duplicate drafts
  await app.api.create({ model: 'account', duplicate: true, data: { name: 'copy' } })
  // @ts-expect-error editorial operations are unavailable on history-only models
  await app.api.publish({ model: 'account', id: 'key' })
  // @ts-expect-error no history for this model
  await app.api.findRevisions({ model: 'post', id: 'key' })
  // @ts-expect-error disabled action
  await app.api.delete({ model: 'post', id: 'key' })
  // @ts-expect-error singleton cannot be deleted
  await app.api.delete({ model: 'homepage', id: 'key' })
  // @ts-expect-error singleton is initialized by update
  await app.api.create({ model: 'homepage', data: {} })
}

async function inheritedDefaultsContracts() {
  const article = Model({ name: 'defaultedArticle', schema: { title: text() } })
  const isolated = Model({ name: 'isolatedArticle', inheritDefaults: false, localized: true, schema: { title: text() } })
  const app = await createApp(Config({
    defaults: { models: { singleton: true, localized: false, lifecycle: { revisions: true }, retention: { revisions: { limit: 100, maxAge: '180d' } } } },
    models: [article, isolated],
  }))
  await app.api.get({ model: 'defaultedArticle' })
  // @ts-expect-error a singleton inherited from defaults is initialized by update
  await app.api.create({ model: 'defaultedArticle', data: { title: 'Draft' } })
  await app.api.create({ model: 'isolatedArticle', data: { title: 'Article' } })
  // @ts-expect-error unsupported retention duration units are rejected
  Model({ name: 'invalidRetention', retention: { revisions: { limit: 2, maxAge: '2months' } }, schema: {} })
  const legacy = await createApp(Config({
    defaults: { model: { localization: 'field', lifecycle: { drafts: true } } },
    models: [Model({ name: 'legacyDefaultArticle', schema: { title: text() } })],
  }))
  await legacy.api.create({ model: 'legacyDefaultArticle', data: { title: 'Field localized' } })
  const moduleOnly = await createApp(Config({
    defaults: { models: { singleton: true } },
    modules: [
      Module({ name: 'defaultsModule', inheritDefaults: true, models: [Model({ name: 'moduleSingleton', schema: { title: text() } })] }),
      Module({ name: 'isolatedModule', models: [Model({ name: 'moduleCollection', schema: { title: text() } })] }),
    ],
  }))
  await moduleOnly.api.get({ model: 'moduleSingleton' })
  // @ts-expect-error opted-in module inherits singleton cardinality
  await moduleOnly.api.create({ model: 'moduleSingleton', data: {} })
  await moduleOnly.api.create({ model: 'moduleCollection', data: { title: 'Article' } })
  // @ts-expect-error isolated modules keep collection cardinality
  await moduleOnly.api.get({ model: 'moduleCollection' })
}
void inheritedDefaultsContracts
void lifecycleContracts

const formSchema = z.object({
  title: text().trim().min(1).inputSchema,
  amount: decimal().nullable().inputSchema,
  paid: boolean().default(false).inputSchema,
})
const formData: z.input<typeof formSchema> = { title: 'Book', amount: null }
// @ts-expect-error a nullable input is still required
const missingAmount: z.input<typeof formSchema> = { title: 'Book' }
// @ts-expect-error exact decimals accept strings, never floating point amounts
const floatingAmount: z.input<typeof formSchema> = { title: 'Book', amount: 0.1 }
void [formData, missingAmount, floatingAmount]

async function nestedContracts() {
  const page = Model({
    name: 'page',
    schema: {
      address: group({ required: false, fields: { street: text(), city: text() } }),
      rank: computed({ resultType: 'number', expression: { op: 'literal', valueType: 'number', value: 1 } }),
      layout: blocks({ blocks: [{ id: 'hero', fields: { title: text() } }] }),
    },
  })
  const app = await createApp(Config({ models: [page] }))
  const address = { street: 'Main', city: 'Rome' }
  const layout = [{ type: 'hero', title: 'Intro' }] as const
  const created = await app.api.create({ model: 'page', data: { address, layout } })
  const rank: number | null | undefined = created.rank
  void rank
  // @ts-expect-error computed fields are read-only
  await app.api.create({ model: 'page', data: { address, layout, rank: 2 } })
  // @ts-expect-error a required child also constrains an optional group
  await app.api.create({ model: 'page', data: { layout } })
  // @ts-expect-error new blocks must include required children
  await app.api.create({ model: 'page', data: { address, layout: [{ type: 'hero' }] } })
  await app.api.update({ model: 'page', id: 'key', data: { address: { city: 'Venice' } } })
  // @ts-expect-error a replacement block is a complete row
  await app.api.update({ model: 'page', id: 'key', data: { layout: [{ type: 'hero' }] } })
  const drafts = await createApp(Config({ defaults: { models: { lifecycle: { drafts: true } } }, models: [page, canonicalInvoice] }))
  await drafts.api.create({ model: 'page', data: { address: { city: 'Rome' }, layout: [{ type: 'hero' }] } })
  await drafts.api.update({ model: 'invoice', id: 'key', data: { lines: [{}] } })
  // @ts-expect-error draft rows still have known field types
  await drafts.api.create({ model: 'page', data: { layout: [{ type: 'hero', title: 2 }] } })
}
void nestedContracts

async function localeContracts() {
  const local = Model({ name: 'local', localization: true, lifecycle: { actions: { delete: false } }, schema: { title: text() } })
  const shared = Model({ name: 'shared', lifecycle: { drafts: true }, schema: { title: text() } })
  const locked = Model({ name: 'locked', localization: 'field', lifecycle: { revisions: true, actions: { update: false } }, schema: { title: text() } })
  const app = await createApp(Config({ models: [local, shared, locked], defaults: { models: { localized: false } } }))
  await app.api.createLocale({ model: 'local', id: 'key', locale: 'pl', data: { title: 'Książka' } })
  await app.api.getTranslations({ model: 'locked', id: 'key' })
  await app.api.publish({ model: 'shared', id: 'key' })
  // @ts-expect-error inherited shared scope has no translations
  await app.api.getTranslations({ model: 'shared', id: 'key' })
  // @ts-expect-error publishAll requires localization
  await app.api.publishAll({ model: 'shared', id: 'key', expectedVersion: 1 })
  // @ts-expect-error deleting a locale also needs the delete action
  await app.api.deleteLocale({ model: 'local', id: 'key', locale: 'pl' })
  // @ts-expect-error adding a locale requires the update action
  await app.api.createLocale({ model: 'locked', id: 'key', locale: 'pl', data: {} })
  // @ts-expect-error restoring requires update in addition to restore
  await app.api.restoreRevision({ model: 'locked', id: 'key', revisionId: 'old' })
  // @ts-expect-error lifecycle metadata is for publishing models
  await app.api.getLifecycleMetadata({ model: 'local', ids: ['key'] })
}
void localeContracts
