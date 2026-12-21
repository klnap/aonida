import { expect, test } from 'vite-plus/test'
import { normalizeAssetUsage } from '../../../modules/media/usage.js'
import { compileAppSchema } from '../application/app-services.js'
import { array, decimal, Model, group, media, reference, richText, table, text } from './declarations.js'

test('normalizes keyed fields and regions through the model compiler', () => {
  const page = Model.singleton({
    name: 'homepage', fields: { title: text({ required: true }), subtitle: text(), caption: text(), notes: text() },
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
  const page = Model.collection({
    name: 'page', fields: { title: text() },
    dashboard: { layout: { primary: ['title'], aside: [field] } },
  })
  expect(() => compileAppSchema({ models: [page] })).toThrowError(expect.objectContaining({ code: 'INVALID_MODEL' }))
})

test('rejects duplicate document prefixes across registered models', () => {
  const page = Model.collection({ name: 'page', fields: { title: text() } })
  const post = Model.collection({ name: 'post', idPrefix: 'page', fields: { title: text() } })
  expect(() => compileAppSchema({ models: [page, post] })).toThrowError(/distinct idPrefix/)
})

test('compiles keyed composites, structured tables and Media through existing field storage', () => {
  const asset = Model.collection({ name: 'asset', upload: true, localization: 'none', fields: { title: text() } })
  const product = Model.collection({ name: 'product', fields: {
    cover: media(), images: media({ many: true }), specifications: table(),
    details: group({ fields: { price: decimal({ scale: 2 }) } }),
    lines: array({ fields: { title: text() } }),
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
  const settings = Model.singleton({ name: 'site-settings', fields: { title: text() } })
  expect(settings.id).toBe('site-settings')
  expect(() => Model.collection({ name: 'bad name', fields: {} })).toThrow()
  expect(() => Model.collection({ name: 'article', fields: [], single: true } as never)).toThrow()
  expect(() => group({ fields: [] } as never)).toThrow()
  expect(() => reference('article', { to: 'page' } as never)).toThrow()
})

test('compiles unique array keys through groups and rejects ambiguous or structured keys', () => {
  const compile = (uniqueBy: string | readonly string[]) => compileAppSchema({ models: [Model.collection({
    name: 'catalog', localization: 'none',
    fields: { variants: array({ uniqueBy, fields: { sku: text(), region: group({ fields: { code: text() } }) } }) },
  })] }).models[0]!.fields[0]!
  expect(compile(['sku', 'region.code']).uniqueBy).toEqual([['sku'], ['region', 'code']])
  for (const key of [[], ['sku', 'sku'], 'region', 'unknown', 'sku.name', '']) expect(() => compile(key)).toThrow(/uniqueBy/)
})

test('compiles rich text constraints and rejects invalid editorial policies', () => {
  const compile = (options: import('./types.js').RichTextConstraints) => compileAppSchema({
    models: [Model.collection({ name: 'review', fields: { body: richText(options) } })],
  }).models[0]!.fields[0]!
  const options = { minWords: 2, headingLevels: [2, 3], linkProtocols: ['https'], allowedMarks: [] } as const
  expect(compile(options).richTextConstraints).toEqual(options)
  expect(() => compile({ minWords: 4, maxWords: 3 })).toThrow()
  expect(() => compile({ allowedMarks: ['bold', 'bold'] })).toThrow()
})
