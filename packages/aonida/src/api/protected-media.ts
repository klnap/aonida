import type { AppServices } from 'aonida/internal'
import { parseByteRange } from './media-range.js'

type Media = Pick<AppServices['media'], 'stat' | 'get'>

/** Both operations resolve the current actor and the ready representation before storage access. */
export async function protectedMedia(request: Request, media: Media,
  target: Parameters<Media['stat']>[0], download: boolean): Promise<Response | null> {
  const metadata = await media.stat(target)
  if (!metadata) return null
  const range = parseByteRange(request.headers.get('range') ?? undefined, metadata.size)
  if (range === false) return new Response(null, { status: 416, headers: {
    'cache-control': 'private, no-store', 'content-range': `bytes */${metadata.size}`, 'accept-ranges': 'bytes',
  } })
  const init = { status: range ? 206 : 200, headers: mediaHeaders(metadata, range, download) }
  if (request.method === 'HEAD') return new Response(null, init)
  request.signal.throwIfAborted()
  const file = await media.get({ ...target, ...range })
  if (!file) return null
  if (file.size !== metadata.size || file.contentType !== metadata.contentType || file.createdAt !== metadata.createdAt ||
      file.start !== (range?.start ?? 0) || file.end !== (range?.end ?? metadata.size - 1)) {
    await file.body.cancel()
    return null
  }
  return new Response(file.body.pipeThrough(new TransformStream(), { signal: request.signal }), init)
}

function mediaHeaders(file: { contentType: string; size: number; filename: string; width?: number; height?: number }, range?: { start: number; end: number }, download = false): Headers {
  const inline = (/^image\/(jpeg|png|gif|webp|avif)$/i.test(file.contentType) && Boolean(file.width && file.height)) ||
    file.contentType.startsWith('video/') || file.contentType.startsWith('audio/')
  return new Headers({
    'content-type': file.contentType,
    'cache-control': 'private, no-store',
    'content-security-policy': "default-src 'none'; sandbox",
    'cross-origin-resource-policy': 'same-origin',
    'content-length': String(range ? range.end - range.start + 1 : file.size),
    'accept-ranges': 'bytes',
    'content-disposition': `${inline && !download ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    'x-content-type-options': 'nosniff',
    ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${file.size}` } : {}),
  })
}
