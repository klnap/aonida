import { expect, test } from 'vite-plus/test'
import { mediaOccurrenceFieldIdentity } from './media-usage-path.js'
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
    { name: 'body', type: 'richText', localized: true },
  ],
} as unknown as DashboardBootstrap['models'][number]

test('usage paths focus the stable array item, block and rich text field in its locale', () => {
  expect(mediaOccurrenceFieldIdentity(model, 'gallery[item-a].asset', 'pl')).toEqual([
    'pl',
    'gallery',
    '@item-a',
    'asset',
  ])
  expect(mediaOccurrenceFieldIdentity(model, 'content[block-b].image', 'en')).toEqual([
    'en',
    'content',
    '@block-b',
    'image',
  ])
  expect(mediaOccurrenceFieldIdentity(model, 'body{node-c}', 'en')).toEqual(['en', 'body'])
  expect(mediaOccurrenceFieldIdentity(model, 'missing.asset', 'en')).toBeUndefined()
})
