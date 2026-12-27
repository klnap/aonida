import { expect, test } from 'vite-plus/test'
import { Model, text, reference } from './declarations.js'
import { embed, imageMap } from './interactive-media.js'
import { compileAppSchema } from '../application/app-services.js'
import { validateCandidate } from './validation.js'
import { inspectReferences } from '../../../modules/content/references.js'

test('embeds accept only strict resource links and no executable markup', () => {
  const { validate } = embed({ providers: ['youtube', 'vimeo'] })
  const value = { provider: 'youtube', url: 'https://www.youtube.com/watch?v=abcdefghijk' }
  expect(validate.parse(value)).toEqual(value)
  expect(validate.safeParse({ ...value, html: '<script>' }).success).toBe(false)
  for (const url of ['http://youtu.be/abcdefghijk', 'https://youtube.com.evil.example/watch?v=abcdefghijk',
    'https://evil@youtu.be/abcdefghijk', 'https://www.youtube.com/redirect?url=https://example.com', 'https://vimeo.com/123'])
    expect(validate.safeParse({ ...value, url }).success).toBe(false)
})

test('image map metadata and geometry share stable rows and reference traversal', async () => {
  const schema = compileAppSchema({ models: [
    Model({ name: 'upload', localization: 'none', upload: true, schema: { title: text({ required: false }) } }),
    Model({ name: 'product', schema: { title: text({ required: false }) } }),
    Model({ name: 'scene', schema: { photo: imageMap({
      required: false,
      shapes: ['polygon', 'rectangle'], fields: { product: reference('product', { required: false }), title: text({ required: false }) },
    }) } }),
  ] })
  const model = schema.models.find(item => item.id === 'scene')
  expect(model.fields.find(field => field.name === 'photo').imageMap).toEqual({ shapes: ['polygon', 'rectangle'] })
  const product = 'product_01m9qxh9chen8t6p536wzprsvs'
  const source = { model: 'upload', assetId: 'upload_01m9qxh9chen8t6p536wzprsvs' }
  const input = geometry => ({ photo: { source, markers: [{
    id: 'itm_01m9qxh9chen8t6p536wzprsvt', geometry, metadata: { product, title: 'Lamp' },
  }] } })
  const rectangle = { type: 'rectangle', x: 0.1, y: 0, width: 0.5, height: 1 }
  await validateCandidate(model, input(rectangle), 'create')
  const { references } = inspectReferences(model, input(rectangle), new Set(['upload']), new Set())
  expect(references.map(ref => ref.id)).toEqual([source.assetId, product])
  for (const geometry of [{ ...rectangle, x: 0.6 }, { type: 'point', x: 0, y: 0 },
    { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }] }])
    await expect(validateCandidate(model, input(geometry), 'create')).rejects.toMatchObject({
      validation: { path: 'document.photo.markers[0].geometry' },
    })
})
