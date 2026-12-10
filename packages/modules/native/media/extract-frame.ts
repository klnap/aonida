/** Extract one source-oriented frame with Mediabunny's decoder and CanvasSink. */
export async function extractMediaFrame(url: string, timestamp: number): Promise<Blob> {
  if (!Number.isFinite(timestamp) || timestamp < 0) throw new TypeError('Frame timestamp must be non-negative.')
  const parsed = new URL(url, globalThis.location?.href)
  if (typeof location !== 'undefined' && parsed.origin !== location.origin) throw new Error('Frame extraction is restricted to this Dashboard origin.')
  const { Input, UrlSource, ALL_FORMATS, CanvasSink } = await import('mediabunny')
  const input = new Input({
    formats: ALL_FORMATS,
    source: new UrlSource(parsed, { maxCacheSize: 4 * 1024 * 1024, parallelism: 1, getRetryDelay: () => null }),
  })
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track || !await track.canDecode()) throw new Error('This browser does not support decoding this video with Mediabunny.')
    const frame = await new CanvasSink(track, { poolSize: 1 }).getCanvas(timestamp)
    if (!frame) throw new Error('No decoded frame is available at the selected timestamp.')
    const canvas = frame.canvas
    if (canvas.width * canvas.height > 16_777_216) throw new Error('This source frame exceeds the 16 megapixel poster limit.')
    if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) return await canvas.convertToBlob({ type: 'image/png' })
    if (!('toBlob' in canvas)) throw new Error('This browser cannot encode the extracted frame.')
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The extracted frame could not be encoded.')), 'image/png'))
  } finally {
    input.dispose()
  }
}
