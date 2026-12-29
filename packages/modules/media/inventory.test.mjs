import { expect, test, vi } from 'vite-plus/test'
import { inspectMediaInventory } from './inventory.js'
import { mediaSourceVersion } from './source-version.js'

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
  expect(report).toEqual({ issues: [], duplicates: [], cleaned: [], indexed: 0, retainedSources: [], derivatives: [] })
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
    indexed: 0, cleaned: [], retainedSources: [], derivatives: [
      { model: 'image', id: 'detached', renditionId: 'thumb', storage: 'local', objectKey: 'preview', state: 'ready', status: 'ready' },
    ],
    issues: [
      { model: 'image', id: 'detached', storage: 'local', status: 'orphan' },
      { model: 'image', id: 'missing', storage: 'local', status: 'missing' },
      { model: 'image', id: 'thumb', storage: 'local', status: 'orphan' },
    ],
  }
  expect(await inspect()).toEqual(expected)
  expect(await inspect()).toEqual(expected)
})


test('dry-run inventories retained versions and derivatives at their recorded providers without writes', async () => {
  const priorMetadata = { key: 'same-key', start: 0, size: 3, createdAt: '2026-01-01T00:00:00.000Z' }
  const currentMetadata = { key: 'same-key', start: 0, size: 4, createdAt: '2026-02-01T00:00:00.000Z' }
  const calls = { a: [], b: [], writes: 0 }
  const providerA = {
    id: 'storage-a',
    async stat(key) { calls.a.push(key); return key === 'same-key' ? priorMetadata : null },
    async *listKeys() { yield 'same-key' },
  }
  const providerB = {
    id: 'storage-b',
    async stat(key) {
      calls.b.push(key)
      if (key === 'same-key') return currentMetadata
      if (key === 'preview') return { key, start: 0, size: 2, createdAt: '2026-02-02T00:00:00.000Z' }
      return null
    },
    async *listKeys() { yield 'same-key'; yield 'preview' },
    async put() { calls.writes++ },
    async delete() { calls.writes++ },
  }
  const inventory = {
    listObjects: async () => [{ model: 'image', id: 'asset', storage: 'storage-b', objectKey: 'same-key',
      state: 'ready', createdAt: '2026-02-01T00:00:00.000Z' }],
    listAssets: async () => [{ model: 'image', id: 'asset' }],
    retainedSources: async () => [
      { model: 'image', id: 'asset', storage: 'storage-a', objectKey: 'same-key', version: mediaSourceVersion(priorMetadata) },
      { model: 'image', id: 'asset', storage: 'storage-a', objectKey: 'gone', version: 'prior-version' },
      { model: 'image', id: 'asset', storage: 'storage-a', objectKey: 'same-key', version: 'changed-version' },
    ],
    listAllRenditions: async () => [
      { model: 'image', id: 'asset', renditionId: 'thumbnail', storage: 'storage-b', objectKey: 'preview', state: 'ready' },
      { model: 'image', id: 'asset', renditionId: 'pending', storage: 'storage-b', objectKey: 'pending-key', state: 'pending' },
    ],
  }

  const report = await inspectMediaInventory(inventory, [providerA, providerB],
    () => 'storage-b', new Set(), Date.now(), false)

  expect(report.retainedSources).toEqual([
    { model: 'image', id: 'asset', storage: 'storage-a', objectKey: 'same-key',
      version: mediaSourceVersion(priorMetadata), status: 'verified' },
    { model: 'image', id: 'asset', storage: 'storage-a', objectKey: 'gone',
      version: 'prior-version', status: 'missing' },
    { model: 'image', id: 'asset', storage: 'storage-a', objectKey: 'same-key',
      version: 'changed-version', status: 'version-mismatch' },
  ])
  expect(report.derivatives).toEqual([
    { model: 'image', id: 'asset', renditionId: 'thumbnail', storage: 'storage-b',
      objectKey: 'preview', state: 'ready', status: 'ready' },
    { model: 'image', id: 'asset', renditionId: 'pending', storage: 'storage-b',
      objectKey: 'pending-key', state: 'pending', status: 'pending' },
  ])
  expect(calls.a).toEqual(['same-key', 'gone', 'same-key'])
  expect(calls.b).toContain('preview')
  expect(calls.writes).toBe(0)
})

test('reports unavailable providers and stat failures for retained sources and derivatives', async () => {
  const inventory = {
    listObjects: async () => [],
    listAssets: async () => [],
    retainedSources: async () => [
      { model: 'image', id: 'asset', storage: 'missing-provider', objectKey: 'retained-missing', version: 'v1' },
      { model: 'image', id: 'asset', storage: 'failing-provider', objectKey: 'retained-failing', version: 'v1' },
    ],
    listAllRenditions: async () => [
      { model: 'image', id: 'asset', renditionId: 'missing', storage: 'missing-provider', objectKey: 'derivative-missing', state: 'ready' },
      { model: 'image', id: 'asset', renditionId: 'failing', storage: 'failing-provider', objectKey: 'derivative-failing', state: 'ready' },
    ],
  }
  const failingProvider = {
    id: 'failing-provider',
    async stat() { throw new Error('private storage detail') },
  }

  const report = await inspectMediaInventory(inventory, [failingProvider], () => 'unused', new Set(), Date.now(), false)

  expect(report.retainedSources).toEqual([
    { model: 'image', id: 'asset', storage: 'missing-provider', objectKey: 'retained-missing', version: 'v1', status: 'storage-unavailable' },
    { model: 'image', id: 'asset', storage: 'failing-provider', objectKey: 'retained-failing', version: 'v1', status: 'storage-unavailable' },
  ])
  expect(report.derivatives).toEqual([
    { model: 'image', id: 'asset', renditionId: 'missing', storage: 'missing-provider', objectKey: 'derivative-missing', state: 'ready', status: 'storage-unavailable' },
    { model: 'image', id: 'asset', renditionId: 'failing', storage: 'failing-provider', objectKey: 'derivative-failing', state: 'ready', status: 'storage-unavailable' },
  ])
})
