import { expect, test } from 'vite-plus/test'
import { Model } from '../src/models/declarations.js'
import { text, image, video, audio, gallery, file } from '../src/fields.js'
import { customScenario } from './testing/management.mjs'

test('rejects invalid dimensions, ratios and MIME constraints', () => {
  expect(() => image({ aspectRatio: '3:0' })).toThrow()
  expect(() => video({ minWidth: 100, maxWidth: 99 })).toThrow()
  expect(() => file({ accept: ['.pdf'] })).toThrow()
  expect(() => audio({ maxDuration: -1 })).toThrow()
})

test('asset usage constraints read authoritative metadata and roll back invalid writes', () => {
  const model = 'listing'
  const fields = {
    cover: image({ required: false, minWidth: 1200, aspectRatio: '16:9', requireAlt: true, focalPoint: false }),
    slides: gallery({ required: false, min: 2, max: 4 }),
    trailer: video({ required: false, maxDuration: 300 }),
    podcast: audio({ required: false, maxDuration: 7200 }),
    attachment: file({ required: false, accept: ['application/pdf'], maxSize: 1024 }),
  }
  return customScenario([
    Model({ name: 'catalogAsset', localization: 'none', upload: true, schema: { title: text({ required: false }) } }),
    Model({ name: model, localization: 'none', lifecycle: { drafts: false, revisions: false }, schema: fields }),
  ], async ({ services: { api }, sql }) => {
    const assetId = 'catalog_asset_01m9qxh9chen8t6p536wzprsvs'
    const usage = { model: 'catalogAsset', assetId, alt: 'Product' }
    const metadata = { filename: 'cover.jpg', contentType: 'image/jpeg', size: 256, width: 1600, height: 900 }
    await sql`insert into catalog_asset (id) values (${assetId})`
    await sql`insert into public.media (model,id,storage,object_key,state,kind,created_at,file)
      values ('catalogAsset',${assetId},'original','cover.jpg','ready','image',now(),${JSON.stringify(metadata)}::jsonb)`
    const create = data => api.create({ model, data })
    await expect(create({ cover: { ...usage, alt: '' } })).rejects.toMatchObject({ validation: { path: 'document.cover' } })
    await expect(create({ cover: { ...usage, width: 5000 } })).rejects.toThrow()
    await expect(create({ trailer: usage })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
    expect((await create({ cover: usage })).cover).toEqual(usage)
    for (const width of [800, 1400]) {
      await sql`update public.media set file=${JSON.stringify({ ...metadata, width })}::jsonb where id=${assetId}`
      await expect(create({ cover: usage })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
    }
    const replace = (kind, file) => sql`update public.media set kind=${kind}, file=${JSON.stringify(file)}::jsonb where id=${assetId}`
    for (const [field, kind, seconds] of [['podcast', 'audio', 7200], ['trailer', 'video', 300]]) {
      const details = { filename: 'sample', size: 1024, contentType: kind + '/mp4' }
      for (const duration of [undefined, seconds + 1]) {
        await replace(kind, { ...details, duration })
        await expect(create({ [field]: usage })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
      }
      await replace(kind, { ...details, duration: seconds })
      expect((await create({ [field]: usage }))[field]).toEqual(usage)
    }
    const pdf = { filename: 'sample.pdf', size: 1024, contentType: 'application/pdf' }
    for (const details of [{ ...pdf, size: 1025 }, { ...pdf, contentType: 'text/plain' }]) {
      await replace('file', details)
      await expect(create({ attachment: usage })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
    }
    await replace('file', pdf)
    expect((await create({ attachment: usage })).attachment).toEqual(usage)
    expect(await sql`select id from listing`).toHaveLength(4)
  })
}, 60000)
