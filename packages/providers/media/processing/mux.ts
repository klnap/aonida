import { createHash } from 'node:crypto'

/** Server-owned identifiers. Never derive the expected operation from a webhook. */
export interface MuxVideoOperation {
  readonly operationId: string
  readonly sourceVersion: string
}

export interface MuxVideoUpload extends MuxVideoOperation {
  readonly uploadId: string
  readonly assetId?: string
  /** Pin an already accepted playback identity to the corresponding asset. */
  readonly playbackId?: string
}

export type MuxVideoResult =
  | { readonly state: 'processing'; readonly assetId?: string }
  | { readonly state: 'failed'; readonly reason: 'cancelled' | 'timed_out' | 'errored' }
  | { readonly state: 'unavailable'; readonly reason: 'verification' | 'ownership' | 'provider' | 'playback' }
  | { readonly state: 'ready'; readonly assetId: string; readonly playbackId: string; readonly duration: number }

/** Structural subset of the official Mux client. The SDK owns signature and freshness checks. */
export interface MuxVideoClient {
  readonly webhooks: { unwrap(body: string, headers: Headers): Promise<unknown> }
  readonly video: {
    readonly uploads: {
      retrieve(id: string): Promise<unknown>
      list(query: { limit: number }): AsyncIterable<unknown>
    }
    readonly assets: { retrieve(id: string): Promise<unknown> }
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
const denied = { state: 'unavailable', reason: 'ownership' } as const
const invalid = { state: 'unavailable', reason: 'verification' } as const
const unavailable = { state: 'unavailable', reason: 'provider' } as const
const uploadEvents = new Set(['video.upload.asset_created', 'video.upload.cancelled', 'video.upload.errored'])
const assetEvents = new Set(['video.asset.created', 'video.asset.ready', 'video.asset.errored'])

export function createMuxVideoProvider(options: {
  readonly client: MuxVideoClient
  readonly applicationId: string
  readonly environmentId: string
}) {
  const { client, applicationId, environmentId } = options
  if (!identifier(applicationId) || !identifier(environmentId)) throw new TypeError('Expected Mux application and environment identifiers.')
  function settings(operation: MuxVideoOperation) {
    if (!identifier(operation.operationId) || !/^[a-f0-9]{64}$/.test(operation.sourceVersion))
      throw new TypeError('Expected a video operation and source version.')
    const binding = JSON.stringify(['aonida-mux-v1', applicationId, environmentId, operation.operationId, operation.sourceVersion])
    return { passthrough: createHash('sha256').update(binding).digest('hex'), playback_policies: ['signed'] as 'signed'[] }
  }

  // Notifications only trigger a read. Never promote event payloads or resubmit an upload.
  async function reconcile(expected: MuxVideoUpload, eventAssetId?: string): Promise<MuxVideoResult> {
    const { uploadId, assetId, playbackId } = expected
    if (!identifier(uploadId) || assetId !== undefined && !identifier(assetId)) return denied
    if (playbackId !== undefined && (!assetId || !identifier(playbackId))) return denied
    if (eventAssetId && assetId && eventAssetId !== assetId) return denied
    const { passthrough } = settings(expected)
    try {
      const upload = await client.video.uploads.retrieve(uploadId)
      if (!object(upload) || upload.id !== uploadId || !object(upload.new_asset_settings) ||
          upload.new_asset_settings.passthrough !== passthrough) return denied
      if (assetId && upload.status !== 'asset_created') return unavailable
      if (upload.status === 'waiting') return { state: 'processing' }
      if (upload.status === 'cancelled' || upload.status === 'timed_out' || upload.status === 'errored')
        return { state: 'failed', reason: upload.status }
      if (upload.status !== 'asset_created' || !identifier(upload.asset_id)) return unavailable
      const id = upload.asset_id
      if (assetId && assetId !== id || eventAssetId && eventAssetId !== id) return denied
      const asset = await client.video.assets.retrieve(id)
      if (!object(asset) || asset.id !== id || asset.upload_id !== uploadId || asset.passthrough !== passthrough) return denied
      if (playbackId && asset.status !== 'ready') return unavailable
      if (asset.status === 'errored') return { state: 'failed', reason: 'errored' }
      if (asset.status === 'preparing') return { state: 'processing', assetId: id }
      if (asset.status !== 'ready' || typeof asset.duration !== 'number' || !Number.isFinite(asset.duration) || asset.duration <= 0)
        return unavailable
      const ids = asset.playback_ids
      if (!Array.isArray(ids) || ids.length !== 1 || !object(ids[0]) || ids[0].policy !== 'signed' || !identifier(ids[0].id))
        return { state: 'unavailable', reason: 'playback' }
      if (playbackId && ids[0].id !== playbackId) return denied
      return { state: 'ready', assetId: id, playbackId: ids[0].id, duration: asset.duration }
    } catch { return unavailable }
  }

  return {
    settings,
    /** An absent or ambiguous response is never permission to repeat a create. */
    async recover(operation: MuxVideoOperation): Promise<MuxVideoUpload | null> {
      const { operationId, sourceVersion } = operation
      const { passthrough } = settings({ operationId, sourceVersion })
      let uploadId: string | undefined
      let assetId: string | undefined
      let scanned = 0
      try {
        for await (const upload of client.video.uploads.list({ limit: 100 })) {
          if (++scanned > 1000 || !object(upload)) return null
          if (!object(upload.new_asset_settings) || upload.new_asset_settings.passthrough !== passthrough) continue
          if (!identifier(upload.id) || uploadId && upload.id !== uploadId) return null
          uploadId = upload.id
          if (upload.status === 'asset_created') {
            if (!identifier(upload.asset_id) || assetId && assetId !== upload.asset_id) return null
            assetId = upload.asset_id
          }
        }
      } catch { return null }
      return uploadId ? { operationId, sourceVersion, uploadId, ...(assetId ? { assetId } : {}) } : null
    },
    reconcile: (expected: MuxVideoUpload) => reconcile(expected),
    async webhook(expected: MuxVideoUpload, body: string, headers: Headers): Promise<MuxVideoResult> {
      if (typeof body !== 'string' || Buffer.byteLength(body) > 1024 * 1024) return invalid
      const operation = { ...expected }
      let event: unknown
      try { event = await client.webhooks.unwrap(body, headers) } catch { return invalid }
      if (!object(event) || !object(event.environment) || event.environment.id !== environmentId ||
          typeof event.type !== 'string' || !object(event.data) || !identifier(event.data.id)) return denied
      if (uploadEvents.has(event.type) && event.data.id === operation.uploadId) return reconcile(operation)
      if (assetEvents.has(event.type) && event.data.upload_id === operation.uploadId) return reconcile(operation, event.data.id)
      return denied
    },
  }
}
