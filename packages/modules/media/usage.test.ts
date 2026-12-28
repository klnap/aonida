import { expect, test } from 'vite-plus/test'
import { hiddenMediaUsagePaths } from './usage-paths.js'
import type { CompiledField } from 'aonida/models/schema'

test('hidden usage paths preserve nested array and block boundaries', () => {
  const fields = [
    { name: 'internal', type: 'assetUsage', trackChanges: false },
    {
      name: 'gallery',
      type: 'array',
      fields: [
        { name: 'asset', type: 'assetUsage' },
        { name: 'privateCaption', type: 'text', trackChanges: false },
      ],
    },
    {
      name: 'content',
      type: 'blocks',
      blocks: [
        {
          id: 'hero',
          fields: [
            {
              name: 'source',
              type: 'group',
              fields: [{ name: 'hiddenAsset', type: 'assetUsage', trackChanges: false }],
            },
          ],
        },
      ],
    },
  ] as unknown as CompiledField[]

  expect(hiddenMediaUsagePaths(fields)).toEqual([
    'internal',
    'gallery[*].privateCaption',
    'content[*].source.hiddenAsset',
  ])
})
