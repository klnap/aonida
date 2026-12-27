import { z } from 'zod'
import { Module } from './module-definition.js'
import { expect, test } from 'vite-plus/test'
import { normalizeAssetUsage } from '../../../modules/media/usage.js'
import { compileAppSchema } from '../application/app-services.js'
import { array, decimal, integer, Model, group, media, reference, richText, table, text } from './declarations.js'

test('normalizes keyed fields and regions through the model compiler', () => {
  const page = Model({
    singleton: true,
    name: 'homepage', schema: { title: text({ required: true }), subtitle: text({ required: false }), caption: text({ required: false }), notes: text({ required: false }) },
    dashboard: { layout: { primary: [['title', 'subtitle']], aside: ['caption'] } },
  })
  const schema = compileAppSchema({ models: [page] })
  expect(schema.models[0]).toMatchObject({
    id: 'homepage', singleton: true, admin: { layout: [
      { type: 'row', fields: ['title', 'subtitle'] },
      { type: 'row', fields: ['caption'], aside: true },
    ] },
  })
})

test.each(['title', 'missing'])('rejects repeated or unknown placements in aside (%s)', field => {
  const page = Model({
    name: 'page', schema: { title: text({ required: false }) },
    dashboard: { layout: { primary: ['title'], aside: [field] } },
  })
  expect(() => compileAppSchema({ models: [page] })).toThrowError(expect.objectContaining({ code: 'INVALID_MODEL' }))
})

test('rejects duplicate document prefixes across registered models', () => {
  const page = Model({ name: 'page', schema: { title: text({ required: false }) } })
  const post = Model({ name: 'post', idPrefix: 'page', schema: { title: text({ required: false }) } })
  expect(() => compileAppSchema({ models: [page, post] })).toThrowError(/distinct idPrefix/)
})

test('compiles keyed composites, structured tables and Media through existing field storage', () => {
  const asset = Model({ name: 'asset', upload: true, localization: 'none', schema: { title: text({ required: false }) } })
  const product = Model({ name: 'product', schema: {
    cover: media({ required: false }), images: media({ required: false, many: true }), specifications: table({ required: false }),
    details: group({ required: false, fields: { price: decimal({ required: false, scale: 2 }) } }),
    lines: array({ required: false, fields: { title: text({ required: false }) } }),
  } })
  const schema = compileAppSchema({ models: [product, asset] })
  expect(schema.models[0]?.fields).toMatchObject([
    { name: 'cover', type: 'assetUsage', relationTo: 'asset' },
    { name: 'images', type: 'array', fields: [{ name: 'asset', type: 'assetUsage', relationTo: 'asset' }] },
    { name: 'specifications', type: 'table' },
    { name: 'details', fields: [{ name: 'price', scale: 2 }] },
    { name: 'lines', fields: [{ name: 'title' }] },
  ])
  expect(() => compileAppSchema({ models: [product] })).toThrow(/upload model/)
})

test.each(['weak', 'strong', 'restrict', 'cascade', 'onDelete'])('rejects %s reference policies at runtime', key => {
  expect(() => reference('product', { [key]: true } as never)).toThrow()
})

test('Media usages preserve camelCase upload model names and full TypeIDs', () => {
  const usage = { model: 'productImage', assetId: 'product_image_00000000000000000000000000' }
  expect(normalizeAssetUsage(usage)).toEqual(usage)
})

test('preserves stored identities and rejects ambiguous authoring inputs', () => {
  const settings = Model({ singleton: true, name: 'site-settings', schema: { title: text({ required: false }) } })
  expect(settings.id).toBe('site-settings')
  expect(() => Model({ name: 'bad name', schema: {} })).toThrow()
  expect(() => Model({ name: 'article', schema: [], single: true } as never)).toThrow()
  expect(() => group({ fields: [] } as never)).toThrow()
  expect(() => reference('article', { to: 'page' } as never)).toThrow()
})

