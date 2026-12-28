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
