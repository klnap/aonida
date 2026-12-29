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
    retainedSources: async () => [],
    listAssets: async () => assets,
    listAllRenditions: async () => [],
  }
  const report = await inspectMediaInventory(inventory, [adapter], () => adapter.id, new Set(['active']), Date.now(), true)
  expect(report).toEqual({ issues: [], duplicates: [], cleaned: [], indexed: 0 })
  expect(adapter.get).toHaveBeenCalledTimes(1)
})

test('reports detached originals and renditions only after grace and without a live physical owner', async () => {
  const local = { model: 'image', storage: 'local', state: 'ready', createdAt: new Date(0).toISOString() }
  const asset = { model: 'image', id: 'existing' }
  const entry = id => ({ ...local, id, objectKey: id })
  const inventory = {
    retainedSources: async () => [],
    listAssets: async () => [asset],
    listObjects: async () => [
      entry('detached'), entry('missing'), { ...entry('alias'), objectKey: asset.id },
      { ...entry('new'), createdAt: new Date(2000).toISOString() },
      { ...entry('reserved'), state: 'staged', objectKey: 'transfer' },
      { ...entry('other'), objectKey: 'transfer' },
    ],
    listAllRenditions: async () => [{ ...entry('detached'), renditionId: 'thumb', objectKey: 'preview' }],
  }
  const adapter = {
    id: 'local',
    stat: async key => key === 'missing' ? null : { key },
    async *listKeys() { yield 'detached'; yield 'preview'; yield 'transfer'; yield asset.id },
  }
  const inspect = () => inspectMediaInventory(inventory, [adapter], () => adapter.id, new Set(['reserved']), 1000, false)
  const expected = {
    indexed: 0, cleaned: [],
    issues: [
      { model: 'image', id: 'detached', storage: 'local', status: 'orphan' },
      { model: 'image', id: 'missing', storage: 'local', status: 'missing' },
      { model: 'image', id: 'thumb', storage: 'local', status: 'orphan' },
    ],
  }
  expect(await inspect()).toEqual(expected)
  expect(await inspect()).toEqual(expected)
})
