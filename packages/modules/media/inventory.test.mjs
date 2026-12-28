import { expect, test, vi } from 'vite-plus/test'
import { inspectMediaInventory } from './inventory.js'

test('one shared physical key is not a duplicate and live reservations remain protected', async () => {
  const assets = ['one', 'two'].map(id => ({ model: 'image', id }))
  const metadata = { key: 'shared', start: 0, size: 1 }
  const adapter = {
    id: 'local',
    stat: vi.fn(async () => metadata),
    get: vi.fn(async () => ({ ...metadata, body: new Blob(['a']).stream() })),
    async *listKeys() { yield 'shared'; yield 'active'; yield 'multipart' },
  }
  const staged = { model: 'image', storage: adapter.id, createdAt: new Date(0).toISOString(), state: 'staged' }
  const inventory = {
    listObjects: async () => [
      ...assets.map(asset => ({ ...asset, storage: adapter.id, objectKey: 'shared', state: 'ready' })),
      { ...staged, id: 'active', objectKey: 'active' },
      { ...staged, id: 'transfer', objectKey: 'multipart', uploadIntent: { status: 'claimed', expiresAt: '2100-01-01T00:00:00Z' } },
    ],
    listAssets: async () => assets,
    listAllRenditions: async () => [],
  }
  const report = await inspectMediaInventory(inventory, [adapter], () => adapter.id, new Set(['active']), Date.now(), true)
  expect(report).toEqual({ issues: [], duplicates: [], cleaned: [], indexed: 0 })
  expect(adapter.get).toHaveBeenCalledTimes(1)
})
