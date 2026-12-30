import { expect, test, vi } from 'vite-plus/test'
import { createMuxVideoProvider } from '../mux.js'

const operation = { operationId: 'replacement', sourceVersion: 'a'.repeat(64), uploadId: 'upload' }
const headers = new Headers({ 'mux-signature': 'fixture' })
const event = { environment: { id: 'testing' }, type: 'video.asset.ready', data: { id: 'asset', upload_id: 'upload' } }

function fixture() {
  const unwrap = vi.fn(async (body: string, input: Headers) => {
    if (input !== headers) throw Error('private signature')
    return JSON.parse(body)
  })
  const matches: unknown[] = []
  const uploads = {
    retrieve: vi.fn(async (_id: string): Promise<unknown> => upload),
    async *list() { yield* matches },
  }
  const assets = { retrieve: vi.fn(async (_id: string): Promise<unknown> => asset) }
  const client = { webhooks: { unwrap }, video: { uploads, assets } }
  const options = { client, environmentId: 'testing', applicationId: 'catalog' }
  const provider = createMuxVideoProvider(options)
  const settings = provider.settings(operation)
  const upload = { id: 'upload', status: 'asset_created', asset_id: 'asset', new_asset_settings: settings }
  const asset = { id: 'asset', upload_id: 'upload', status: 'ready', duration: 12, passthrough: settings.passthrough,
    playback_ids: [{ id: 'playback', policy: 'signed' }] }
  return { provider, options, upload, asset, unwrap, uploads, assets, matches }
}

test('reconciliation follows the upload to the current signed asset without trusting event state', async () => {
  const { provider, upload, asset } = fixture()
  expect(upload.new_asset_settings.playback_policies).toEqual(['signed'])
  upload.status = 'waiting'
  expect(await provider.reconcile(operation)).toEqual({ state: 'processing' })
  upload.status = 'asset_created'
  asset.status = 'preparing'
  const notify = (type: string) => provider.webhook(operation, JSON.stringify({ ...event, type }), headers)
  expect(await notify('video.asset.ready')).toEqual({ state: 'processing', assetId: 'asset' })
  asset.status = 'ready'
  const ready = { state: 'ready', assetId: 'asset', playbackId: 'playback', duration: 12 }
  expect(await provider.reconcile(operation)).toEqual(ready)
  for (const type of ['video.asset.ready', 'video.asset.ready', 'video.asset.errored']) expect(await notify(type)).toEqual(ready)
  asset.playback_ids[0]!.policy = 'public'
  expect(await provider.reconcile(operation)).toEqual({ state: 'unavailable', reason: 'playback' })
})

test('invalid signatures, unrelated notifications and stale operations cannot authorize playback', async () => {
  const { provider, options, unwrap, uploads, assets } = fixture()
  const raw = JSON.stringify(event)
  expect(await provider.webhook(operation, raw, new Headers())).toEqual({ state: 'unavailable', reason: 'verification' })
  expect(await provider.webhook(operation, 'x'.repeat(1024 * 1024 + 1), headers)).toMatchObject({ reason: 'verification' })
  expect(unwrap).toHaveBeenCalledTimes(1)
  for (const patch of [{ environment: { id: 'other' } }, { type: 'other' }, { data: { id: 'asset', upload_id: 'other' } }])
    expect(await provider.webhook(operation, JSON.stringify({ ...event, ...patch }), headers)).toMatchObject({ reason: 'ownership' })
  expect(uploads.retrieve).not.toHaveBeenCalled()
  for (const patch of [{ sourceVersion: 'b'.repeat(64) }, { operationId: 'previous' }, { assetId: 'other' }])
    expect(await provider.webhook({ ...operation, ...patch }, raw, headers)).toMatchObject({ reason: 'ownership' })
  const peer = createMuxVideoProvider({ ...options, applicationId: 'peer' })
  expect(await peer.reconcile(operation)).toMatchObject({ reason: 'ownership' })
  expect(assets.retrieve).not.toHaveBeenCalled()
})

test('provider failures do not expose credentials or start another upload', async () => {
  const { provider, upload, asset, uploads } = fixture()
  uploads.retrieve.mockRejectedValueOnce(Error('private provider URL'))
  expect(await provider.reconcile(operation)).toEqual({ state: 'unavailable', reason: 'provider' })
  asset.passthrough = 'other'
  expect(await provider.reconcile(operation)).toMatchObject({ reason: 'ownership' })
  upload.status = 'timed_out'
  expect(await provider.reconcile(operation)).toEqual({ state: 'failed', reason: 'timed_out' })
})

test('ambiguous creation recovers only one bound upload and never exposes upload URLs', async () => {
  const { provider, upload, matches } = fixture()
  expect(await provider.recover(operation)).toBeNull()
  matches.push({ ...upload, url: 'private-marker' })
  expect(await provider.recover(operation)).toEqual({ ...operation, assetId: 'asset' })
  matches.push({ ...upload, id: 'second' })
  expect(await provider.recover(operation)).toBeNull()
  matches.length = 0
  matches.push(upload, ...Array(1000).fill({}))
  expect(await provider.recover(operation)).toBeNull()
})

test('pinned asset and playback identities cannot regress or silently rotate on duplicate notifications', async () => {
  const { provider, asset, upload, uploads } = fixture()
  const accepted = { ...operation, assetId: 'asset', playbackId: 'playback' }
  const notify = () => provider.webhook(accepted, JSON.stringify(event), headers)
  await expect(provider.reconcile({ ...operation, playbackId: 'playback' })).resolves.toMatchObject({ reason: 'ownership' })
  expect(uploads.retrieve).not.toHaveBeenCalled()
  await expect(notify()).resolves.toMatchObject({ state: 'ready', playbackId: 'playback' })
  asset.playback_ids[0]!.id = 'replacement'
  await expect(notify()).resolves.toEqual({ state: 'unavailable', reason: 'ownership' })
  asset.status = 'errored'
  await expect(provider.reconcile(accepted)).resolves.toEqual({ state: 'unavailable', reason: 'provider' })
  upload.status = 'cancelled'
  await expect(notify()).resolves.toEqual({ state: 'unavailable', reason: 'provider' })
})

test('recovery pins an observed asset across restart and refuses conflicting upload history', async () => {
  const { provider, options, upload, matches, assets } = fixture()
  const pending = { ...upload, status: 'waiting', asset_id: undefined }
  matches.push(pending)
  expect(await provider.recover(operation)).toEqual(operation)
  matches.push({ ...upload })
  const recovered = await provider.recover(operation)
  expect(recovered).toEqual({ ...operation, assetId: 'asset' })
  const restarted = createMuxVideoProvider(options)
  upload.asset_id = 'different'
  expect(await restarted.reconcile(recovered!)).toEqual({ state: 'unavailable', reason: 'ownership' })
  expect(assets.retrieve).not.toHaveBeenCalled()
  matches.push(upload)
  expect(await provider.recover(operation)).toBeNull()
  matches.splice(0, matches.length, { ...upload, asset_id: null })
  expect(await provider.recover(operation)).toBeNull()
})
