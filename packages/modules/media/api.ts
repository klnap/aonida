import { inspectMediaInventory } from './inventory.js'
import { mediaSourceVersion, sameMediaSource } from './source-version.js'
import { administrativeFields } from '../content/search.js'
import { validateTagFilter } from '../content/tags.js'
import { requireLifecycleAction } from 'aonida/models/lifecycle'
import { parseMediaFilterExpression } from './catalog.js'
import { hiddenMediaUsagePaths } from './usage-paths.js'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mediaKinds, mediaSorts } from './catalog.js'
import type { MediaDeleteResult, MediaFileDetails, MediaIdentity, MediaRetirementReview, MediaRetirementRevalidation,
  MediaRetirementRevalidationInput, MediaRetirementConfirmationInput, MediaRetirementConfirmation } from './catalog.js'
import { validateMediaRecipe } from './recipe.js'
import type { MediaRecipe } from './recipe.js'
import type { MediaRendition, MediaRenditionInput } from './rendition.js'
import { S3_MULTIPART_PART_SIZE, S3_MULTIPART_UPLOAD_PROTOCOL, type UploadTransfer, type UploadTransport } from './upload-transport.js'
import { imageMeta } from 'image-meta'
import { inspectStoredMedia, mediaInspection, publicMediaFile, staleMediaInspection, withInspection } from './metadata.js'
import { allowsPublicMedia, resolvePublicMediaUrl } from '../content/public/media-delivery.js'
import { enqueuePublicMediaChange } from '../content/public/outbox.js'
import { OperationError } from "aonida/errors"
import { createDocumentId, isDocumentId, searchModels } from 'aonida/models/identity'
import type { CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { JsonValue } from 'aonida/models'
import type { ContentAPIOptions } from '../content/public/types.js'
import type { DatabaseAdapter, DatabaseTransaction } from "aonida/database"
import type { DocumentReference } from '../content/persistence.js'
import type { MediaObjectRecord } from './persistence.js'
import type { LocalAPI, LocalDocument, OperationContext, Where } from '../content/types.js'
import { compileWhere } from '../content/query.js'
import { normalizePagination, pageMetadata } from 'aonida/models/pagination'
import type { StorageAdapter, StorageObjectMetadata } from "aonida/storage"
import { SANITY_UPLOAD_PROTOCOL_VERSION, signSanityUploadTicket, verifyFinalizableSanityUploadContext, verifySanityUploadTicket } from './protocol/sanity-upload.js'

export type MediaMetadata = Omit<StorageObjectMetadata, 'key'> & Pick<MediaFileDetails, 'width' | 'height' | 'duration' | 'format' | 'orientation' | 'rotation' | 'videoCodec' | 'audioCodec' | 'trackCount' | 'channels' | 'sampleRate' | 'colorProfileId'> & { readonly kind: 'image' | 'video' | 'audio' | 'file' }

export interface MediaUploadInput {
  readonly destination?: string
  readonly model: string
  readonly filename: string
  readonly contentType: string
  readonly kind?: import('./catalog.js').MediaKind
  readonly kinds?: readonly import('./catalog.js').MediaKind[]
  readonly body: ReadableStream<Uint8Array>
  readonly data: Readonly<Record<string, JsonValue>>
  readonly context?: import('../content/types.js').OperationContext
}

export interface MediaRetainedSourceInventoryEntry extends MediaIdentity {
  readonly storage: string
  readonly objectKey: string
  readonly version: string
  readonly status: 'verified' | 'missing' | 'version-mismatch' | 'storage-unavailable'
}

export interface MediaDerivativeInventoryEntry extends MediaIdentity {
  readonly renditionId: string
  readonly storage: string
  readonly objectKey: string
  readonly state: 'ready' | 'pending' | 'staged'
  readonly status: 'ready' | 'missing' | 'pending' | 'staged' | 'storage-unavailable'
}

export interface MediaReconcileReport {
  readonly duplicates?: readonly (readonly (MediaIdentity & { readonly storage: string })[])[]
  readonly indexed: number
  readonly cleaned: readonly { readonly model: string; readonly id: string }[]
  readonly retainedSources?: readonly MediaRetainedSourceInventoryEntry[]
  readonly derivatives?: readonly MediaDerivativeInventoryEntry[]
  readonly issues: readonly { readonly model?: string; readonly storage?: string; readonly id: string; readonly status: 'missing' | 'orphan' | 'active' | 'staged' | 'cleanup-failed' | 'index-failed' | 'storage-unavailable' | 'listing-unavailable' | 'cleanup-candidate' }[]
}

export interface MediaStorageMigrationInput {
  readonly model: string
  readonly id: string
  readonly destination: string
  readonly sourceStorage: string
  readonly sourceKey: string
  readonly expectedSourceVersion: string
  readonly dryRun?: boolean
}

export interface MediaStorageMigrationEntry {
  readonly model: string
  readonly id: string
  readonly sourceStorage: string
  readonly sourceKey: string
  readonly sourceVersion?: string
  readonly size?: number
  readonly status: 'ready' | 'source-unavailable' | 'source-missing' | 'already-at-destination' | 'not-ready' | 'policy-unverifiable' | 'missing-mapping' | 'destination-not-allowed'
}

export interface MediaStorageMigrationResult {
  readonly status: 'would-migrate' | 'migrated' | 'already-migrated' | 'source-changed'
  readonly sourceVersion: string
  readonly destination: string
  readonly destinationKey?: string
}

export interface MediaAPI {
  setArchived(input: MediaIdentity & { readonly archived: boolean; readonly context?: OperationContext }): Promise<void>
  replace(input: MediaIdentity & { readonly expectedSourceVersion: string; readonly file: File; readonly context?: OperationContext }): Promise<{ readonly file: MediaMetadata; readonly sourceVersion: string }>
  list(input?: import('./catalog.js').MediaCatalogQuery): Promise<import('./catalog.js').MediaCatalogPage>
  usage(input: import('./catalog.js').MediaIdentity & { readonly page?: number; readonly limit?: number; readonly context?: import('../content/types.js').OperationContext }): Promise<import('./catalog.js').MediaUsagePage>
  previewRetirement(input: MediaIdentity & { readonly context?: OperationContext }): Promise<MediaRetirementReview>
  revalidateRetirement(input: MediaRetirementRevalidationInput & { readonly context?: OperationContext }): Promise<MediaRetirementRevalidation>
  confirmRetirement(input: MediaRetirementConfirmationInput & { readonly context?: OperationContext }): Promise<MediaRetirementConfirmation>
  deleteMany(input: readonly import('./catalog.js').MediaIdentity[], context?: import('../content/types.js').OperationContext): Promise<readonly import('./catalog.js').MediaDeleteResult[]>
  listVisual(input: { readonly model: string; readonly pagination?: import('@aonida/sdk/contracts').PaginationInput; readonly search?: string; readonly kind?: 'image' | 'video'; readonly context?: import('../content/types.js').OperationContext }): Promise<{
    readonly results: readonly { readonly document: import('../content/types.js').LocalDocument; readonly metadata: MediaMetadata }[]
    readonly pagination: import('@aonida/sdk/contracts').PaginationResult<import('@aonida/sdk/contracts').PaginationInput>
  }>
  delete(input: { readonly model: string; readonly id: string; readonly context?: import('../content/types.js').OperationContext }): Promise<boolean>
  reconcile(input?: { readonly stagedGraceMs?: number; readonly dryRun?: boolean; readonly compareBytes?: boolean }): Promise<MediaReconcileReport>
  planStorageMigration(input: { readonly destination: string }): Promise<readonly MediaStorageMigrationEntry[]>
  migrateStorage(input: MediaStorageMigrationInput): Promise<MediaStorageMigrationResult>
  renditions(input: import('./catalog.js').MediaIdentity & { readonly context?: import('../content/types.js').OperationContext }): Promise<readonly import('./rendition.js').MediaRendition[]>
  createRendition(input: import('./rendition.js').MediaRenditionInput): Promise<import('./rendition.js').MediaRendition>
  createServerRendition(input: import('./catalog.js').MediaIdentity & { readonly recipe: import('./recipe.js').MediaRecipe; readonly filename?: string; readonly signal?: AbortSignal }): Promise<import('./rendition.js').MediaRendition>
  resumeUploadTransfer(input: import('./catalog.js').MediaIdentity & { readonly subject: string; readonly ticket: string; readonly origin: string }): Promise<{ readonly partSize: number; readonly partCount: number; readonly completedParts: readonly number[]; readonly finalizing?: true }>
  uploadTransferPart(input: import('./catalog.js').MediaIdentity & { readonly ticket: string; readonly subject: string; readonly origin: string; readonly partNumber: number; readonly size: number; readonly body: ReadableStream<Uint8Array> }): Promise<{ readonly partNumber: number; readonly size: number }>
  createUploadTransfer(input: { readonly destination?: string; readonly model: string; readonly filename: string; readonly contentType: string; readonly size: number; readonly subject: string; readonly origin: string }): Promise<UploadTransfer>
  claimUploadTransfer(input: import('./catalog.js').MediaIdentity & { readonly ticket: string }): Promise<void>
  completeUploadTransfer(input: import('./catalog.js').MediaIdentity & { readonly ticket: string; readonly receipt?: string; readonly subject: string; readonly origin?: string }): Promise<{ readonly document: import('../content/types.js').LocalDocument; readonly file: MediaMetadata }>
  cancelUploadTransfer(input: import('./catalog.js').MediaIdentity & { readonly ticket: string; readonly subject?: string; readonly origin?: string }): Promise<boolean>
  upload(input: MediaUploadInput): Promise<{ readonly document: import('../content/types.js').LocalDocument; readonly file: MediaMetadata }>
  /** Server-only grant. Use get instead when the next request must honor revocation. */
  signRead(input: import('./catalog.js').MediaIdentity & { readonly renditionId?: string; readonly ttlSeconds: number; readonly context?: OperationContext }): Promise<{ readonly url: string; readonly expiresAt: number } | null>
  get(input: { readonly model: string; readonly id: string; readonly sourceVersion?: string; readonly renditionId?: string; readonly start?: number; readonly end?: number; readonly context?: import('../content/types.js').OperationContext }): Promise<Omit<import('aonida/storage').StorageObjectBody, 'key'> | null>
  stat(input: { readonly model: string; readonly id: string; readonly renditionId?: string; readonly context?: import('../content/types.js').OperationContext }): Promise<MediaMetadata | null>
  inspect(input: { readonly model: string; readonly id: string; readonly context?: import('../content/types.js').OperationContext }): Promise<import('./metadata.js').MediaInspection | null>
}

export async function storedSourceVersion(storage: Readonly<Record<string, StorageAdapter>>, provider: string, key: string) {
  const adapter = Object.values(storage).find(candidate => candidate.id === provider)
  const metadata = await adapter?.stat(key)
  return metadata?.key === key ? mediaSourceVersion(metadata) : undefined
}

export function createMediaAPI(schema: CompiledSchema, api: LocalAPI, storage: Readonly<Record<string, StorageAdapter>>, transaction: LocalAPI['transaction'],
  readAccess: (model: CompiledModel, context: OperationContext | undefined) => boolean | Where,
  database?: DatabaseAdapter, contentOptions?: ContentAPIOptions, serverProcessor?: import('./processor.js').ServerMediaProcessor,
  uploadTransport?: UploadTransport) {
  const models = new Map(schema.models.map(model => [model.id, model]))
  const retirementSecret = contentOptions?.cursorSecret ?? randomBytes(32)
  const retirementInventoryLimit = 50
  function metadataFields(id: string, context?: import('../content/types.js').OperationContext) {
    const model = models.get(id)!
    const allowed = administrativeFields(model, schema.models, context)
    return allowed.filter(path => path === '@filename' || model.adminSearch && model.adminSearch.fields.some(
      field => field.path === path && !field.localized && !field.prose && !field.exact && field.steps.length === 1,
    ))
  }
  const storageAdapters = [...new Set(Object.values(storage))]
  const storageFor = (id: string) => storageAdapters.find(adapter => adapter.id === id)
  const storageAllowed = (model: CompiledModel, destination: StorageAdapter) => model.upload!.destinations
    ? model.upload!.destinations.some(name => storage[name] === destination)
    : storageFor(model.upload!.storage) === destination
  function uploadAdapter(model: CompiledModel, fallback: StorageAdapter, choice?: string, directStorage?: string) {
    const allowed = model.upload!.destinations
    if (choice === undefined && !allowed) return fallback
    const names = (allowed ?? []).filter(name => !directStorage || storage[name]?.id === directStorage)
    const selected = choice ?? names.find(name => storage[name] === fallback) ?? (names.length === 1 ? names[0] : undefined)
    if (!selected || !names.includes(selected) || !storage[selected] || storage[selected] === storage.private) {
      throw new OperationError('INVALID_OPERATION', 'Choose an allowed upload destination.')
    }
    return storage[selected]
  }
  function checkPendingUpload(model: CompiledModel, adapter: StorageAdapter, intent: NonNullable<MediaObjectRecord['uploadIntent']>) {
    const upload = model.upload!
    if ((upload.destinations && !upload.destinations.some(name => storage[name] === adapter)) ||
        !isMimeAllowed(upload.mimeTypes, intent.contentType) ||
        intent.size > Math.min(upload.maxSizeBytes, uploadTransport?.maxSizeBytes ?? 90_000_000)) {
      throw new OperationError('INVALID_OPERATION', 'The pending upload no longer meets the collection policy.', { errorReason: 'mediaUploadIntentUnavailable' })
    }
  }
  const uploadEndpoint = () => {
    if (!uploadTransport?.endpoint) throw new OperationError('INVALID_CONFIG', 'The Sanity upload transport endpoint is unavailable.', { errorReason: 'mediaUploadTransportUnavailable' })
    return `${uploadTransport.endpoint.replace(/\/$/, '')}/sanity-storage/upload`
  }
  const modelFor = (id: string) => {
    const model = models.get(id)
    if (!model?.upload) throw new OperationError('INVALID_OPERATION', `Model "${id}" is not an upload-enabled collection.`, { errorReason: 'mediaCollectionUnavailable' })
    if (model.localization !== 'none' || model.publishing) throw new OperationError('INVALID_MODEL', `Upload collection "${id}" currently requires localization: "none" and publishing disabled.`, { errorReason: 'mediaCollectionUnavailable' })
    const adapter = storageFor(model.upload.storage)
    if (!adapter) throw new OperationError('INVALID_CONFIG', `Storage adapter "${model.upload.storage}" is not registered.`, { errorReason: 'mediaCollectionUnavailable' })
    return { model, adapter }
  }
  const publiclyDelivered = (model: import("../../aonida/src/models/schema.js").CompiledModel, id: string) => Boolean(contentOptions?.publicMediaUrl &&
    allowsPublicMedia(model, contentOptions) && resolvePublicMediaUrl(contentOptions.publicMediaUrl, { model: model.id, id }))
  const assertDocument = async (model: string, id: string, context?: import('../content/types.js').OperationContext): Promise<LocalDocument | null> => api.findById({ model, id, ...(context ? { context } : {}) })
  const stat = async (modelId: string, id: string, renditionId?: string, context?: import('../content/types.js').OperationContext): Promise<MediaMetadata | null> => {
    const { model, adapter } = modelFor(modelId)
    if (!await assertDocument(model.id, id, context)) return null
    if (renditionId !== undefined) {
      const rendition = await queryMedia().findRendition({ model: model.id, id, renditionId })
      if (!rendition || rendition.state !== 'ready') return null
      const renditionAdapter = storageFor(rendition.storage)
      const metadata = await renditionAdapter?.stat(rendition.objectKey)
      return metadata ? { ...enrich(metadata), ...(publicMediaFile(rendition.file) ?? {}) } : null
    }
    const stored = await database?.documents.media?.findObject({ model: model.id, id })
    if (stored && stored.state !== 'ready') return null
    const delivery = stored ? storageFor(stored.storage) : adapter
    const metadata = await delivery?.stat(stored?.objectKey ?? id)
    if (!metadata) return null
    return { ...enrich(metadata), ...(publicMediaFile(stored?.file) ?? {}) }
  }
  const dbMedia = (db: DatabaseTransaction) => {
      if (!db.media) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter does not support durable media operations.', { errorReason: 'mediaReferenceIndexUnavailable' })
    return db.media
  }
  const activeUploads = new Set<string>()
  const migrationKey = (storage: string, key: string, version: string, destination: string) =>
    'aonida-migration-' + createHash('sha256').update(JSON.stringify([storage, key, version, destination])).digest('hex')
  const storageCall = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work() }
    catch (error) {
      if (error instanceof OperationError) throw error
      throw new OperationError('INVALID_OPERATION', 'Storage provider could not complete migration verification.')
    }
  }
  const digestBody = async (body: ReadableStream<Uint8Array>, expectedSize: number) => {
    const reader = body.getReader()
    const hash = createHash('sha256')
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > expectedSize) throw new OperationError('INVALID_OPERATION', 'Storage returned more bytes than its metadata reports.')
        hash.update(value)
      }
      if (size !== expectedSize) throw new OperationError('INVALID_OPERATION', 'Storage returned an incomplete object.')
      return hash.digest('hex')
    } finally {
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
  }
  const planStorageMigration = async (input: { readonly destination: string }): Promise<readonly MediaStorageMigrationEntry[]> => {
    const destination = storageFor(input.destination)
    if (!destination || destination.id !== input.destination || destination === storage.private)
      throw new OperationError('INVALID_OPERATION', 'The destination storage provider is unavailable.')
    const journal = queryMedia()
    const [assets, objects] = await Promise.all([journal.listAssets(), journal.listObjects()])
    const byIdentity = new Map(objects.map(object => [JSON.stringify([object.model, object.id]), object]))
    const entries: MediaStorageMigrationEntry[] = []
    for (const asset of assets) {
      const object = byIdentity.get(JSON.stringify([asset.model, asset.id]))
      const model = models.get(asset.model)
      if (!model?.upload || !storageAllowed(model, destination)) {
        entries.push({ ...asset, sourceStorage: object?.storage ?? 'unrecorded', sourceKey: object?.objectKey ?? asset.id, status: 'destination-not-allowed' })
        continue
      }
      if (!object) {
        entries.push({ ...asset, sourceStorage: 'unrecorded', sourceKey: asset.id, status: 'missing-mapping' })
        continue
      }
      if (object.state !== 'ready') {
        entries.push({ ...asset, sourceStorage: object.storage, sourceKey: object.objectKey, status: 'not-ready' })
        continue
      }
      const storageId = object.storage
      const adapter = storageId ? storageFor(storageId) : undefined
      const key = object.objectKey
      if (!storageId || !adapter) {
        entries.push({ ...asset, sourceStorage: storageId ?? 'unavailable', sourceKey: key, status: 'source-unavailable' })
        continue
      }
      if (storageId === destination.id) {
        entries.push({ ...asset, sourceStorage: storageId, sourceKey: key, status: 'already-at-destination' })
        continue
      }
      if (adapter.capabilities.publiclyReadable === undefined || destination.capabilities.publiclyReadable === undefined ||
        adapter.capabilities.publiclyReadable !== destination.capabilities.publiclyReadable) {
        entries.push({ ...asset, sourceStorage: storageId, sourceKey: key, status: 'policy-unverifiable' })
        continue
      }
      try {
        const metadata = await adapter.stat(key)
        entries.push(metadata
          ? { ...asset, sourceStorage: storageId, sourceKey: key, sourceVersion: mediaSourceVersion(metadata), size: metadata.size, status: 'ready' }
          : { ...asset, sourceStorage: storageId, sourceKey: key, status: 'source-missing' })
      } catch {
        entries.push({ ...asset, sourceStorage: storageId, sourceKey: key, status: 'source-unavailable' })
      }
    }
    return entries
  }
  const migrateStorage = async (input: MediaStorageMigrationInput): Promise<MediaStorageMigrationResult> => {
    checkIdentity(input)
    if (!/^[a-f0-9]{64}$/.test(input.expectedSourceVersion) || (input.dryRun !== undefined && typeof input.dryRun !== 'boolean'))
      throw new OperationError('INVALID_OPERATION', 'A valid source version and dry-run flag are required.')
    const { model } = modelFor(input.model)
    const destination = storageFor(input.destination)
    if (!destination || destination.id !== input.destination || destination === storage.private)
      throw new OperationError('INVALID_OPERATION', 'The destination storage provider is unavailable.')
    if (!storageAllowed(model, destination))
      throw new OperationError('INVALID_OPERATION', 'The destination is not allowed for this media collection.')
    const current = await queryMedia().findObject(input)
    if (!current || current.state !== 'ready') throw new OperationError('INVALID_OPERATION', 'Only ready media objects can be migrated.')
    const source = storageFor(current.storage)
    if (current.storage === destination.id) {
      if (current.objectKey === migrationKey(input.sourceStorage, input.sourceKey, input.expectedSourceVersion, destination.id))
        return { status: 'already-migrated', sourceVersion: input.expectedSourceVersion, destination: destination.id, destinationKey: current.objectKey }
      return { status: 'source-changed', sourceVersion: input.expectedSourceVersion, destination: destination.id }
    }
    if (!source || current.storage !== input.sourceStorage || current.objectKey !== input.sourceKey)
      return { status: 'source-changed', sourceVersion: input.expectedSourceVersion, destination: destination.id }
    if (source.capabilities.publiclyReadable === undefined || destination.capabilities.publiclyReadable === undefined ||
      source.capabilities.publiclyReadable !== destination.capabilities.publiclyReadable)
      throw new OperationError('INVALID_OPERATION', 'Storage providers cannot verify equivalent public delivery policy.')
    const original = await storageCall(() => source.stat(current.objectKey))
    if (!original || mediaSourceVersion(original) !== input.expectedSourceVersion)
      return { status: 'source-changed', sourceVersion: input.expectedSourceVersion, destination: destination.id }
    const targetKey = migrationKey(current.storage, current.objectKey, input.expectedSourceVersion, destination.id)
    const existing = await storageCall(() => destination.stat(targetKey))
    if (input.dryRun) return { status: 'would-migrate', sourceVersion: input.expectedSourceVersion, destination: destination.id, destinationKey: targetKey }
    const sourceRead = await storageCall(() => source.get({ key: current.objectKey }))
    if (!sourceRead || !sameMediaSource(original, sourceRead)) {
      await sourceRead?.body.cancel().catch(() => undefined)
      return { status: 'source-changed', sourceVersion: input.expectedSourceVersion, destination: destination.id }
    }
    let sourceDigest: string
    if (existing) {
      sourceDigest = await storageCall(() => digestBody(sourceRead.body, original.size))
    } else {
      const sourceHash = createHash('sha256')
      let copiedBytes = 0
      let copyCompleted = false
      const uploadBody = sourceRead.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          copiedBytes += chunk.byteLength
          if (copiedBytes > original.size) throw new OperationError('INVALID_OPERATION', 'Storage returned more bytes than its metadata reports.')
          sourceHash.update(chunk)
          controller.enqueue(chunk)
        },
        flush() {
          if (copiedBytes !== original.size) throw new OperationError('INVALID_OPERATION', 'Storage returned an incomplete object.')
          copyCompleted = true
        },
      }))
      let stored: StorageObjectMetadata
      try {
        stored = await storageCall(() => destination.put({
          key: targetKey, body: uploadBody, contentType: original.contentType, filename: original.filename,
          maxBytes: model.upload!.maxSizeBytes,
          ...(original.width === undefined ? {} : { width: original.width }),
          ...(original.height === undefined ? {} : { height: original.height }),
        }))
      } catch (error) {
        await uploadBody.cancel(error).catch(() => undefined)
        throw error
      }
      if (stored.key !== targetKey) throw new OperationError('INVALID_OPERATION', 'The destination cannot provide an idempotent migration key.')
      if (!copyCompleted) {
        await uploadBody.cancel().catch(() => undefined)
        throw new OperationError('INVALID_OPERATION', 'The destination stopped before verifying the complete source.')
      }
      sourceDigest = sourceHash.digest('hex')
    }
    try {
      const verified = await storageCall(() => destination.get({ key: targetKey }))
      if (!verified || verified.key !== targetKey || verified.size !== original.size ||
        verified.contentType !== original.contentType || verified.filename !== original.filename ||
        verified.width !== original.width || verified.height !== original.height) {
        await verified?.body.cancel().catch(() => undefined)
        throw new OperationError('INVALID_OPERATION', 'The destination copy metadata could not be verified.')
      }
      const destinationDigest = await storageCall(() => digestBody(verified.body, original.size))
      if (sourceDigest !== destinationDigest)
        throw new OperationError('INVALID_OPERATION', 'The destination copy content does not match the source.')
      const latest = await storageCall(() => source.stat(current.objectKey))
      if (!sameMediaSource(original, latest)) throw new OperationError('CONCURRENCY_CONFLICT', 'The source changed while it was copied.')
      const moved = await transaction(async (_tx, db) => {
        const journal = dbMedia(db)
        const locked = await journal.lockObject(input)
        if (!locked || locked.state !== 'ready' || locked.storage !== input.sourceStorage || locked.objectKey !== input.sourceKey) return false
        const sourceNow = await storageCall(() => source.stat(locked.objectKey))
        if (!sameMediaSource(original, sourceNow)) return false
        const inspectionVersion = mediaSourceVersion(verified)
        const nextInspection = locked.file?.inspection ? {
          ...locked.file.inspection, sourceVersion: inspectionVersion,
          warnings: locked.file.inspection.warnings.map(warning => ({ ...warning, sourceVersion: inspectionVersion })),
        } : undefined
        await journal.putObject({ ...locked, storage: destination.id, objectKey: targetKey,
          ...(locked.file ? { file: { ...locked.file, ...(nextInspection ? { inspection: nextInspection } : {}) } } : {}) })
        return true
      })
      return { status: moved ? 'migrated' : 'source-changed', sourceVersion: input.expectedSourceVersion, destination: destination.id, destinationKey: targetKey }
    } catch (error) {
      await sourceRead.body.cancel(error).catch(() => undefined)
      throw error
    }
  }
  const cleanup = async (model: string, id: string, cutoff?: number) => transaction(async (tx, db) => {
    const media = dbMedia(db)
    if (activeUploads.has(id)) return 'active' as const
    const object = await media.lockObject({ model, id }, true)
    if (!object) return await media.findObject({ model, id }) ? 'active' as const : 'absent' as const
    if (object.state === 'ready') return 'ready' as const
    if (object.state === 'staged') {
      const multipart = object.uploadIntent?.multipart
      const stillValid = multipart
        ? object.uploadIntent!.status !== 'cancelled' && Date.parse(object.uploadIntent!.expiresAt) > Date.now()
        : cutoff === undefined || Date.parse(object.createdAt) > cutoff
      if (stillValid) return 'staged' as const
    }
    // A committed document is authoritative even when the upload acknowledgement was lost.
    if (await tx.findById({ model, id })) return 'staged' as const
    const adapter = storageFor(object.storage)
    if (!adapter) return 'storage-unavailable' as const
    const cleanupIntent = object.uploadIntent
    if (cleanupIntent?.multipart) {
      let completed: StorageObjectMetadata | null
      try { completed = await adapter.stat(object.objectKey) }
      catch { return 'storage-unavailable' as const }
      if (!completed) {
        try {
          if (!adapter.multipart) throw new Error('Multipart cleanup is unavailable.')
          await adapter.multipart.abort({ key: object.objectKey, uploadId: cleanupIntent.multipart.uploadId })
        } catch {
          await media.updateUploadIntent({ model, id, intent: { ...cleanupIntent,
            multipart: { ...cleanupIntent.multipart, cleanupStatus: 'failed' } } })
          return 'cleanup-failed' as const
        }
      }
    }
    try { if (!await media.sharedKey(object, 'object')) await adapter.delete(object.objectKey) }
    catch {
      if (object.uploadIntent?.multipart) await media.updateUploadIntent({ model, id, intent: { ...object.uploadIntent,
        multipart: { ...object.uploadIntent.multipart, cleanupStatus: 'failed' } } })
      return 'cleanup-failed' as const
    }
    for (const entry of await media.listRenditions({ model, id })) {
      const rendition = await media.lockRendition({ model, id, renditionId: entry.renditionId }, true)
      if (!rendition) continue
      const renditionAdapter = storageFor(rendition.storage)
      if (!renditionAdapter) return 'cleanup-failed' as const
      try {
        if (!await media.sharedKey(rendition, rendition) && await renditionAdapter.stat(rendition.objectKey)) await renditionAdapter.delete(rendition.objectKey)
        await media.removeRendition({ model, id, renditionId: rendition.renditionId })
      } catch { return 'cleanup-failed' as const }
    }
    for (const prior of await media.retainedSources({ model, id })) {
      const owner = storageFor(prior.storage)
      if (!owner) return 'cleanup-failed' as const
      try { if (!await media.sharedKey(prior, 'history')) await owner.delete(prior.objectKey) }
      catch { return 'cleanup-failed' as const }
    }
    await media.removeSources({ model, id })
    await media.removeObject({ model, id })
    return 'cleaned' as const
  })
  const queryMedia = () => {
      if (!database?.documents.media) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter does not provide media queries.', { errorReason: 'mediaReferenceIndexUnavailable' })
    return database.documents.media
  }
  const checkIdentity = ({ model, id }: MediaIdentity) => {
    modelFor(model)
    if (!isDocumentId(id) || !/_[0-7][^_]{25}$/.test(id)) {
      throw new OperationError('INVALID_DOCUMENT_ID', 'Invalid asset identity.', { errorReason: 'mediaAssetUnavailable' })
    }
  }
  const buildRetirementReview = async (input: MediaIdentity & { readonly context?: OperationContext }): Promise<MediaRetirementReview> => {
    checkIdentity(input)
    const { model } = modelFor(input.model)
    requireLifecycleAction(model, 'delete')
    const actor = input.context?.actor
    if (!actor?.id || actor.type === 'unknown') throw new OperationError('RECORD_ACCESS_DENIED', 'An authenticated actor is required to review permanent deletion.')
    const document = await assertDocument(model.id, input.id, input.context)
    if (!document) throw new OperationError('OPERATION_NOT_FOUND', 'Asset no longer exists.', { errorReason: 'mediaAssetUnavailable' })
    const usage = await media.usage({ model: model.id, id: input.id, ...(input.context ? { context: input.context } : {}), limit: 1 })

    let referenceFingerprint: string | null = null
    try { referenceFingerprint = await transaction((_tx, db) => dbMedia(db).retirementFingerprint?.({ model: model.id, id: input.id }) ?? Promise.resolve(null)) }
    catch { referenceFingerprint = null }

    const object = await queryMedia().findObject({ model: model.id, id: input.id }).catch(() => null)
    let sourceVersion: string | undefined
    let currentSourceVerified = false
    let sharedObject = false
    let currentSourceBinding: unknown
    if (object?.state === 'ready') {
      const adapter = storageFor(object.storage)
      let metadata: StorageObjectMetadata | null = null
      try { metadata = await adapter?.stat(object.objectKey) ?? null } catch { metadata = null }
      sourceVersion = metadata ? mediaSourceVersion(metadata) : undefined
      const recordedVersion = mediaInspection(object.file)?.sourceVersion
      currentSourceVerified = !!metadata && metadata.key === object.objectKey && recordedVersion === sourceVersion
      if (metadata && adapter) {
        try {
          sharedObject = await transaction((_tx, db) => dbMedia(db).sharedKey(
            { model: model.id, id: input.id, storage: object.storage, objectKey: object.objectKey }, 'object'))
        } catch { currentSourceVerified = false }
      }
      if (sharedObject) currentSourceVerified = false
      currentSourceBinding = [object.storage, object.objectKey, object.state, recordedVersion ?? null, sourceVersion ?? null, !!adapter, sharedObject]
    } else currentSourceBinding = [object?.storage ?? null, object?.objectKey ?? null, object?.state ?? 'missing']

    let retainedSources: readonly (DocumentReference & {
      readonly storage: string; readonly objectKey: string; readonly version: string
    })[] = []
    let retainedSourcesVerified = true
    try {
      retainedSources = await queryMedia().retainedSources({ model: model.id, id: input.id }, retirementInventoryLimit + 1)
      if (retainedSources.length > retirementInventoryLimit) retainedSourcesVerified = false
    } catch { retainedSourcesVerified = false }
    const retainedSourceBinding: unknown[] = []
    for (const retained of retainedSources.slice(0, retirementInventoryLimit)) {
      const adapter = storageFor(retained.storage)
      let metadata: StorageObjectMetadata | null = null
      try { metadata = await adapter?.stat(retained.objectKey) ?? null } catch { metadata = null }
      const currentVersion = metadata ? mediaSourceVersion(metadata) : undefined
      let shared = false
      if (adapter && metadata) {
        try { shared = await transaction((_tx, db) => dbMedia(db).sharedKey(retained, 'history')) }
        catch { retainedSourcesVerified = false }
      }
      if (!adapter || metadata?.key !== retained.objectKey || currentVersion !== retained.version || shared) retainedSourcesVerified = false
      retainedSourceBinding.push([retained.storage, retained.objectKey, retained.version, currentVersion ?? null, !!adapter, shared])
    }
    retainedSourceBinding.sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))

    const referenceIndex = usage.ready && referenceFingerprint ? 'complete' : 'incomplete'
    const assetVersion = Number.isSafeInteger(document.version) && document.version! > 0 ? 'verified' : 'incomplete'
    const currentSource = currentSourceVerified ? 'verified' : 'incomplete'
    const retainedEvidence = retainedSources.length === 0 ? (retainedSourcesVerified ? 'none' : 'incomplete')
      : retainedSourcesVerified ? 'verified' : 'incomplete'
    const status = usage.retirement === 'blocked' ? 'blocked'
      : referenceIndex !== 'complete' || assetVersion !== 'verified' || currentSource !== 'verified' || retainedEvidence === 'incomplete' ? 'incomplete'
        : usage.retirement ?? 'incomplete'
    const expectedVersion = document.version
    const authorization = input.context?.authorization
    const authorizationCanReadHistory = !authorization || authorization.superAdmin || authorization.permissions.includes('revisions:read')
    const evidence = {
      referenceIndex,
      assetVersion,
      currentSource,
      retainedSources: !authorizationCanReadHistory ? 'incomplete' : retainedEvidence,
    } as const
    const binding = [
      'media-retirement-review/v1', model.id, input.id, actor.type, actor.id, 'media.permanent-delete',
      expectedVersion ?? null, sourceVersion ?? null, status, evidence, referenceFingerprint,
      [usage.total, usage.documents, usage.working, usage.published, usage.historical, usage.pinned ?? null, usage.posters],
      currentSourceBinding, retainedSourceBinding,
      authorization ? [[...authorization.roles].sort(), [...authorization.permissions].sort(), authorization.superAdmin,
        authorization.models === '*' ? '*' : authorization.models ? [...authorization.models].sort() : null,
        authorization.locales === '*' ? '*' : authorization.locales ? [...authorization.locales].sort() : null,
        authorization.unrestrictedSecretFields === true] : null,
    ]
    const impactToken = createHmac('sha256', retirementSecret).update(JSON.stringify(binding)).digest('hex')
    return {
      model: model.id, id: input.id, actor: { type: actor.type as 'user' | 'system' | 'integration', id: actor.id },
      scope: 'media.permanent-delete', expectedVersion: expectedVersion ?? 0, ...(sourceVersion ? { expectedSourceVersion: sourceVersion } : {}),
      status, evidence, impactToken,
    }
  }
  const createUploadTransfer: MediaAPI['createUploadTransfer'] = async input => {
    if (!uploadTransport) throw new OperationError('INVALID_OPERATION', 'An external upload transport is not configured.', { errorReason: 'mediaUploadTransportUnavailable' })
    if (typeof input.subject !== 'string' || !input.subject || input.subject.length > 256) throw new OperationError('INVALID_OPERATION', 'An authenticated upload subject is required.', { errorReason: 'mediaUploadTransportUnavailable' })
    const { model, adapter: fallback } = modelFor(input.model)
    const adapter = uploadAdapter(model, fallback, input.destination, uploadTransport.storage)
    requireLifecycleAction(model, 'create')
    if (adapter.id !== uploadTransport.storage || !adapter.capabilities.directUpload || !adapter.capabilities.directUploadProtocols?.includes(uploadTransport.protocol)) throw new OperationError('INVALID_OPERATION', `Storage provider "${adapter.id}" does not support configured external uploads.`, { errorReason: 'mediaUploadTransportUnavailable' })
    const filename = sanitizeFilename(input.filename)
    if (!/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(input.contentType)) throw new OperationError('INVALID_OPERATION', 'The upload content type is invalid.', { errorReason: 'mediaFormatInvalid' })
    const limit = Math.min(model.upload!.maxSizeBytes, uploadTransport.maxSizeBytes ?? 90_000_000)
    if (!Number.isSafeInteger(input.size) || input.size < 1 || input.size > limit) throw new OperationError('INVALID_OPERATION', 'The file exceeds the configured external upload limit.', { errorReason: 'uploadTooLarge', params: { limit } })
    if (!isMimeAllowed(model.upload!.mimeTypes, input.contentType)) throw new OperationError('INVALID_OPERATION', `File type "${input.contentType}" is not allowed for model "${model.id}".`, { errorReason: 'mediaTypeNotAllowed', params: { mime: input.contentType } })
    const id = createDocumentId(model.idPrefix)
    const now = Date.now()
    const expiresAt = new Date(now + 10 * 60_000).toISOString()
    if (uploadTransport.protocol === S3_MULTIPART_UPLOAD_PROTOCOL) {
      if (!adapter.multipart || !input.origin) throw new OperationError('INVALID_OPERATION', 'The selected storage provider cannot resume multipart uploads.', { errorReason: 'mediaUploadTransportUnavailable' })
      const partCount = Math.ceil(input.size / S3_MULTIPART_PART_SIZE)
      if (partCount < 1 || partCount > 10_000) throw new OperationError('INVALID_OPERATION', 'The upload exceeds provider multipart limits.', { errorReason: 'uploadTooLarge', params: { limit } })
      const id = createDocumentId(model.idPrefix)
      const objectKey = randomUUID()
      const now = Date.now()
      const expiresAt = new Date(now + 10 * 60_000).toISOString()
      let origin: URL
      try { origin = new URL(input.origin) } catch { throw new OperationError('INVALID_CONFIG', 'A configured application origin is required for multipart upload.', { errorReason: 'mediaUploadTransportUnavailable' }) }
      if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))) throw new OperationError('INVALID_CONFIG', 'Multipart upload requires an HTTPS application origin.', { errorReason: 'mediaUploadTransportUnavailable' })
      const uploadEndpoint = new URL(`admin/media/upload-intents/${encodeURIComponent(model.id)}/${encodeURIComponent(id)}/parts`, origin).toString()
      const uploadId = await adapter.multipart.create({ key: objectKey, contentType: input.contentType, filename })
      const ticket = randomUUID() + randomUUID()
      const uploadIntent: NonNullable<MediaObjectRecord['uploadIntent']> = {
        ticketHash: ticketHash(ticket), filename, contentType: input.contentType, size: input.size,
        expiresAt, transport: uploadTransport.id, protocol: uploadTransport.protocol, status: 'claimed', subject: input.subject, origin: origin.origin,
        multipart: { uploadId, partSize: S3_MULTIPART_PART_SIZE },
      }
      try {
        await transaction(async (_tx, db) => dbMedia(db).putObject({ model: model.id, id, objectKey, storage: adapter.id,
          state: 'staged', createdAt: new Date(now).toISOString(), uploadIntent }))
      } catch (error) {
        await adapter.multipart.abort({ key: objectKey, uploadId }).catch(() => undefined)
        throw error
      }
      return { model: model.id, id, ticket, endpoint: uploadEndpoint, filename, contentType: input.contentType,
        size: input.size, expiresAt, protocolVersion: 2, multipart: { partSize: S3_MULTIPART_PART_SIZE, partCount } }
    }
    if (!uploadTransport.endpoint || !uploadTransport.secret) throw new OperationError('INVALID_CONFIG', 'The configured upload transport is incomplete.', { errorReason: 'mediaUploadTransportUnavailable' })
    const endpoint = `${uploadTransport.endpoint.replace(/\/$/, '')}/sanity-storage/upload`
    let claimOrigin: URL
    try { claimOrigin = new URL(input.origin) } catch { throw new OperationError('INVALID_CONFIG', 'A configured application origin is required for external upload tickets.', { errorReason: 'mediaUploadTransportUnavailable' }) }
    if (claimOrigin.protocol !== 'https:' && !(claimOrigin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(claimOrigin.hostname))) throw new OperationError('INVALID_CONFIG', 'External upload tickets require an HTTPS app origin.', { errorReason: 'mediaUploadTransportUnavailable' })
    if (claimOrigin.pathname === '/') claimOrigin.pathname = '/api/'
    const claimEndpoint = new URL(`media/upload-intents/${encodeURIComponent(model.id)}/${encodeURIComponent(id)}/claim`, claimOrigin).toString()
    const provider = adapter.directUploadContext
    if (!provider?.projectId || !provider.dataset || typeof input.subject !== 'string' || !input.subject || input.subject.length > 256) throw new OperationError('INVALID_OPERATION', 'The configured provider cannot issue a bound upload ticket.', { errorReason: 'mediaUploadTransportUnavailable' })
    const claims = { audience: endpoint, claimEndpoint, collection: model.id, dataset: provider.dataset, expiresAt: now + 10 * 60_000, filename, issuedAt: now,
      maxSize: limit, mimeType: input.contentType, nonce: randomUUID(), operation: 'create' as const, projectId: provider.projectId, size: input.size, subject: input.subject, version: SANITY_UPLOAD_PROTOCOL_VERSION }
    const { token: ticket } = await signSanityUploadTicket(claims, uploadTransport.secret)
    const uploadIntent: NonNullable<MediaObjectRecord['uploadIntent']> = {
      ticketHash: ticketHash(ticket), filename, contentType: input.contentType, size: input.size,
      expiresAt, transport: uploadTransport.id, protocol: uploadTransport.protocol, status: 'pending', subject: input.subject,
      nonce: claims.nonce, claimEndpoint,
    }
    const reservation: MediaObjectRecord = { model: model.id, id, objectKey: randomUUID(), storage: adapter.id,
      state: 'staged', createdAt: new Date().toISOString(), uploadIntent }
    await transaction(async (_tx, db) => dbMedia(db).putObject(reservation))
    return { model: model.id, id, ticket, endpoint, filename, contentType: input.contentType, size: input.size, expiresAt, protocolVersion: SANITY_UPLOAD_PROTOCOL_VERSION }
  }
  const resumeUploadTransfer: MediaAPI['resumeUploadTransfer'] = async input => {
    checkIdentity(input)
    const object = await queryMedia().findObject(input)
    const intent = object?.uploadIntent
    verifyTicket(input.ticket, intent?.ticketHash)
    const active = object?.state === 'staged' && intent?.status === 'claimed'
    const finalizing = object?.state === 'staged' && intent?.status === 'finalizing'
    const completed = object?.state === 'ready' && intent?.status === 'completed'
    if (!object || !intent || intent.protocol !== S3_MULTIPART_UPLOAD_PROTOCOL ||
      (!active && !finalizing && !completed) || intent.subject !== input.subject || !intent.multipart || !matchesUploadOrigin(intent, input.origin))
      throw new OperationError('INVALID_OPERATION', 'The multipart upload intent is unavailable.', { errorReason: 'mediaUploadIntentUnavailable' })
    if (!completed && Date.parse(intent.expiresAt) <= Date.now()) {
      await cancelUploadTransfer(input)
      throw new OperationError('INVALID_OPERATION', 'The multipart upload intent has expired.', { errorReason: 'mediaUploadIntentExpired' })
    }
    const adapter = storageFor(object.storage)
    if (!adapter?.multipart || adapter.id !== uploadTransport?.storage || !adapter.capabilities.directUploadProtocols?.includes(S3_MULTIPART_UPLOAD_PROTOCOL)) throw new OperationError('INVALID_OPERATION', 'The multipart destination is unavailable.', { errorReason: 'mediaUploadTransportUnavailable' })
    requireLifecycleAction(modelFor(input.model).model, 'create')
    const partCount = Math.ceil(intent.size / intent.multipart.partSize)
    if (finalizing || completed) return { partSize: intent.multipart.partSize, partCount, completedParts: [], finalizing: true }
    const providerParts = await adapter.multipart.listParts({ key: object.objectKey, uploadId: intent.multipart.uploadId })
    const validParts = providerParts.map(partEvidence).filter(part => part.partNumber <= partCount && part.size === expectedMultipartPartSize(intent, part.partNumber))
    await transaction(async (_tx, db) => {
      const journal = dbMedia(db)
      const current = await journal.lockObject(input)
      verifyTicket(input.ticket, current?.uploadIntent?.ticketHash)
      if (!current?.uploadIntent?.multipart || current.uploadIntent.status !== 'claimed' || current.uploadIntent.subject !== input.subject ||
        !matchesUploadOrigin(current.uploadIntent, input.origin) || Date.parse(current.uploadIntent.expiresAt) <= Date.now())
        throw new OperationError('INVALID_OPERATION', 'The multipart upload intent changed during reconciliation.', { errorReason: 'mediaUploadIntentUnavailable' })
      await journal.updateUploadIntent({ ...input, intent: { ...current.uploadIntent, multipart: { ...current.uploadIntent.multipart, confirmedParts: validParts } } })
    })
    return { partSize: intent.multipart.partSize, partCount, completedParts: validParts.map(part => part.partNumber) }
  }
  const uploadTransferPart: MediaAPI['uploadTransferPart'] = async input => {
    checkIdentity(input)
    const object = await queryMedia().findObject(input)
    const intent = object?.uploadIntent
    verifyTicket(input.ticket, intent?.ticketHash)
    if (!object || object.state !== 'staged' || !intent?.multipart || intent.protocol !== S3_MULTIPART_UPLOAD_PROTOCOL ||
      intent.status !== 'claimed' || intent.subject !== input.subject || !matchesUploadOrigin(intent, input.origin) || Date.parse(intent.expiresAt) <= Date.now())
      throw new OperationError('INVALID_OPERATION', 'The multipart upload intent is unavailable.', { errorReason: 'mediaUploadIntentUnavailable' })
    const partSize = expectedMultipartPartSize(intent, input.partNumber)
    if (!Number.isSafeInteger(input.size) || input.size !== partSize) throw new OperationError('INVALID_OPERATION', 'The uploaded part has an invalid length.', { errorReason: 'mediaUploadCompletionInvalid' })
    const model = modelFor(input.model).model
    requireLifecycleAction(model, 'create')
    const adapter = storageFor(object.storage)
    if (!adapter?.multipart || adapter.id !== uploadTransport?.storage || !adapter.capabilities.directUploadProtocols?.includes(S3_MULTIPART_UPLOAD_PROTOCOL)) throw new OperationError('INVALID_OPERATION', 'The multipart destination is unavailable.', { errorReason: 'mediaUploadTransportUnavailable' })
    const multipartAdapter = adapter.multipart
    const part = await transaction(async (_tx, db) => {
      const journal = dbMedia(db)
      const current = await journal.lockObject(input)
      verifyTicket(input.ticket, current?.uploadIntent?.ticketHash)
      const currentIntent = current?.uploadIntent
      if (current?.state !== 'staged' || !currentIntent?.multipart || currentIntent.protocol !== S3_MULTIPART_UPLOAD_PROTOCOL ||
        currentIntent.status !== 'claimed' || currentIntent.subject !== input.subject || !matchesUploadOrigin(currentIntent, input.origin) ||
        Date.parse(currentIntent.expiresAt) <= Date.now() || current.storage !== adapter.id ||
        expectedMultipartPartSize(currentIntent, input.partNumber) !== input.size)
        throw new OperationError('INVALID_OPERATION', 'The multipart upload was cancelled while a part was stored.', { errorReason: 'mediaUploadIntentUnavailable' })
      const part = partEvidence(await multipartAdapter.uploadPart({ key: current.objectKey, uploadId: currentIntent.multipart.uploadId,
        partNumber: input.partNumber, size: input.size, body: input.body }))
      if (part.partNumber !== input.partNumber || part.size !== input.size)
        throw new OperationError('UPLOAD_FAILED', 'The storage provider confirmed a different part.')
      const confirmed = (currentIntent.multipart.confirmedParts ?? []).filter(item => item.partNumber !== part.partNumber)
      await journal.updateUploadIntent({ ...input, intent: { ...currentIntent, multipart: {
        ...currentIntent.multipart, confirmedParts: [...confirmed, part].sort((a, b) => a.partNumber - b.partNumber),
      } } })
      return part
    })
    return { partNumber: part.partNumber, size: part.size }
  }
  const claimUploadTransfer = async (input: MediaIdentity & { ticket: string }): Promise<void> => {
    checkIdentity(input)
    const object = await queryMedia().findObject(input)
    const intent = object?.uploadIntent
    verifyTicket(input.ticket, intent?.ticketHash)
    const activeIntent = object?.state === 'staged' && ['pending', 'claimed'].includes(intent?.status ?? '')
    const completedIntent = object?.state === 'ready' && intent?.status === 'completed'
    if (!object || !intent || (!activeIntent && !completedIntent) || intent.transport !== uploadTransport?.id || intent.protocol !== uploadTransport.protocol) throw new OperationError('INVALID_OPERATION', 'The upload intent is unavailable.', { errorReason: 'mediaUploadIntentUnavailable' })
    if (!uploadTransport?.secret) throw new OperationError('INVALID_CONFIG', 'The Sanity upload secret is unavailable.', { errorReason: 'mediaUploadTransportUnavailable' })
    const claims = await verifySanityUploadTicket(input.ticket, uploadTransport.secret, { audience: uploadEndpoint() })
    if (claims.collection !== input.model || claims.nonce !== intent.nonce || claims.subject !== intent.subject || claims.claimEndpoint !== intent.claimEndpoint || claims.filename !== intent.filename || claims.mimeType !== intent.contentType || claims.size !== intent.size) throw new OperationError('INVALID_OPERATION', 'The upload ticket does not match the persisted intent.', { errorReason: 'mediaUploadIntentUnavailable' })
    if (Date.parse(intent.expiresAt) <= Date.now()) throw new OperationError('INVALID_OPERATION', 'The upload intent has expired.', { errorReason: 'mediaUploadIntentExpired' })
    const { model } = modelFor(input.model)
    const adapter = storageFor(object.storage)
    if (activeIntent) requireLifecycleAction(model, 'create')
    if (!adapter || adapter.id !== uploadTransport.storage || !adapter.capabilities.directUpload) throw new OperationError('INVALID_OPERATION', 'The upload destination no longer matches the authorized provider.', { errorReason: 'mediaUploadTransportUnavailable' })
    if (activeIntent) checkPendingUpload(model, adapter, intent)
    await transaction(async (_tx, db) => {
      const journal = dbMedia(db)
      const current = await journal.lockObject(input)
      verifyTicket(input.ticket, current?.uploadIntent?.ticketHash)
      const currentActive = current?.state === 'staged' && ['pending', 'claimed'].includes(current.uploadIntent?.status ?? '')
      const currentCompleted = current?.state === 'ready' && current.uploadIntent?.status === 'completed'
      if (!current?.uploadIntent || (!currentActive && !currentCompleted) || Date.parse(current.uploadIntent.expiresAt) <= Date.now()) throw new OperationError('INVALID_OPERATION', 'The upload intent is cancelled or expired.', { errorReason: 'mediaUploadIntentUnavailable' })
      if (current.uploadIntent.status === 'pending') await journal.updateUploadIntent({ ...input, intent: { ...current.uploadIntent, status: 'claimed' } })
    })
  }
  const cancelUploadTransfer = async (input: MediaIdentity & { ticket: string; subject?: string; origin?: string }): Promise<boolean> => {
    checkIdentity(input)
    const cancelled = await transaction(async (_tx, db) => {
      const journal = dbMedia(db)
      const object = await journal.lockObject(input)
      verifyTicket(input.ticket, object?.uploadIntent?.ticketHash)
      if (!object?.uploadIntent) throw new OperationError('INVALID_OPERATION', 'The upload intent is unavailable.', { errorReason: 'mediaUploadIntentUnavailable' })
      if (input.subject !== undefined && object.uploadIntent.subject !== input.subject) throw new OperationError('INVALID_OPERATION', 'The upload intent belongs to another actor.', { errorReason: 'mediaUploadIntentUnavailable' })
      if (object.uploadIntent.protocol === S3_MULTIPART_UPLOAD_PROTOCOL && !matchesUploadOrigin(object.uploadIntent, input.origin ?? '')) throw new OperationError('INVALID_OPERATION', 'The upload intent belongs to another origin.', { errorReason: 'mediaUploadIntentUnavailable' })
      if (object.uploadIntent.status === 'cancelled') return object
      if (['pending', 'claimed'].includes(object.uploadIntent.status) && object.state === 'staged') {
        const next = { ...object, uploadIntent: { ...object.uploadIntent, status: 'cancelled' as const,
          ...(object.uploadIntent.multipart ? { multipart: { ...object.uploadIntent.multipart, cleanupStatus: 'pending' as const } } : {}) } }
        await journal.updateUploadIntent({ ...input, intent: next.uploadIntent! })
        return next
      }
      return null
    })
    if (!cancelled) return false
    const multipart = cancelled.uploadIntent?.multipart
    if (!multipart) return true
    const adapter = storageFor(cancelled.storage)
    try {
      if (!adapter?.multipart) throw new Error('Multipart cleanup is unavailable.')
      await adapter.multipart.abort({ key: cancelled.objectKey, uploadId: multipart.uploadId })
      await transaction(async (_tx, db) => {
        const journal = dbMedia(db)
        const current = await journal.lockObject(input)
        verifyTicket(input.ticket, current?.uploadIntent?.ticketHash)
        if (current?.uploadIntent?.status === 'cancelled' && current.uploadIntent.multipart) {
          await journal.removeObject(input)
        }
      })
      return true
    } catch {
      await transaction(async (_tx, db) => {
        const journal = dbMedia(db)
        const current = await journal.lockObject(input)
        if (current?.uploadIntent?.status === 'cancelled' && current.uploadIntent.multipart)
          await journal.updateUploadIntent({ ...input, intent: { ...current.uploadIntent, multipart: { ...current.uploadIntent.multipart, cleanupStatus: 'failed' } } })
      }).catch(() => undefined)
      return false
    }
  }
  const completeUploadTransfer = async (input: MediaIdentity & { ticket: string; receipt?: string; subject: string; origin?: string }) => {
    checkIdentity(input)
    const initial = await queryMedia().findObject(input)
    verifyTicket(input.ticket, initial?.uploadIntent?.ticketHash)
    const intent = initial?.uploadIntent
    if (!initial || !intent) throw new OperationError('INVALID_OPERATION', 'The upload intent is unavailable.', { errorReason: 'mediaUploadIntentUnavailable' })
    if (intent.transport !== uploadTransport?.id || intent.protocol !== uploadTransport.protocol) throw new OperationError('INVALID_OPERATION', 'The upload intent no longer matches the configured transport protocol.', { errorReason: 'mediaUploadTransportUnavailable' })
    const multipart = intent.protocol === S3_MULTIPART_UPLOAD_PROTOCOL ? intent.multipart : undefined
    let context: { ticket: { collection: string; subject: string; nonce?: string; dataset: string; projectId: string }; receipt: { assetId: string; size: number; filename: string; mimeType: string; dataset: string; projectId: string } }
    let objectKey: string
    if (multipart) {
      if (intent.subject !== input.subject || !matchesUploadOrigin(intent, input.origin ?? '') || !['claimed', 'finalizing', 'completed'].includes(intent.status)) throw new OperationError('INVALID_OPERATION', 'The multipart upload intent is unavailable.', { errorReason: 'mediaUploadIntentUnavailable' })
      objectKey = initial.objectKey
      const { model } = modelFor(input.model)
      const adapter = storageFor(initial.storage)
      requireLifecycleAction(model, 'create')
      if (!adapter?.multipart || adapter.id !== uploadTransport?.storage) throw new OperationError('INVALID_OPERATION', 'The multipart destination is unavailable.', { errorReason: 'mediaUploadTransportUnavailable' })
      const multipartAdapter = adapter.multipart
      if (intent.status !== 'completed') {
        const finalization = await transaction(async (_tx, db) => {
          const journal = dbMedia(db)
          const current = await journal.lockObject(input)
          verifyTicket(input.ticket, current?.uploadIntent?.ticketHash)
          if (!current?.uploadIntent?.multipart || current.uploadIntent.subject !== input.subject ||
            !['claimed', 'finalizing'].includes(current.uploadIntent.status) || Date.parse(current.uploadIntent.expiresAt) <= Date.now())
            throw new OperationError('INVALID_OPERATION', 'The multipart upload is cancelled or expired.', { errorReason: 'mediaUploadIntentUnavailable' })
          const now = Date.now()
          const leaseActive = current.uploadIntent.status === 'finalizing' && current.uploadIntent.finalizingAt !== undefined &&
            now - Date.parse(current.uploadIntent.finalizingAt) < 60_000
          // Completed S3 uploads no longer have a listable upload ID, even after the lease expires.
          if (current.uploadIntent.status === 'finalizing' && await adapter.stat(current.objectKey)) return 'stored' as const
          if (leaseActive) return 'busy' as const
          const providerParts = (await multipartAdapter.listParts({ key: current.objectKey, uploadId: current.uploadIntent.multipart.uploadId })).map(partEvidence)
          const count = Math.ceil(current.uploadIntent.size / current.uploadIntent.multipart.partSize)
          const completeParts = providerParts.length === count && providerParts.every((part, index) =>
            part.partNumber === index + 1 && part.size === expectedMultipartPartSize(current.uploadIntent!, index + 1) && Boolean(part.etag))
          if (!completeParts) {
            if (current.uploadIntent.status === 'finalizing') {
              const { finalizingAt: _finalizingAt, ...claimedIntent } = current.uploadIntent
              await journal.updateUploadIntent({ ...input, intent: { ...claimedIntent, status: 'claimed',
                multipart: { ...current.uploadIntent.multipart, confirmedParts: providerParts } } })
              return 'incomplete' as const
            }
            throw new OperationError('INVALID_OPERATION', 'The multipart upload is incomplete or its provider evidence is invalid.', { errorReason: 'mediaUploadCompletionInvalid' })
          }
          await journal.updateUploadIntent({ ...input, intent: { ...current.uploadIntent, status: 'finalizing',
            finalizingAt: new Date(now).toISOString(), providerObjectKey: current.objectKey } })
          return providerParts
        })
        if (finalization === 'incomplete') throw new OperationError('INVALID_OPERATION', 'The multipart upload is incomplete. Resume and send its missing parts.', { errorReason: 'mediaUploadCompletionInvalid' })
        if (finalization === 'busy') throw new OperationError('UPLOAD_FAILED', 'Another finalizer is resolving this multipart upload.', { errorReason: 'mediaUploadOutcomeUnknown' })
        if (finalization !== 'stored') {
          try { await adapter.multipart.complete({ key: objectKey, uploadId: multipart.uploadId, parts: finalization }) }
          catch (error) {
            if (!await adapter.stat(objectKey)) throw error
          }
        }
      }
      context = { ticket: { collection: input.model, subject: input.subject, ...(intent.nonce === undefined ? {} : { nonce: intent.nonce }), dataset: '', projectId: '' },
        receipt: { assetId: objectKey, size: intent.size, filename: intent.filename, mimeType: intent.contentType, dataset: '', projectId: '' } }
    } else {
      if (!input.receipt || !uploadTransport?.secret || !uploadTransport.endpoint) throw new OperationError('INVALID_OPERATION', 'The upload receipt is unavailable.', { errorReason: 'mediaUploadCompletionInvalid' })
      context = await verifyFinalizableSanityUploadContext({ sanityUpload: { protocolVersion: SANITY_UPLOAD_PROTOCOL_VERSION, ticket: input.ticket, receipt: input.receipt } }, uploadTransport.secret, { audience: uploadEndpoint(), ...(uploadTransport.maxSizeBytes === undefined ? {} : { maxSizeBytes: uploadTransport.maxSizeBytes }) })
      objectKey = context.receipt.assetId
      if (typeof objectKey !== 'string' || objectKey.length > 255 || !/^(?:image|file)-[A-Za-z0-9_-]+-[A-Za-z0-9._-]+$/.test(objectKey)) throw new OperationError('INVALID_OPERATION', 'The provider object identity is invalid.', { errorReason: 'mediaUploadCompletionInvalid' })
    }
    if (context.ticket.collection !== input.model || context.ticket.subject !== input.subject || context.ticket.nonce !== intent.nonce || intent.subject !== input.subject || context.receipt.assetId !== intent.providerObjectKey && intent.providerObjectKey !== undefined) throw new OperationError('INVALID_OPERATION', 'The upload receipt does not match the authorized intent.', { errorReason: 'mediaUploadCompletionInvalid' })
    const { model } = modelFor(input.model)
    const adapter = storageFor(initial.storage)
    requireLifecycleAction(model, 'create')
    if (!adapter || adapter.id !== uploadTransport?.storage || !adapter.capabilities.directUpload || !adapter.capabilities.directUploadProtocols?.includes(intent.protocol)) throw new OperationError('INVALID_OPERATION', 'The completion destination does not match the authorized provider.', { errorReason: 'mediaUploadTransportUnavailable' })
    const receiptHash = createHash('sha256').update(input.receipt ?? `multipart:${multipart?.uploadId ?? ''}`).digest('hex')
    if (intent.status === 'completed') {
      if (intent.receiptHash !== receiptHash && intent.providerObjectKey !== objectKey) throw new OperationError('INVALID_OPERATION', 'The receipt identifies a different provider object than the completed upload.', { errorReason: 'mediaUploadCompletionInvalid' })
      const document = await assertDocument(input.model, input.id)
      const metadata = await adapter.stat(initial.objectKey)
      if (document && metadata) return { document, file: enrich(metadata) }
      throw new OperationError('UPLOAD_FAILED', 'The completed upload is not available for recovery.', { errorReason: 'mediaUploadOutcomeUnknown' })
    }
    checkPendingUpload(model, adapter, intent)
    if (!['claimed', 'finalizing'].includes(intent.status) || Date.parse(intent.expiresAt) + 15 * 60_000 <= Date.now()) throw new OperationError('INVALID_OPERATION', 'The upload intent is not claimed or its receipt has expired.', { errorReason: 'mediaUploadIntentUnavailable' })
    if (context.receipt.size !== intent.size || context.receipt.filename !== intent.filename || context.receipt.mimeType !== intent.contentType || context.receipt.dataset !== context.ticket.dataset || context.receipt.projectId !== context.ticket.projectId) throw new OperationError('INVALID_OPERATION', 'The signed upload receipt does not match the persisted intent.', { errorReason: 'mediaUploadCompletionInvalid' })
    const metadata = await adapter.stat(objectKey)
    if (!metadata || metadata.key !== objectKey || metadata.size !== intent.size || metadata.size > model.upload!.maxSizeBytes) throw new OperationError('INVALID_OPERATION', 'The provider object does not match the authorized upload size.', { errorReason: 'mediaUploadCompletionInvalid' })
    const stored = await adapter.get({ key: objectKey })
    if (!stored) throw new OperationError('INVALID_OPERATION', 'The provider object cannot be verified.', { errorReason: 'mediaUploadCompletionInvalid' })
    const { stream, sample } = await prefix(stored.body, 256 * 1024)
    let actualSize = 0
    const reader = stream.getReader()
    try {
      for (;;) {
        const item = await reader.read()
        if (item.done) break
        actualSize += item.value.byteLength
        if (actualSize > model.upload!.maxSizeBytes) throw new OperationError('INVALID_OPERATION', 'The provider object exceeds the collection upload limit.', { errorReason: 'uploadTooLarge', params: { limit: model.upload!.maxSizeBytes } })
      }
    } catch (error) {
      await reader.cancel(error).catch(() => undefined)
      throw error
    } finally { reader.releaseLock() }
    if (!sample.byteLength || actualSize !== metadata.size) throw new OperationError('INVALID_OPERATION', 'The provider object was truncated or empty.', { errorReason: 'mediaUploadCompletionInvalid' })
    const detected = sniff(sample)
    if (!detected || ['text/html', 'image/svg+xml', 'application/xhtml+xml'].includes(detected.mime) || !isMimeAllowed(model.upload!.mimeTypes, detected.mime) ||
      intent.contentType !== 'application/octet-stream' && intent.contentType !== detected.mime) throw new OperationError('INVALID_OPERATION', 'The provider object does not match an allowed media format.', { errorReason: 'mediaFormatInvalid' })
    const imageDimensions = dimensions(sample, detected.mime)
    if (imageDimensions.width && imageDimensions.height && imageDimensions.width * imageDimensions.height > 200_000_000) throw new OperationError('INVALID_OPERATION', 'Image dimensions exceed the supported preview limits.', { errorReason: 'mediaPreviewDimensionsExceeded' })
    const extraction = await inspectStoredMedia(adapter, metadata, detected.mime)
    const reference = { model: model.id, id: input.id }
    if (!intent.providerObjectKey) await transaction(async (_tx, db) => {
      const journal = dbMedia(db)
      const reserved = await journal.lockObject(reference)
      verifyTicket(input.ticket, reserved?.uploadIntent?.ticketHash)
      if (!reserved?.uploadIntent || reserved.state !== 'staged' || !['claimed', 'finalizing'].includes(reserved.uploadIntent.status)) throw new OperationError('INVALID_OPERATION', 'The upload intent is no longer active.', { errorReason: 'mediaUploadIntentUnavailable' })
      if (reserved.uploadIntent.providerObjectKey && reserved.uploadIntent.providerObjectKey !== objectKey) throw new OperationError('INVALID_OPERATION', 'A different provider object was already verified for this upload intent.', { errorReason: 'mediaUploadCompletionInvalid' })
      await journal.updateUploadIntent({ ...reference, intent: { ...reserved.uploadIntent, providerObjectKey: objectKey, receiptHash } })
    })
    activeUploads.add(input.id)
    try {
      return await transaction(async (tx, db) => {
        const journal = dbMedia(db)
        const reserved = await journal.lockObject(reference)
        if (!reserved?.uploadIntent) throw new OperationError('INVALID_OPERATION', 'The upload intent is unavailable.', { errorReason: 'mediaUploadIntentUnavailable' })
        verifyTicket(input.ticket, reserved.uploadIntent.ticketHash)
        if (reserved.uploadIntent.status === 'completed') {
          const document = await tx.findById(reference)
          const current = await adapter.stat(reserved.objectKey)
          if (document && current) return { document, file: enrich(current) }
          throw new OperationError('UPLOAD_FAILED', 'The completed upload is not available for recovery.', { errorReason: 'mediaUploadOutcomeUnknown' })
        }
        if (reserved.state !== 'staged' || !['claimed', 'finalizing'].includes(reserved.uploadIntent.status) || Date.parse(reserved.uploadIntent.expiresAt) + (multipart ? 0 : 15 * 60_000) <= Date.now()) throw new OperationError('INVALID_OPERATION', 'The upload intent is cancelled or expired.', { errorReason: 'mediaUploadIntentUnavailable' })
        if (reserved.uploadIntent.providerObjectKey !== objectKey) throw new OperationError('INVALID_OPERATION', 'The verified provider object changed during finalization.', { errorReason: 'mediaUploadCompletionInvalid' })
        const currentSource = await adapter.stat(objectKey)
        if (!currentSource) throw new OperationError('UPLOAD_FAILED', 'The verified provider object disappeared during finalization.', { errorReason: 'mediaUploadOutcomeUnknown' })
        const currentExtraction = sameMediaSource(metadata, currentSource) ? extraction : staleMediaInspection(extraction.inspection)
        const actualMetadata: StorageObjectMetadata = { ...currentSource, filename: intent.filename, contentType: detected.mime }
        const storedDetails = withInspection({ ...fileDetails(actualMetadata), ...currentExtraction.details }, currentExtraction.inspection)
        const file = { ...enrich(actualMetadata), ...(publicMediaFile(storedDetails) ?? {}) }
        await journal.putObject({ ...reserved, objectKey, state: 'ready', kind: mimeKind(detected.mime), file: storedDetails,
          uploadIntent: { ...reserved.uploadIntent, status: 'completed', receiptHash } })
        const data: Record<string, import("../../aonida/src/models/types.js").JsonValue> = {}
        const filenameField = model.fields.find(field => field.name === 'name' && field.dataType === 'string') ?? model.fields.find(field => field.dataType === 'string')
        if (filenameField) data[filenameField.name] = intent.filename
        const document = await tx.create({ ...reference, data, context: { source: 'studio', action: 'media.upload' } })
        if (!model.contentPublic && publiclyDelivered(model, input.id)) await enqueuePublicMediaChange(db, model.id, input.id, 'created')
        return { document, file }
      })
    } finally { activeUploads.delete(input.id) }
  }
  // Unversioned custom processors can share results only for this API instance.
  const processorIdentity = serverProcessor?.identity?.trim() || randomUUID()
  async function persistRendition(input: MediaRenditionInput, source?: { key: string; version: string; storage: string; signal?: AbortSignal }): Promise<MediaRendition> {
    checkIdentity(input)
    const { model } = modelFor(input.model)
    requireLifecycleAction(model, 'update')
    const recipe = validateMediaRecipe(input.recipe)
    await api.assertRecordAccess({ operation: 'update', model: model.id, id: input.id, ...(input.context ? { context: input.context } : {}) })
    const originalDocument = await assertDocument(model.id, input.id, input.context)
    if (!originalDocument) throw new OperationError('OPERATION_NOT_FOUND', 'Asset no longer exists.', { errorReason: 'mediaAssetUnavailable' })
    const renditionId = createDocumentId()
    const reservation: import("../../aonida/src/database/types.js").MediaRenditionRecord = {
      model: model.id, id: input.id, renditionId, recipe, kind: recipe.kind,
      storage: '', objectKey: randomUUID(), state: 'staged', createdAt: new Date().toISOString(),
    }
    const object = await queryMedia().findObject({ model: model.id, id: input.id })
    if (!object || object.state !== 'ready' || object.kind !== recipe.kind) {
      throw new OperationError('INVALID_OPERATION', `A ready ${recipe.kind} original is required to create this rendition.`, { errorReason: 'mediaAssetUnavailable' })
    }
    const storage = storageFor(object.storage)
    if (!storage) throw new OperationError('INVALID_OPERATION', 'The original storage provider is unavailable.', { errorReason: 'mediaAssetUnavailable' })
    const staged = { ...reservation, storage: storage.id }
    await transaction(async (_tx, db) => {
      const journal = dbMedia(db)
      const locked = await journal.lockObject({ model: model.id, id: input.id })
      if (!locked || locked.state !== 'ready' || locked.storage !== object.storage || locked.objectKey !== object.objectKey) throw new OperationError('CONCURRENCY_CONFLICT', 'The original asset changed during rendition creation.')
      await journal.putRendition(staged)
    })
    let storedKey: string | undefined
    let cancelled = false
    return transaction(async (_tx, db) => {
      const journal = dbMedia(db)
      const original = await journal.lockObject({ model: model.id, id: input.id })
      const current = await journal.lockRendition({ model: model.id, id: input.id, renditionId })
      if (!original || original.state !== 'ready' || !current || current.state !== 'staged' || original.storage !== staged.storage || original.objectKey !== object.objectKey) {
        throw new OperationError('CONCURRENCY_CONFLICT', 'The asset or rendition reservation changed during processing.')
      }
      if (source) {
        const latest = await storage.stat(original.objectKey)
        if (original.storage !== source.storage || !latest || mediaSourceVersion(latest) !== source.version) {
          throw new OperationError('CONCURRENCY_CONFLICT', 'The original changed during processing.')
        }
        // The asset lock serializes promotion even when different hosts encoded the same recipe.
        const existing = (await journal.listRenditions(input)).find(entry =>
          entry.state === 'ready' && entry.file?.renditionKey === source.key)
        if (existing) {
          await journal.removeRendition({ model: model.id, id: input.id, renditionId })
          return publicRendition(existing)
        }
      }
      const filename = renditionFilename(input.filename ?? String(original.file?.filename ?? 'asset'), recipe)
      const { stream, sample } = await prefix(input.body, 256 * 1024)
      try {
        if (!sample.byteLength) throw new OperationError('INVALID_OPERATION', 'The processed rendition is empty.', { errorReason: 'emptyUpload' })
        const detected = sniff(sample)
        const expected = recipe.output.format
        if (!detected || !matchesRecipeFormat(detected.mime, expected)) {
          throw new OperationError('INVALID_OPERATION', 'The processed rendition does not match the requested output format.', { errorReason: 'mediaFormatInvalid' })
        }
        source?.signal?.throwIfAborted()
        const metadata = await storage.put({ key: staged.objectKey, body: stream, contentType: expected, filename,
          maxBytes: model.upload!.maxSizeBytes })
        storedKey = metadata.key
        source?.signal?.throwIfAborted()
        const extraction = await inspectStoredMedia(storage, metadata, detected.mime)
        if (recipe.kind === 'image' && (!extraction.details.width || !extraction.details.height) ||
          recipe.kind === 'video' && (!extraction.details.videoCodec || !extraction.details.width || !extraction.details.height || !extraction.details.duration) ||
          recipe.kind === 'audio' && (!extraction.details.audioCodec || !extraction.details.duration)) {
          throw new OperationError('INVALID_OPERATION', 'The processed output metadata could not be verified.', { errorReason: 'mediaFormatInvalid' })
        }
        const file = withInspection({ ...fileDetails(metadata), ...extraction.details }, extraction.inspection)
        if (source && recipe.kind !== 'audio') {
          const width = recipe.kind === 'video' ? recipe.output.width ?? recipe.resize?.width : recipe.resize?.width
          const height = recipe.kind === 'video' ? recipe.output.height ?? recipe.resize?.height : recipe.resize?.height
          if (width !== undefined && file.width !== width || height !== undefined && file.height !== height) {
            throw new OperationError('INVALID_OPERATION', 'The processed dimensions do not match the requested output.', { errorReason: 'mediaFormatInvalid' })
          }
        }
        const ready: import("../../aonida/src/database/types.js").MediaRenditionRecord = { ...staged, objectKey: metadata.key, state: 'ready', file: source ? { ...file, renditionKey: source.key } : file }
        if (source) {
          source.signal?.throwIfAborted()
          const latest = await storage.stat(original.objectKey)
          if (!latest || mediaSourceVersion(latest) !== source.version) {
            throw new OperationError('CONCURRENCY_CONFLICT', 'The original changed before rendition promotion.')
          }
        }
        source?.signal?.throwIfAborted()
        await journal.putRendition(ready)
        return publicRendition(ready)
      } catch (error) {
        cancelled = source?.signal?.aborted === true && source.signal.reason === error
        await stream.cancel(error).catch(() => undefined)
        throw error
      }
    }).catch(async error => {
      // Caller-supplied streams retain the existing deferred reconciliation contract.
      if (!source) throw error
      // Re-read after rollback or an ambiguous commit. Never remove a promoted result.
      await transaction(async (_tx, db) => {
        const journal = dbMedia(db)
        const current = await journal.lockRendition({ model: model.id, id: input.id, renditionId })
        if (current?.state !== 'staged' || current.storage !== staged.storage || current.objectKey !== staged.objectKey) return
        const key = storedKey ?? staged.objectKey
        // A provider can return an existing content-addressed key instead of our random key.
        const shared = await journal.sharedKey({ ...current, objectKey: key }, current)
        if (!shared && await storage.stat(key)) await storage.delete(key)
        await journal.removeRendition({ model: model.id, id: input.id, renditionId })
      }).catch(() => undefined) // Keep unresolved reservations for reconciliation.
      if (cancelled) source?.signal?.throwIfAborted()
      throw error
    })
  }

  async function writeUpload(input: MediaUploadInput, replacement?: { id: string; version: string; adapter: StorageAdapter }) {
    const { model, adapter: fallback } = modelFor(input.model)
    const adapter = replacement?.adapter ?? uploadAdapter(model, fallback, input.destination)
    if (!replacement) requireLifecycleAction(model, 'create')
    const filename = sanitizeFilename(input.filename)
    const declared = input.contentType?.split(';', 1)[0]?.trim().toLowerCase()
    if (model.upload!.destinations && declared && declared !== 'application/octet-stream' && !isMimeAllowed(model.upload!.mimeTypes, declared)) {
      throw new OperationError('INVALID_OPERATION', 'The declared file type is not allowed.', { errorReason: 'mediaTypeNotAllowed', params: { mime: declared } })
    }
    const { stream, sample } = await prefix(input.body, 256 * 1024)
    const id = createDocumentId(model.idPrefix)
    activeUploads.add(id)
    try {
      const detected = sniff(sample)
      if (!sample.byteLength) throw new OperationError('INVALID_OPERATION', 'The uploaded file is empty.', { errorReason: 'emptyUpload' })
      if (!detected) throw new OperationError('INVALID_OPERATION', 'The uploaded file format is not supported or its signature is invalid.', { errorReason: 'mediaFormatInvalid' })
      if (['text/html', 'image/svg+xml', 'application/xhtml+xml'].includes(detected.mime)) throw new OperationError('INVALID_OPERATION', 'Active HTML and SVG uploads are not allowed.', { errorReason: 'mediaActiveContentBlocked' })
      const kind = mimeKind(detected.mime)
      if ((input.kind && kind !== input.kind) || (input.kinds && !input.kinds.includes(kind))) {
        throw new OperationError('INVALID_OPERATION', 'This media type is not accepted by the picker.', { errorReason: 'mediaTypeUnsupported' })
      }
      if (!isMimeAllowed(model.upload!.mimeTypes, detected.mime)) throw new OperationError('INVALID_OPERATION', `File type "${detected.mime}" is not allowed for model "${model.id}".`, { errorReason: 'mediaTypeNotAllowed', params: { mime: detected.mime } })
      const data: Record<string, import("../../aonida/src/models/types.js").JsonValue> = { ...input.data }
      const filenameField = model.fields.find(field => field.name === 'name' && field.dataType === 'string') ?? model.fields.find(field => field.dataType === 'string')
      if (filenameField && !Object.hasOwn(data, filenameField.name)) data[filenameField.name] = filename
      const imageDimensions = dimensions(sample, detected.mime)
      if (detected.mime.startsWith('image/') && imageDimensions.width !== undefined && imageDimensions.height !== undefined && (imageDimensions.width < 1 || imageDimensions.height < 1)) throw new OperationError('INVALID_OPERATION', 'Image dimensions are invalid.', { errorReason: 'mediaImageDimensionsInvalid' })
      if (imageDimensions.width && imageDimensions.height && (imageDimensions.width > 100_000 || imageDimensions.height > 100_000 || imageDimensions.width * imageDimensions.height > 200_000_000)) throw new OperationError('INVALID_OPERATION', 'Image dimensions exceed the supported preview limits.', { errorReason: 'mediaPreviewDimensionsExceeded' })
      const reference = { model: model.id, id }
      const reservation: MediaObjectRecord = { ...reference, objectKey: randomUUID(), state: 'staged', storage: adapter.id, createdAt: new Date().toISOString() }
      await transaction(async (_tx, db) => dbMedia(db).putObject(reservation))
      const stage = async (journal: ReturnType<typeof dbMedia>) => {
        const reserved = await journal.lockObject(reference)
        if (reserved?.state !== 'staged') throw new OperationError('UPLOAD_FAILED', 'The upload reservation is unavailable.', { errorReason: 'mediaUploadReservationUnavailable' })
        const metadata = await adapter.put({ key: reservation.objectKey, body: stream, contentType: detected.mime, filename, maxBytes: model.upload!.maxSizeBytes, ...imageDimensions })
        if (replacement && metadata.key !== reservation.objectKey) await journal.bindStagedSource(reservation, metadata.key)
        return metadata
      }
      // Persist provider-assigned keys before validating and switching the active pointer.
      const staged = replacement ? await transaction((_tx, db) => stage(dbMedia(db))) : undefined
      return await transaction(async (tx, db) => {
        const journal = dbMedia(db)
        if (staged) {
          const locked = await journal.lockObject(reference)
          if (locked?.state !== 'staged' || locked.objectKey !== staged.key)
            throw new OperationError('CONCURRENCY_CONFLICT', 'The replacement reservation changed.')
        }
        const metadata = staged ?? await stage(journal)
        const extraction = await inspectStoredMedia(adapter, metadata, detected.mime)
        const currentSource = await adapter.stat(metadata.key)
        const currentExtraction = sameMediaSource(metadata, currentSource) ? extraction : staleMediaInspection(extraction.inspection)
        const storedDetails = withInspection({ ...fileDetails(metadata), ...currentExtraction.details }, currentExtraction.inspection)
        const file = { ...enrich(metadata), ...(publicMediaFile(storedDetails) ?? {}) }
        const sourceVersion = mediaSourceVersion(metadata)
        if (replacement) {
          if (!sameMediaSource(metadata, currentSource) || sourceVersion === replacement.version ||
              extraction.inspection.warnings.some(warning => warning.code === 'source-changed' || warning.code === 'malformed'))
            throw new OperationError('CONCURRENCY_CONFLICT', 'Replacement storage did not provide a distinct stable source.')
          const target = { model: model.id, id: replacement.id }
          const original = await journal.lockObject(target)
          const prior = original && original.storage === adapter.id ? await adapter.stat(original.objectKey) : null
          if (!original || original.state !== 'ready' || original.kind !== kind || !prior ||
              mediaSourceVersion(prior) !== replacement.version || original.objectKey === metadata.key)
            throw new OperationError('CONCURRENCY_CONFLICT', 'The asset changed during replacement.')
          await tx.assertRecordAccess({ ...target, operation: 'update', ...(input.context ? { context: input.context } : {}) })
          const document = await tx.findById({ ...target, ...(input.context ? { context: input.context } : {}) })
          if (!document) throw new OperationError('OPERATION_NOT_FOUND', 'The asset is unavailable.')
          await journal.archiveSource({ ...target, version: replacement.version, storage: original.storage, objectKey: original.objectKey })
          await journal.putObject({ ...reservation, ...target, objectKey: metadata.key, kind, state: 'ready', file: storedDetails, uploadIntent: null })
          await journal.removeObject(reference)
          if (publiclyDelivered(model, target.id)) await enqueuePublicMediaChange(db, model.id, target.id, 'updated')
          return { document, file, sourceVersion }
        }
        await journal.putObject({ ...reservation, objectKey: metadata.key, kind: file.kind, state: 'ready', file: storedDetails })
        const document = await tx.create({ ...reference, data, context: { ...input.context, action: 'media.upload' } })
        if (!model.contentPublic && publiclyDelivered(model, id)) await enqueuePublicMediaChange(db, model.id, id, 'created')
        return { document, file, sourceVersion }
      })
    } finally {
      activeUploads.delete(id)
      await stream.cancel().catch(() => undefined)
    }
  }

  const media: MediaAPI = {
    createUploadTransfer,
    resumeUploadTransfer,
    uploadTransferPart,
    claimUploadTransfer,
    completeUploadTransfer,
    cancelUploadTransfer,
    async list(input = {}) {
      validateTagFilter(input.tags, input.context)
      const selected = searchModels(input, 100)
      if (selected === null) throw new OperationError('INVALID_OPERATION', 'Invalid media collections.', { errorReason: 'mediaCollectionUnavailable' })
      const requestedModels = selected ?? schema.models.filter(model => model.upload).map(model => model.id)
      for (const id of requestedModels) modelFor(id)
      const recordWhereByModel: { model: string; where?: import("../../aonida/src/database/types.js").DatabasePredicate }[] = []
      const modelsToQuery = requestedModels.filter(id => {
        const model = models.get(id)
        if (!model) return false
        const result = readAccess(model, input.context)
        if (result === false) return false
        const where = typeof result === 'boolean' ? undefined : compileWhere(model, result)
        recordWhereByModel.push({ model: id, ...(where ? { where } : {}) })
        return true
      })
      const plan = normalizePagination(input.pagination, contentOptions?.pagination, 100)
      if (input.kinds?.some(kind => !mediaKinds.includes(kind)) ||
        (input.sort !== undefined && !mediaSorts.includes(input.sort)) ||
        (input.search !== undefined && (typeof input.search !== 'string' || input.search.length > 200 || input.search.includes('\0')))) {
        throw new OperationError('INVALID_OPERATION', 'Invalid media search, type or sort.', { errorReason: 'mediaSearchInvalid' })
      }
      const from = mediaDate(input.from)
      const to = mediaDate(input.to)
      const filterExpression = parseMediaFilterExpression(input.filterExpression)
      if (input.filterExpression !== undefined && !filterExpression) {
        throw new OperationError('INVALID_OPERATION', 'Invalid media filter expression.')
      }
      const minBytes = input.minBytes === undefined ? undefined : mediaInteger(input.minBytes, 0, Number.MAX_SAFE_INTEGER)
      const maxBytes = input.maxBytes === undefined ? undefined : mediaInteger(input.maxBytes, 0, Number.MAX_SAFE_INTEGER)
      if (from && to && from >= to) throw new OperationError('INVALID_OPERATION', 'Invalid media date range.', { errorReason: 'mediaDateRangeInvalid' })
      if (minBytes !== undefined && maxBytes !== undefined && minBytes > maxBytes) throw new OperationError('INVALID_OPERATION', 'Invalid media size range.', { errorReason: 'mediaSizeRangeInvalid' })
      if (!modelsToQuery.length) return queryMedia().listCatalog({ ...input, models: [], searchFields: new Map(), plan,
        ...(contentOptions?.cursorSecret ? { cursorSecret: contentOptions.cursorSecret } : {}) })
      return queryMedia().listCatalog({
        ...input, ...(filterExpression?.length ? { filterExpression } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), plan,
        ...(contentOptions?.cursorSecret ? { cursorSecret: contentOptions.cursorSecret } : {}),
        models: modelsToQuery, recordWhereByModel,
        searchFields: new Map(modelsToQuery.map(id => [id, metadataFields(id, input.context)])),
      })
    },
    async usage(input) {
      checkIdentity(input)
      if (!await assertDocument(input.model, input.id, input.context)) throw new OperationError('OPERATION_NOT_FOUND', 'Asset no longer exists.', { errorReason: 'mediaAssetUnavailable' })
      const limit = mediaInteger(input.limit ?? 10, 1, 50)
      const page = mediaInteger(input.page ?? 1, 1, 10000)
      const recordWhereByModel: { model: string; where?: import("../../aonida/src/database/types.js").DatabasePredicate; deny?: boolean }[] = []
      for (const source of schema.models) {
        const access = readAccess(source, input.context)
        if (access === false) recordWhereByModel.push({ model: source.id, deny: true })
        else if (typeof access === 'object') {
          const where = compileWhere(source, access)
          if (where) {
            const localized = (predicate: import("../../aonida/src/database/types.js").DatabasePredicate): boolean => predicate.kind === 'condition' ? predicate.localized : predicate.predicates.some(localized)
            recordWhereByModel.push(localized(where) ? { model: source.id, deny: true } : { model: source.id, where })
          }
        }
      }
      const visibility = schema.models.map(source => ({
        model: source.id,
        paths: hiddenMediaUsagePaths(source.fields).map(path => path.replaceAll('[*]', '')),
      }))
      const grants = input.context?.authorization
      const actor = input.context?.actor
      const result = await queryMedia().listUsage({
        model: input.model, id: input.id, limit, offset: (page - 1) * limit, recordWhereByModel, visibility,
        ...(grants?.locales && grants.locales !== '*' && { locales:grants.locales }),
        ...(grants && !grants.superAdmin && {
          hideHistory:!grants.permissions.includes('revisions:read'),
          hideWorking:actor?.type === 'integration' && !grants.unrestrictedSecretFields && !grants.permissions.includes('content:draft'),
        }),
        ...(actor?.type === 'user' && actor.id && { releaseOwner:actor.id }),
      })
      return result
    },
    previewRetirement: buildRetirementReview,
    async revalidateRetirement(input) {
      if (input.scope !== 'media.permanent-delete' || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1 ||
        !/^[a-f0-9]{64}$/.test(input.impactToken) || input.expectedSourceVersion !== undefined && !/^[a-f0-9]{64}$/.test(input.expectedSourceVersion)) {
        throw new OperationError('INVALID_OPERATION', 'Review the current media retirement impact before revalidation.')
      }
      const current = await buildRetirementReview(input)
      return { unchanged: timingSafeEqual(Buffer.from(current.impactToken, 'hex'), Buffer.from(input.impactToken, 'hex')) &&
        current.expectedVersion === input.expectedVersion &&
        current.expectedSourceVersion === input.expectedSourceVersion, current }
    },
    async confirmRetirement(input) {
      if (input.confirm !== true) throw new OperationError('INVALID_OPERATION', 'Explicit confirmation is required.')
      if (input.context?.actor?.type === 'system') throw new OperationError('RECORD_ACCESS_DENIED', 'An interactive actor is required to confirm permanent deletion.')
      const { confirm: _confirm, ...reviewInput } = input
      const result = await this.revalidateRetirement(reviewInput)
      if (!result.unchanged) return { confirmed: false, current: result.current, reason: 'changed' }
      if (result.current.status === 'blocked') return { confirmed: false, current: result.current, reason: 'blocked' }
      if (result.current.status === 'incomplete') return { confirmed: false, current: result.current, reason: 'incomplete' }
      return { confirmed: true, current: result.current }
    },
    async renditions(input): Promise<readonly MediaRendition[]> {
      checkIdentity(input)
      if (!await assertDocument(input.model, input.id, input.context)) throw new OperationError('OPERATION_NOT_FOUND', 'Asset no longer exists.', { errorReason: 'mediaAssetUnavailable' })
      return (await queryMedia().listRenditions(input)).filter((entry): entry is typeof entry & { file: MediaFileDetails } => entry.state === 'ready' && !!entry.file)
        .map(entry => publicRendition(entry))
    },
    async inspect(input) {
      checkIdentity(input)
      const { model } = modelFor(input.model)
      if (!await assertDocument(model.id, input.id, input.context)) return null
      const stored = await database?.documents.media?.findObject({ model: model.id, id: input.id })
      if (!stored || stored.state !== 'ready') return null
      const inspection = mediaInspection(stored.file)
      if (!inspection) return null
      if (inspection.warnings.some(warning => warning.code === 'source-changed')) return inspection
      const adapter = storageFor(stored.storage)
      const current = await adapter?.stat(stored.objectKey)
      return current && mediaSourceVersion(current) === inspection.sourceVersion ? inspection : null
    },
    createRendition: input => persistRendition(input),
    async createServerRendition(input) {
      if (!serverProcessor) throw new OperationError('INVALID_OPERATION', 'Server media processing is not configured for this application.', { errorReason: 'mediaServerProcessingUnavailable' })
      checkIdentity(input)
      const { model } = modelFor(input.model)
      requireLifecycleAction(model, 'update')
      if (!await assertDocument(model.id, input.id)) throw new OperationError('OPERATION_NOT_FOUND', 'Asset no longer exists.', { errorReason: 'mediaAssetUnavailable' })
      const original = await queryMedia().findObject({ model: model.id, id: input.id })
      if (!original || original.state !== 'ready') throw new OperationError('INVALID_OPERATION', 'A ready original asset is required for server processing.', { errorReason: 'mediaAssetUnavailable' })
      const recipe = validateMediaRecipe(input.recipe)
      if (original.kind !== recipe.kind) throw new OperationError('INVALID_OPERATION', 'The recipe kind does not match the stored asset.', { errorReason: 'mediaAssetUnavailable' })
      const maxSourceBytes = Math.min(model.upload!.maxSizeBytes, recipe.kind === 'image' ? 25 * 1024 * 1024 : 100 * 1024 * 1024)
      if (!original.file?.size || original.file.size > maxSourceBytes) throw new OperationError('INVALID_OPERATION', 'The original exceeds this processor’s bounded input size.', { errorReason: 'uploadTooLarge', params: { limit: maxSourceBytes } })
      const storage = storageFor(original.storage)
      await api.assertRecordAccess({ operation: 'update', model: model.id, id: input.id })
      input.signal?.throwIfAborted()
      const current = await storage?.stat(original.objectKey)
      if (!current) throw new OperationError('OPERATION_NOT_FOUND', 'The source is unavailable.', { errorReason: 'mediaAssetUnavailable' })
      const version = mediaSourceVersion(current)
      const key = createHash('sha256').update(JSON.stringify([original.storage, version, processorIdentity, recipe])).digest('hex')
      const existing = (await queryMedia().listRenditions(input)).find(entry =>
        entry.state === 'ready' && entry.file?.renditionKey === key)
      if (existing) return publicRendition(existing)
      const object = await storage?.get({ key: original.objectKey })
      if (!object) throw new OperationError('OPERATION_NOT_FOUND', 'The original asset could not be read from its storage provider.', { errorReason: 'mediaAssetUnavailable' })
      const source = await readBoundedSource(object.body, maxSourceBytes, input.signal)
      if (mediaSourceVersion(object) !== version || source.size !== original.file.size) throw new OperationError('INVALID_OPERATION', 'The original asset size changed during processing.', { errorReason: 'mediaAssetUnavailable' })
      const output = await serverProcessor.process(source, recipe, { ...(input.signal ? { signal: input.signal } : {}) })
      // A processor can finish after cancellation. Do not start a rendition write in that case.
      input.signal?.throwIfAborted()
      return persistRendition({ model: model.id, id: input.id, recipe, ...(input.filename ? { filename: input.filename } : {}), body: output.stream() },
        { key, version, storage: original.storage, ...(input.signal ? { signal: input.signal } : {}) })
    },
    async deleteMany(input, context) {
      if (!input.length || input.length > 100) throw new OperationError('INVALID_OPERATION', 'Select between 1 and 100 assets.', { errorReason: 'mediaSelectionCountInvalid', params: { count: input.length, limit: 100 } })
      for (const identity of input) checkIdentity(identity)
      if (new Set(input.map(item => `${item.model}/${item.id}`)).size !== input.length) {
        throw new OperationError('INVALID_OPERATION', 'Duplicate asset identities.', { errorReason: 'mediaDuplicateSelection' })
      }
      const results: MediaDeleteResult[] = []
      for (const identity of input) {
        try {
          const deleted = await media.delete({ ...identity, ...(context ? { context } : {}) })
          const object = await queryMedia().findObject(identity).catch(() => undefined)
          if (object === undefined || object?.state === 'pending') results.push({ ...identity, status: 'pending' })
          else if (deleted || object === null) results.push({ ...identity, status: 'deleted' })
          else results.push({ ...identity, status: 'failed', reason: 'outcomeUnknown', errorReason: 'mediaDeleteOutcomeUnknown' })
        } catch (error) {
          const knownFailure = error instanceof OperationError
          const blocked = knownFailure && error.code === 'RELATIONSHIP_CONFLICT'
          results.push({ ...identity, status: blocked ? 'blocked' : 'failed',
            reason: blocked ? 'assetReferenced' : knownFailure ? 'operationFailed' : 'outcomeUnknown',
            ...(error instanceof OperationError ? { errorCode: error.code } : {}),
            errorReason: error instanceof OperationError ? error.errorReason ?? (blocked ? 'mediaDeleteReferences' : 'mediaDeleteFailed') : 'mediaDeleteOutcomeUnknown',
            ...(error instanceof OperationError && error.params ? { params: error.params } : {}),
            ...(error instanceof OperationError && error.presentation ? { presentation: error.presentation } : {}) })
        }
      }
      return results
    },
    async listVisual(input) {
      const { model } = modelFor(input.model)
      const plan = normalizePagination(input.pagination, contentOptions?.pagination, 12)
      if (plan.page > 10000 || (input.search?.length ?? 0) > 200) {
        throw new OperationError('INVALID_OPERATION', 'Invalid asset search.', { errorReason: 'mediaSearchInvalid' })
      }
      const access = readAccess(model, input.context)
      if (access === false) return { results: [], pagination: pageMetadata(plan, 0, { total: 0, prev: false, next: false }) }
      const where = typeof access === 'boolean' ? undefined : compileWhere(model, access)
      const searchFields = metadataFields(model.id, input.context)
      const { results: ids, pagination } = await queryMedia().findVisualAssetIds({
        model: model.id, window: { plan, secret: contentOptions?.cursorSecret,
          binding: ['visual-assets', model.id, input.kind, input.search, searchFields, where, input.context?.actor, input.context?.authorization] },
        ...(where ? { where } : {}),
        searchFields,
        ...(input.search ? { search: input.search } : {}),
        ...(input.kind ? { kind: input.kind } : {}),
      })
      const docs = await Promise.all(ids.map(async id => {
        const [document, metadata] = await Promise.all([assertDocument(model.id, id, input.context), stat(model.id, id, undefined, input.context)])
        return document && metadata ? { document, metadata } : null
      }))
      return { results: docs.filter(entry => entry !== null), pagination }
    },
    async delete(input) {
      const { model } = modelFor(input.model)
      requireLifecycleAction(model, 'delete')
      if (model.contentPublic || !publiclyDelivered(model, input.id)) return api.delete({ ...input, atomic: true })
      return transaction(async (tx, db) => {
        const deleted = await tx.delete({ ...input, atomic: true })
        if (deleted) await enqueuePublicMediaChange(db, model.id, input.id, 'removed')
        return deleted
      })
    },
    planStorageMigration,
    migrateStorage,
    async reconcile(input) {
      const grace = input?.stagedGraceMs ?? 60 * 60 * 1000
      if (!Number.isSafeInteger(grace) || grace < 1000) throw new TypeError('stagedGraceMs must be at least 1000.')
      const cutoff = Date.now() - grace
      if (input?.dryRun !== undefined && typeof input.dryRun !== 'boolean') throw new TypeError('Expected boolean dryRun.')
      if (input?.compareBytes !== undefined && (input.dryRun !== true || typeof input.compareBytes !== 'boolean'))
        throw new TypeError('Byte comparison requires a dry run.')
      if (input?.dryRun) return inspectMediaInventory(queryMedia(), storageAdapters,
        model => models.get(model)!.upload!.storage, activeUploads, cutoff, input.compareBytes === true)
      const issues: MediaReconcileReport['issues'][number][] = []
      const cleaned: { model: string; id: string }[] = []
      await transaction(async (_tx, db) => dbMedia(db).invalidateIndex())
      const inventory = await transaction(async (_tx, db) => {
        const media = dbMedia(db)
        await media.lockIndex()
        const objects = new Map((await media.listObjects()).map(object => [`${object.model}/${object.id}`, object]))
        return { objects, assets: await media.listAssets() }
      })
      let known = inventory.objects
      for (const asset of inventory.assets) {
        const key = `${asset.model}/${asset.id}`
        const existing = known.get(key)
        const model = models.get(asset.model)!
        const storage = existing?.storage ?? model.upload!.storage
        const adapter = storageFor(storage)
        if (!adapter) { issues.push({ ...asset, storage, status: 'storage-unavailable' }); continue }

        let metadata: StorageObjectMetadata | null
        try { metadata = await adapter.stat(existing?.objectKey ?? asset.id) }
        catch { issues.push({ ...asset, storage, status: 'storage-unavailable' }); continue }

        if (!metadata) {
          issues.push({ ...asset, storage, status: 'missing' })
          if (existing?.state === 'ready' && existing.file) {
            const cleared = await transaction(async (tx, db) => {
              const media = dbMedia(db)
              await media.lockIndex()
              const current = await media.lockObject(asset)
              if (!current || current.state !== 'ready' || !current.file || !await tx.findById({ model: asset.model, id: asset.id })) return undefined
              await media.putObject({ ...current, file: null })
              if (publiclyDelivered(model, asset.id)) await enqueuePublicMediaChange(db, asset.model, asset.id, 'updated')
              return { ...current, file: null }
            })
            if (cleared) known.set(key, cleared)
          }
          continue
        }

        if (existing?.state === 'staged' || existing?.state === 'pending') continue
        const reconciled = await transaction(async (tx, db) => {
          const media = dbMedia(db)
          await media.lockIndex()
          if (!await tx.findById({ model: asset.model, id: asset.id })) return undefined
          const current = await media.lockObject(asset)
          if (current && current.state !== 'ready') return current
          const file = { ...(current?.file ?? existing?.file ?? {}), ...fileDetails(metadata) }
          const next = { ...asset, objectKey: current?.objectKey ?? existing?.objectKey ?? asset.id, storage: current?.storage ?? storage, state: 'ready' as const,
            kind: enrich(metadata).kind, createdAt: current?.createdAt ?? metadata.createdAt, file }
          if (current?.state === 'ready' && current.kind === next.kind && current.createdAt === next.createdAt && sameFileDetails(current.file, file)) {
            return current
          }
          await media.putObject(next)
          if (publiclyDelivered(model, asset.id)) {
            await enqueuePublicMediaChange(db, asset.model, asset.id, current?.file ? 'updated' : 'created')
          }
          return next
        })
        if (reconciled) known.set(key, reconciled)
      }
      known = new Map((await transaction(async (_tx, db) => dbMedia(db).listObjects())).map(object => [`${object.model}/${object.id}`, object]))
      let indexed = 0
      try { indexed = await transaction(async (_tx, db) => dbMedia(db).rebuildIndex()) }
      catch { issues.push({ id: 'media_references', status: 'index-failed' }) }
      for (const object of known.values()) {
        if (object.state === 'ready') continue
        try {
          const status = await cleanup(object.model, object.id, cutoff)
          if (status === 'cleaned') cleaned.push({ model: object.model, id: object.id })
          else if (status !== 'ready' && status !== 'absent') issues.push({ model: object.model, id: object.id, storage: object.storage, status })
        } catch { issues.push({ model: object.model, id: object.id, storage: object.storage, status: 'cleanup-failed' }) }
      }
      for (const entry of await queryMedia().listAllRenditions()) {
        try {
          const status = await transaction(async (tx, db) => {
            const media = dbMedia(db)
            if (activeUploads.has(entry.id)) return 'active' as const
            const current = await media.lockRendition({ model: entry.model, id: entry.id, renditionId: entry.renditionId }, true)
            if (!current) return 'absent' as const
            if (current.state === 'staged' && Date.parse(current.createdAt) > cutoff) return 'staged' as const
            const document = await tx.findById({ model: entry.model, id: entry.id })
            const adapter = storageFor(current.storage)
            if (!adapter) return 'storage-unavailable' as const
            if (current.state === 'ready' && document) {
              try { return await adapter.stat(current.objectKey) ? 'ready' as const : 'missing' as const }
              catch { return 'storage-unavailable' as const }
            }
            if (!await media.sharedKey(current, current) && await adapter.stat(current.objectKey)) await adapter.delete(current.objectKey)
            await media.removeRendition({ model: entry.model, id: entry.id, renditionId: entry.renditionId })
            return 'cleaned' as const
          })
          if (status !== 'ready' && status !== 'cleaned' && status !== 'absent') {
            issues.push({ model: entry.model, id: entry.renditionId, storage: entry.storage, status })
          }
        } catch { issues.push({ model: entry.model, id: entry.renditionId, storage: entry.storage, status: 'cleanup-failed' }) }
      }
      // A new reservation may have committed while reconciliation was checking older objects.
      const current = await database?.documents.media?.listObjects() ?? []
      const renditionObjects = await database?.documents.media?.listAllRenditions() ?? []
      const reported = new Set([
        ...[...known.values(), ...current].map(object => `${object.storage}/${object.objectKey}`),
        ...(await queryMedia().retainedSources()).map(object => `${object.storage}/${object.objectKey}`),
        ...renditionObjects.map(object => `${object.storage}/${object.objectKey}`),
      ])
      for (const adapter of storageAdapters) {
        try {
          for await (const id of adapter.listKeys?.() ?? []) {
            const key = `${adapter.id}/${id}`
            if (reported.has(key)) continue
            reported.add(key)
            issues.push({ storage: adapter.id, id, status: 'orphan' })
          }
        } catch { issues.push({ storage: adapter.id, id: adapter.id, status: 'storage-unavailable' }) }
      }
      return { indexed, cleaned, issues }
    },
    async upload(input) {
      const { document, file } = await writeUpload(input)
      return { document, file }
    },
    async setArchived(input) {
      checkIdentity(input)
      if (typeof input.archived !== 'boolean') throw new OperationError('INVALID_OPERATION', 'Expected a boolean archive state.')
      const { model } = modelFor(input.model)
      requireLifecycleAction(model, 'update')
      const target = { model: model.id, id: input.id }
      await transaction(async (tx, db) => {
        if (!db.integrity) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Media archive requires reference locks.')
        await db.integrity.lock(target, true)
        const context = input.context ? { context:input.context } : {}
        await tx.assertRecordAccess({ ...target, ...context, operation:'read' })
        await tx.assertRecordAccess({ ...target, ...context, operation:'update' })
        await dbMedia(db).setArchived(target, input.archived)
      })
    },
    async replace(input) {
      checkIdentity(input)
      const { model } = modelFor(input.model)
      requireLifecycleAction(model, 'update')
      const target = { model: model.id, id: input.id, ...(input.context ? { context: input.context } : {}) }
      await api.assertRecordAccess({ ...target, operation: 'update' })
      const current = await queryMedia().findObject(target)
      if (!current || current.state !== 'ready' || !current.kind || !await assertDocument(model.id, input.id, input.context))
        throw new OperationError('OPERATION_NOT_FOUND', 'A ready asset is required for replacement.')
      const adapter = storageFor(current.storage)
      if (!adapter || !/^[a-f0-9]{64}$/.test(input.expectedSourceVersion))
        throw new OperationError('INVALID_OPERATION', 'A known storage provider and source version are required.')
      const prior = await adapter.stat(current.objectKey)
      if (!prior || mediaSourceVersion(prior) !== input.expectedSourceVersion)
        throw new OperationError('CONCURRENCY_CONFLICT', 'The asset changed before replacement.')
      const { file, sourceVersion } = await writeUpload({
        model: model.id, ...(input.context ? { context: input.context } : {}), filename: input.file.name, contentType: input.file.type,
        body: input.file.stream(), kind: current.kind, data: {},
      }, { id: input.id, version: input.expectedSourceVersion, adapter })
      return { file, sourceVersion }
    },
    async signRead(input) {
      const { model } = modelFor(input.model)
      if (!Number.isSafeInteger(input.ttlSeconds) || input.ttlSeconds < 1 || input.ttlSeconds > 300)
        throw new OperationError('INVALID_OPERATION', 'Signed read lifetime must be between 1 and 300 seconds.')
      if (!await assertDocument(model.id, input.id, input.context)) return null
      const identity = { model: model.id, id: input.id }
      const record = input.renditionId === undefined
        ? await queryMedia().findObject(identity)
        : await queryMedia().findRendition({ ...identity, renditionId: input.renditionId })
      if (!record || record.state !== 'ready') return null
      const adapter = storageFor(record.storage)
      if (!adapter?.capabilities.signedDelivery || !adapter.signRead || adapter.capabilities.publiclyReadable !== false) return null
      const expiresAt = Date.now() + input.ttlSeconds * 1000
      try {
        const grant = await adapter.signRead({ key: record.objectKey, expiresAt })
        const url = new URL(grant.url)
        if (grant.key === record.objectKey && url.protocol === 'https:' && !url.username && !url.password &&
            Number.isSafeInteger(grant.expiresAt) && grant.expiresAt <= expiresAt && grant.expiresAt > Date.now())
          return { url: url.href, expiresAt: grant.expiresAt }
      } catch {
        // Provider errors can contain credentials or a signed URL.
      }
      throw new OperationError('INVALID_OPERATION', 'Storage could not issue a bounded read grant.')
    },
    async get(input) {
      const { model, adapter: fallback } = modelFor(input.model)
      if (!await assertDocument(model.id, input.id, input.context)) return null
      if (input.sourceVersion !== undefined) {
        if (input.renditionId !== undefined || !/^[a-f0-9]{64}$/.test(input.sourceVersion)) return null
        await api.assertRecordAccess({ model: model.id, id: input.id, operation: 'update', ...(input.context ? { context: input.context } : {}) })
        const journal = queryMedia()
        const current = await journal.findObject(input)
        if (current?.state !== 'ready') return null
        const retained = (await journal.retainedSources(input)).find(source => source.version === input.sourceVersion)
        const source = retained ?? current
        const adapter = storageFor(source.storage)
        if (!adapter) return null
        if ((input.start !== undefined || input.end !== undefined) && !adapter.capabilities.rangeReads)
          throw new OperationError('INVALID_OPERATION', 'Storage does not support byte-range reads.')
        const result = await adapter.get({ key: source.objectKey, ...(input.start !== undefined && { start: input.start }), ...(input.end !== undefined && { end: input.end }) })
        if (!result) return null
        if (mediaSourceVersion(result) !== input.sourceVersion) {
          await result.body.cancel()
          return null
        }
        const { key: _key, ...safe } = result
        return safe
      }
      if (input.renditionId !== undefined) {
        const rendition = await queryMedia().findRendition({ model: model.id, id: input.id, renditionId: input.renditionId })
        if (!rendition || rendition.state !== 'ready') return null
        const adapter = storageFor(rendition.storage)
        if (!adapter) return null
        if ((input.start !== undefined || input.end !== undefined) && !adapter.capabilities.rangeReads) throw new OperationError('INVALID_OPERATION', `Storage provider "${adapter.id}" does not support byte-range reads.`, { errorReason: 'mediaRangeReadUnavailable' })
        const result = await adapter.get({ key: rendition.objectKey, ...(input.start !== undefined ? { start: input.start } : {}), ...(input.end !== undefined ? { end: input.end } : {}) })
        if (!result) return null
        const { key: _key, ...safeResult } = result
        return safeResult
      }
      const object = await database?.documents.media?.findObject({ model: model.id, id: input.id })
      if (object && object.state !== 'ready') return null
      const adapter = object ? storageFor(object.storage) : fallback
      if (!adapter) return null
      if ((input.start !== undefined || input.end !== undefined) && !adapter.capabilities.rangeReads) throw new OperationError('INVALID_OPERATION', `Storage adapter "${adapter.id}" does not support byte-range reads.`, { errorReason: 'mediaRangeReadUnavailable' })
      const stored = await adapter.get({ key: object?.objectKey ?? input.id, ...(input.start !== undefined ? { start: input.start } : {}), ...(input.end !== undefined ? { end: input.end } : {}) })
      if (!stored) return null
      const { key: _key, ...safeObject } = stored
      return safeObject
    },
    stat: ({ model, id, renditionId, context }) => stat(model, id, renditionId, context),
  }
  return { media, cleanup: async (model: string, id: string) => { await cleanup(model, id).catch(() => undefined) } }
}

