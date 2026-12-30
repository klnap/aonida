# Media metadata inspection

The Media Engine extracts bounded technical metadata from stored images, audio and video. It keeps missing or malformed values unknown, records extraction provenance, and preserves the original bytes. Public file metadata and catalog responses exclude raw EXIF and XMP blocks.

## Use cases

- An editor checks whether an uploaded photograph will fit a portrait layout. The catalog reports dimensions after applying EXIF orientation, while the restricted inspection retains encoded dimensions and the source of each value.
- A support engineer investigates a malformed audio upload. Inspection returns bounded warnings and extractor provenance while the original remains available.
- A content team verifies an embedded color profile. The public file details expose a stable SHA-256 profile identifier without converting the original.

## Example usage

```ts
const result = await app.api.media.inspect({ model: 'media.image', id: assetId })

if (result) {
  console.log(result.fields.width, result.fields.colorProfileId)
  console.log(result.warnings)
}
```

The call uses the application's media read authorization and returns `null` when the asset is unavailable or its stored inspection does not match the current source version. Call it from trusted server code. Raw EXIF and XMP are restricted diagnostics and can contain sensitive location or device data. Do not copy them into public responses, logs, or derivatives.

Image reads are capped at 2 MiB. Audio and video inspection retains its 2 MiB per-read, 32 MiB total, and 64-read limits. Unsupported formats and failed reads produce structured warnings. Metadata extraction does not rewrite or color-convert originals.

## Fixture checks

The reference JPEG matches Sharp for encoded dimensions, EXIF orientation, displayed dimensions and the ICC profile digest. Python’s wave reader reports two channels at 8,000 Hz for the PCM fixture. Chromium reports 32 × 24 pixels for the AVC fixture. Both readers report one second. Compare integer dimensions, channels and profile digests exactly and allow a 5 ms duration difference.

## Reconcile a Mux direct upload

Import `createMuxVideoProvider` from `aonida/media/server-processing` on the server. Pass an official Mux client configured with its webhook secret and bounded request timeouts, an application ID and the Mux environment ID. Image-only applications need no Mux client.

1. Reserve a unique operation ID and the current source version (64 lowercase hexadecimal characters) in durable storage. Keep the prior playable rendition while its replacement is pending.
2. Use `provider.settings(operation)` as the direct upload's `new_asset_settings`. Preserve the returned upload ID separately from asset and playback IDs. Never log the upload URL. Disable automatic retries for creation.
3. If the creation result is uncertain, call `provider.recover(operation)`. A unique matching upload yields its identity. If the provider already created an asset, persist the returned `assetId` alongside the upload ID before reconciliation. Conflicting or malformed asset identities, a missing match, multiple matches, an incomplete scan beyond 1,000 uploads or a provider failure returns `null`. Keep the operation unresolved. Never infer that creation is safe to repeat.
4. Pass the server-owned operation including its upload ID to `provider.reconcile(operation)` or `provider.webhook(operation, rawBody, headers)`. Bound the raw request to 1 MiB before buffering. The SDK verifies the original body. Events only trigger a fresh provider read. Once known, include the stored `assetId` and then the signed `playbackId` on subsequent checks. A mismatched identity returns `unavailable`. Keep the accepted IDs until an explicit replacement is verified.
5. Promote only a `ready` result with a signed playback ID. In the promotion transaction recheck the operation, source version and current access policy. Never replace a ready result with a late failure. Authorize the viewer before issuing a playback token. The adapter does not publish assets, expose an HTTP endpoint or issue tokens.

## Preview a public image with per-usage framing

For an explicitly public Sanity image, pass the usage framing as the third argument to the resolver returned by `createSanityPublicMediaUrl` from `aonida/storage/sanity`. Use the oriented dimensions encoded in the Sanity image ID. For example, on a 40 × 80 image, `{ aspectRatio: 1, focalPoint: { x: 0.5, y: 0.1 } }` selects the top 40 × 40 pixels. A second usage can select a different region of the same original.

The resolver emits a CDN rectangle before resizing. For a stored image recipe use `resolveMediaCrop(width, height, framing)` from `aonida/media` as its crop. Both paths round the origin and size to whole pixels and clamp to the remaining frame. Render the already cropped preview without another crop. The ordinary Content API resolver keeps the original URL and separate framing. A preview URL is public and temporary in purpose. Never use it for private delivery or as proof of a persisted rendition.