test('compiles unique array keys through groups and rejects ambiguous or structured keys', () => {
  const compile = (uniqueBy: string | readonly string[]) => compileAppSchema({ models: [Model({
    name: 'catalog', localization: 'none',
    schema: { variants: array({ required: false, uniqueBy, fields: { sku: text({ required: false }), region: group({ required: false, fields: { code: text({ required: false }) } }) } }) },
  })] }).models[0]!.fields[0]!
  expect(compile(['sku', 'region.code']).uniqueBy).toEqual([['sku'], ['region', 'code']])
  for (const key of [[], ['sku', 'sku'], 'region', 'unknown', 'sku.name', '']) expect(() => compile(key)).toThrow(/uniqueBy/)
})

test('compiles rich text constraints and rejects invalid editorial policies', () => {
  const compile = (options: import('./types.js').RichTextConstraints) => compileAppSchema({
    models: [Model({ name: 'review', schema: { body: richText(options) } })],
  }).models[0]!.fields[0]!
  const options = { minWords: 2, headingLevels: [2, 3], linkProtocols: ['https'], allowedMarks: [] } as const
  expect(compile(options).richTextConstraints).toEqual(options)
  expect(() => compile({ minWords: 4, maxWords: 3 })).toThrow()
  expect(() => compile({ allowedMarks: ['bold', 'bold'] })).toThrow()
})

test('one Model declaration compiles required fields and preserves singleton cardinality', () => {
  const minimal = Model({ name: 'articles', schema: { title: text() } })
  const single = Model({ name: 'settings', singleton: true, localization: false, schema: { title: text() } })
  const schema = compileAppSchema({ models: [minimal, single] })
  expect(schema.models[0]).toMatchObject({ id: 'articles', singleton: false, fields: [{ name: 'title', required: true }] })
  expect(schema.models[1]).toMatchObject({ id: 'settings', singleton: true, localization: 'none' })
  expect(() => Model({ name: 'bad', fields: {} } as never)).toThrow(/schema/)
})

test('chained validation stays local and leaves only schema metadata on named fields', () => {
  const title = text().trim().min(3)
  const article = Model({ name: 'article', schema: { title: title.max(4), subtitle: title.nullish() } })
  const fields = compileAppSchema({ models: [article] }).models[0]!.fields
  expect(fields).toMatchObject([{ required: true }, { required: false, nullable: true }])
  expect(fields[0]!.normalize?.(' abc ')).toBe('abc')
  expect(Object.keys(article.fields[0]!)).not.toContain('min')
  expect(JSON.stringify(fields)).not.toContain('safeParse')
  expect(title.validate?.safeParse('long title').success).toBe(true)
})

test('Standard Schema validates submitted values and keeps candidate rules separate', async () => {
  const code = text().trim().min(3).transform(value => value.slice(0, 1)).refine(async value => value !== 'X').optional()
  const validate = code.inputSchema['~standard'].validate
  expect(await validate('  ABC ')).toEqual({ value: 'A' })
  expect(await validate(undefined)).toEqual({ value: undefined })
  for (const invalid of ['  A ', 'XYZ', null]) expect((await validate(invalid)).issues).toBeDefined()
  expect(await code.validate.parseAsync('A')).toBe('A')
  expect(decimal().inputSchema.safeParse('3e5').success).toBe(false)
  expect(integer().inputSchema.safeParse(1.25).success).toBe(false)
  expect(Object.keys(code)).not.toContain('inputSchema')
  const model = Model({ name: 'invoice', schema: { code } })
  expect(model.fields[0]).not.toHaveProperty('inputSchema')
})

test('schema identity and native metadata survive module and extension composition', () => {
  const schema = z.string().meta({ description: 'Public identifier' })
  const item = Model({ name: 'item', schema: { code: text({ validate: schema }) } })
  const owner = Module({ name: 'inventory', models: [item] })
  const addition = item.extend({ schema: { alias: text({ validate: schema }) } })
  const compiled = compileAppSchema({ models: [], modules: [owner], extensions: [addition] })
  for (const field of compiled.models[0]!.fields) {
    expect(field.validate).toBe(schema)
    expect(schema.meta()?.description).toBe('Public identifier')
  }
  expect(JSON.stringify(compiled)).not.toContain('Public identifier')
})
