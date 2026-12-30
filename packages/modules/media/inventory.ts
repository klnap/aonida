import { createHash } from 'node:crypto'
import type { StorageAdapter } from 'aonida/storage'
import type { DatabaseMediaOperations } from './persistence.js'
import type { MediaIdentity } from './catalog.js'
import { mediaSourceVersion } from './source-version.js'

type Reader = Pick<DatabaseMediaOperations, 'listObjects' | 'listAssets' | 'listAllRenditions' | 'retainedSources'>
type StorageReader = Pick<StorageAdapter, 'id' | 'stat' | 'get' | 'listKeys'>
type Identity = MediaIdentity & { readonly storage: string }
type RetainedSource = MediaIdentity & {
  readonly storage: string
  readonly objectKey: string
  readonly version: string
  readonly status: 'verified' | 'missing' | 'version-mismatch' | 'storage-unavailable'
}
type Derivative = MediaIdentity & {
  readonly renditionId: string
  readonly storage: string
  readonly objectKey: string
  readonly state: 'ready' | 'pending' | 'staged'
  readonly status: 'ready' | 'missing' | 'pending' | 'staged' | 'storage-unavailable'
}
type Issue = {
  readonly model?: string
  readonly id: string
  readonly storage: string
  readonly status: 'missing' | 'orphan' | 'storage-unavailable' | 'listing-unavailable' | 'cleanup-candidate'
}

// Read complete originals only. Provider keys, sizes and ETags cannot establish byte equality.
async function digest(adapter: StorageReader, key: string, size: number) {
  const object = await adapter.get({ key })
  if (!object) throw new Error('Missing media object')
  const reader = object.body.getReader()
  const hash = createHash('sha256')
  let bytes = 0
  try {
    if (object.start !== 0 || object.size !== size) throw new Error('Media changed during inventory')
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > size) throw new Error('Media exceeds declared size')
      hash.update(value)
    }
    if (bytes !== size) throw new Error('Incomplete media read')
    return hash.digest('hex')
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
}

export async function inspectMediaInventory(
  media: Reader, adapters: readonly StorageReader[], defaultStorage: (model: string) => string,
  active: ReadonlySet<string>, cutoff: number, compareBytes: boolean,
) {
  const issues: Issue[] = []
  const objects = await media.listObjects()
  const renditions = await media.listAllRenditions()
  const assets = await media.listAssets()
  const identity = ({ model, id }: MediaIdentity) => JSON.stringify([model, id])
  const documents = new Set(assets.map(identity))
  const journal = new Map(objects.map(entry => [identity(entry), entry]))
  const entries = [...objects, ...renditions]
  const physicalKey = (storage: string, key: string) => JSON.stringify([storage, key])
  const known = new Set(entries.map(entry => physicalKey(entry.storage, entry.objectKey)))
  const protectedKeys = new Set<string>()
  const retainedSources: RetainedSource[] = []
  for (const source of await media.retainedSources()) {
    const key = physicalKey(source.storage, source.objectKey)
    known.add(key)
    protectedKeys.add(key)
    const adapter = adapters.find(candidate => candidate.id === source.storage)
    if (!adapter) {
      retainedSources.push({ ...source, status: 'storage-unavailable' })
      continue
    }
    try {
      const metadata = await adapter.stat(source.objectKey)
      retainedSources.push({ ...source, status: !metadata ? 'missing'
        : mediaSourceVersion(metadata) === source.version ? 'verified' : 'version-mismatch' })
    } catch { retainedSources.push({ ...source, status: 'storage-unavailable' }) }
  }
  const detached = (entry: typeof entries[number]) => entry.state === 'ready' &&
    !documents.has(identity(entry)) && !active.has(entry.id) && Date.parse(entry.createdAt) <= cutoff
  for (const entry of entries) {
    if (!detached(entry)) protectedKeys.add(physicalKey(entry.storage, entry.objectKey))
  }
  const derivatives: Derivative[] = []
  for (const rendition of renditions) {
    const base = { model: rendition.model, id: rendition.id, renditionId: rendition.renditionId,
      storage: rendition.storage, objectKey: rendition.objectKey, state: rendition.state }
    if (rendition.state !== 'ready') {
      derivatives.push({ ...base, status: rendition.state })
      continue
    }
    const adapter = adapters.find(candidate => candidate.id === rendition.storage)
    if (!adapter) { derivatives.push({ ...base, status: 'storage-unavailable' }); continue }
    try {
      derivatives.push({ ...base, status: await adapter.stat(rendition.objectKey) ? 'ready' : 'missing' })
    } catch { derivatives.push({ ...base, status: 'storage-unavailable' }) }
  }
  const groups = new Map<string, Identity[]>()
  const compared = new Set<string>()
  const now = Date.now()
  async function inspect(item: Identity, key: string, kind: 'original' | 'rendition' | 'detached') {
    const adapter = adapters.find(candidate => candidate.id === item.storage)
    try {
      if (!adapter) { issues.push({ ...item, status: 'storage-unavailable' }); return }
      const metadata = await adapter.stat(key)
      if (!metadata) { issues.push({ ...item, status: 'missing' }); return }
      if (kind === 'detached') issues.push({ ...item, status: 'orphan' })
      if (kind === 'original' && compareBytes) {
        const physical = physicalKey(item.storage, key)
        if (compared.has(physical)) return
        const hash = await digest(adapter, key, metadata.size)
        compared.add(physical)
        const matches = groups.get(hash) ?? []
        matches.push(item)
        groups.set(hash, matches)
      }
    } catch { issues.push({ ...item, status: 'storage-unavailable' }) }
  }
  for (const { model, id } of assets) {
    const object = journal.get(identity({ model, id }))
    if (object && object.state !== 'ready') continue
    const storage = object?.storage ?? defaultStorage(model)
    const key = object?.objectKey ?? id
    known.add(physicalKey(storage, key))
    protectedKeys.add(physicalKey(storage, key))
    await inspect({ model, id, storage }, key, 'original')
  }
  for (const entry of entries) {
    const { model, id, storage } = entry
    const rendition = 'renditionId' in entry
    const item = { model, id: rendition ? entry.renditionId : id, storage }
    if (entry.state === 'ready') {
      if (detached(entry)) {
        const key = physicalKey(storage, entry.objectKey)
        if (!protectedKeys.has(key)) {
          protectedKeys.add(key)
          await inspect(item, entry.objectKey, 'detached')
        }
      } else if (rendition && documents.has(identity(entry))) await inspect(item, entry.objectKey, 'rendition')
      continue
    }
    if (active.has(id) || (!rendition && documents.has(identity(entry)))) continue
    if (entry.state === 'staged' && !(Date.parse(entry.createdAt) <= cutoff)) continue
    const intent = !rendition && entry.uploadIntent
    if (intent && intent.status !== 'cancelled' && !(Date.parse(intent.expiresAt) <= now)) continue
    issues.push({ ...item, status: 'cleanup-candidate' })
  }
  for (const adapter of adapters) {
    const storage = adapter.id
    if (!adapter.listKeys) { issues.push({ storage, id: storage, status: 'listing-unavailable' }); continue }
    try {
      for await (const id of adapter.listKeys()) {
        const key = physicalKey(storage, id)
        if (known.has(key)) continue
        known.add(key)
        issues.push({ storage, id, status: 'orphan' })
      }
    } catch { issues.push({ storage, id: storage, status: 'storage-unavailable' }) }
  }
  return { indexed: 0, cleaned: [], issues, retainedSources, derivatives, ...(compareBytes && { duplicates: [...groups.values()].filter(group => group.length > 1) }) }
}
