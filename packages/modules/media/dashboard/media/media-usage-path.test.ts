import { expect, test } from 'vite-plus/test'
import { mediaOccurrenceDestination } from './media-usage-path.js'
import type { DashboardBootstrap } from 'aonida/contracts/dashboard'

const model = {
  fields: [
    {
      name: 'gallery',
      type: 'array',
      localized: true,
      fields: [{ name: 'asset', type: 'assetUsage' }],
    },
    {
      name: 'content',
      type: 'blocks',
      blocks: [{ id: 'hero', fields: [{ name: 'image', type: 'assetUsage', localized: true }] }],
    },
    { name: 'cover', type: 'assetUsage', localized: false },
    { name: 'body', type: 'richText', localized: true },
  ],
} as unknown as DashboardBootstrap['models'][number]

test('usage paths focus the stable array item, block and rich text field in its locale', () => {
  for (const path of ['gallery[item-a].asset', 'gallery[item-a].asset.poster']) {
    expect(mediaOccurrenceDestination(model, path, 'pl')).toEqual({
      field: ['pl', 'gallery', '@item-a', 'asset'], verifyMedia: true,
    })
  }
  expect(mediaOccurrenceDestination(model, 'content[block-b].image', 'en')?.field).toEqual([
    'en',
    'content',
    '@block-b',
    'image',
  ])
  for (const path of ['body{node-c}', 'body{node-c}.poster']) {
    expect(mediaOccurrenceDestination(model, path, 'en')).toEqual({
      field: ['en', 'body', '#media:node-c'], verifyMedia: true,
    })
  }
  expect(mediaOccurrenceDestination(model, 'body', 'en')?.field).toEqual(['en', 'body', '#media:'])
  expect(mediaOccurrenceDestination(model, 'missing.asset', 'en')).toBeUndefined()
})

test('standalone posters resolve to their owner and malformed paths cannot select a different occurrence', () => {
  for (const path of ['cover', 'cover.poster']) {
    expect(mediaOccurrenceDestination(model, path, null)).toEqual({ field: [null, 'cover'], verifyMedia: true })
  }
  for (const path of ['cover.poster.other', 'gallery.asset', 'gallery[item-a]asset', 'gallery[item-a].asset.extra',
    'gallery[item-a].asset.poster.extra', 'body{node}.extra', 'body{bad', '.cover', 'cover[a]']) {
    expect(mediaOccurrenceDestination(model, path, 'pl'), path).toBeUndefined()
  }
})