function enrich(value: StorageObjectMetadata & { width?: number; height?: number }): MediaMetadata {
  const kind = mimeKind(value.contentType)
  const { key: _key, ...safeValue } = value
  return { ...safeValue, kind, ...(value.width ? { width: value.width } : {}), ...(value.height ? { height: value.height } : {}) }
}
function publicRendition(record: import("../../aonida/src/database/types.js").MediaRenditionRecord): MediaRendition {
  if (!record.file) throw new OperationError('INVALID_OPERATION', 'Rendition metadata is unavailable.', { errorReason: 'mediaAssetUnavailable' })
  return { model: record.model, id: record.id, renditionId: record.renditionId, kind: record.kind,
    recipe: record.recipe, file: publicMediaFile(record.file)!, createdAt: record.createdAt }
}
function matchesRecipeFormat(detected: string, requested: MediaRecipe['output']['format']): boolean {
  // ISO BMFF files use the same `ftyp` signature for audio-only and video containers;
  // the retained track metadata below verifies which media type the file actually contains.
  return detected === requested || requested === 'audio/mp4' && detected === 'video/mp4'
}
function renditionFilename(value: string, recipe: MediaRecipe): string {
  const clean = sanitizeFilename(value)
  const stem = clean.replace(/\.[^.]*$/, '') || 'asset'
  const extension: Record<MediaRecipe['output']['format'], string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
    'video/mp4': 'mp4', 'video/webm': 'webm',
    'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/wav': 'wav',
  }
  return sanitizeFilename(`${stem}.${extension[recipe.output.format]}`)
}
function mimeKind(contentType: string) {
  if (contentType.startsWith('image/')) return 'image'
  if (contentType.startsWith('video/')) return 'video'
  if (contentType.startsWith('audio/')) return 'audio'
  return 'file'
}
function fileDetails({ filename, contentType, size, width, height }: StorageObjectMetadata): MediaFileDetails {
  return { filename, contentType, size, ...(width ? { width } : {}), ...(height ? { height } : {}) }
}
function ticketHash(ticket: string): string {
  if (typeof ticket !== 'string' || ticket.length < 1 || ticket.length > 8192) throw new OperationError('INVALID_OPERATION', 'The upload ticket is invalid.', { errorReason: 'mediaUploadIntentUnavailable' })
  return createHash('sha256').update(ticket).digest('hex')
}
function verifyTicket(ticket: string, expected?: string): void {
  const actual = typeof ticket === 'string' && ticket.length <= 8192 ? createHash('sha256').update(ticket).digest() : Buffer.alloc(32)
  const stored = expected && /^[0-9a-f]{64}$/.test(expected) ? Buffer.from(expected, 'hex') : Buffer.alloc(32)
  if (!expected || !timingSafeEqual(actual, stored)) throw new OperationError('INVALID_OPERATION', 'The upload ticket is invalid.', { errorReason: 'mediaUploadIntentUnavailable' })
}
function sameFileDetails(left: MediaFileDetails | null | undefined, right: MediaFileDetails | null | undefined): boolean {
  const entries = (value: MediaFileDetails | null | undefined) => Object.entries(value ?? {}).sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify(entries(left)) === JSON.stringify(entries(right))
}
function mediaInteger(value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new OperationError('INVALID_OPERATION', 'Invalid media pagination or size.', { errorReason: 'mediaSearchInvalid' })
  return value
}
function mediaDate(value?: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new OperationError('INVALID_OPERATION', 'Invalid media date.', { errorReason: 'mediaDateRangeInvalid' })
  }
  return value
}
function sanitizeFilename(value: string): string {
  if (typeof value !== 'string' || value.length > 255 || /[\u0000-\u001f\u007f]/.test(value)) throw new OperationError('INVALID_OPERATION', 'The original filename is invalid.', { errorReason: 'mediaFileNameInvalid' })
  const name = value.replaceAll('\\', '/').split('/').pop()?.trim()
  if (!name || name === '.' || name === '..') throw new OperationError('INVALID_OPERATION', 'The original filename is invalid.', { errorReason: 'mediaFileNameInvalid' })
  return name.slice(0, 180)
}
function isMimeAllowed(allowed: readonly string[], actual: string): boolean { return allowed.some(pattern => pattern === '*/*' || pattern === actual || (pattern.endsWith('/*') && actual.startsWith(pattern.slice(0, -1)))) }
async function readBoundedSource(stream: ReadableStream<Uint8Array>, maxBytes: number, signal?: AbortSignal): Promise<Blob> {
  const reader = stream.getReader(), chunks: Uint8Array[] = []
  let total = 0
  const abort = () => { void reader.cancel(signal?.reason).catch(() => undefined) }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Processing cancelled.', 'AbortError')
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new OperationError('UPLOAD_TOO_LARGE', 'The original exceeds this processor’s bounded input size.', { errorReason: 'uploadTooLarge', params: { limit: maxBytes } })
      chunks.push(value)
    }
    if (signal?.aborted) throw signal.reason ?? new DOMException('Processing cancelled.', 'AbortError')
    if (!total) throw new OperationError('INVALID_OPERATION', 'The original asset is empty.', { errorReason: 'emptyUpload' })
    return new Blob(chunks.map(chunk => new Uint8Array(chunk)))
  } catch (error) {
    await reader.cancel(error).catch(() => undefined)
    throw error
  } finally {
    signal?.removeEventListener('abort', abort)
    reader.releaseLock()
  }
}
async function prefix(source: ReadableStream<Uint8Array>, count: number): Promise<{ stream: ReadableStream<Uint8Array>; sample: Uint8Array }> {
  const reader = source.getReader(); const chunks: Uint8Array[] = []; let size = 0
  try {
    while (size < count) { const result = await reader.read(); if (result.done) break; chunks.push(result.value); size += result.value.byteLength }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined)
    reader.releaseLock()
    throw error
  }
  const sample = new Uint8Array(Math.min(size, count)); let offset = 0
  for (const chunk of chunks) { const n = Math.min(chunk.byteLength, sample.byteLength - offset); if (n > 0) sample.set(chunk.subarray(0, n), offset); offset += n }
  let index = 0
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (index < chunks.length) { controller.enqueue(chunks[index++]!); return }
      try {
        const next = await reader.read()
        if (next.done) { reader.releaseLock(); controller.close() }
        else controller.enqueue(next.value)
      } catch (error) {
        reader.releaseLock()
        throw error
      }
    },
    async cancel(reason) {
      try { await reader.cancel(reason) } finally { reader.releaseLock() }
    },
  })
  return { stream, sample }
}
function sniff(bytes: Uint8Array): { mime: string } | null {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value)
  if (starts(0xff, 0xd8, 0xff)) return { mime: 'image/jpeg' }
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { mime: 'image/png' }
  if (ascii(bytes, 0, 3) === 'GIF') return { mime: 'image/gif' }
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return { mime: 'image/webp' }
  if (ascii(bytes, 4, 4) === 'ftyp') return { mime: 'video/mp4' }
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return { mime: 'video/webm' }
  if (ascii(bytes, 0, 4) === '%PDF') return { mime: 'application/pdf' }
  if (ascii(bytes, 0, 4) === 'OggS') return { mime: 'audio/ogg' }
  if (ascii(bytes, 0, 4) === 'fLaC') return { mime: 'audio/flac' }
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return { mime: 'audio/wav' }
  if (starts(0x49, 0x44, 0x33) || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)) return { mime: 'audio/mpeg' }
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '').trimStart().slice(0, 32).toLowerCase()
  if (text.startsWith('<svg') || text.startsWith('<?xml') || text.startsWith('<!doctype html') || text.startsWith('<html') || text.startsWith('<script')) return { mime: 'text/html' }
  return { mime: 'application/octet-stream' }
}
function dimensions(bytes: Uint8Array, mime: string): Pick<MediaFileDetails, 'width' | 'height' | 'orientation'> {
  if (!mime.startsWith('image/')) return {}
  try {
    const metadata = imageMeta(bytes)
    const expectedFormat = mime === 'image/jpeg' ? ['jpeg', 'jpg'] : [mime.slice('image/'.length)]
    if (metadata.type && !expectedFormat.includes(metadata.type)) return {}
    const orientation = metadata.orientation
    const swapsAxes = orientation !== undefined && orientation >= 5 && orientation <= 8
    const width = swapsAxes ? metadata.height : metadata.width
    const height = swapsAxes ? metadata.width : metadata.height
    return {
      ...(Number.isSafeInteger(width) && width !== undefined && width > 0 ? { width } : {}),
      ...(Number.isSafeInteger(height) && height !== undefined && height > 0 ? { height } : {}),
      ...(orientation !== undefined && orientation >= 1 && orientation <= 8 ? { orientation } : {}),
      ...(typeof metadata.type === 'string' ? { format: metadata.type.slice(0, 40) } : {}),
    }
  } catch {
    // Image metadata is advisory; the upload's signature and model limits remain authoritative.
    return {}
  }
}
function ascii(bytes: Uint8Array, offset: number, length: number): string { return String.fromCharCode(...bytes.subarray(offset, offset + length)) }

// Providers may return additional private metadata or the part body. Persist only completion evidence.
function partEvidence({ partNumber, size, etag }: import('aonida/storage').StorageMultipartPart) {
  if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > 10_000 ||
    !Number.isSafeInteger(size) || size < 1 || typeof etag !== 'string' || !etag || etag.length > 1024)
    throw new OperationError('UPLOAD_FAILED', 'The storage provider returned invalid part evidence.')
  return { partNumber, size, etag }
}

function expectedMultipartPartSize(intent: NonNullable<MediaObjectRecord['uploadIntent']>, partNumber: number): number {
  const multipart = intent.multipart
  if (!multipart || !Number.isSafeInteger(partNumber) || partNumber < 1) return -1
  const count = Math.ceil(intent.size / multipart.partSize)
  if (partNumber > count) return -1
  return partNumber === count ? intent.size - multipart.partSize * (count - 1) : multipart.partSize
}

function matchesUploadOrigin(intent: NonNullable<MediaObjectRecord['uploadIntent']>, origin: string): boolean {
  try { return Boolean(intent.origin) && new URL(origin).origin === intent.origin }
  catch { return false }
}
