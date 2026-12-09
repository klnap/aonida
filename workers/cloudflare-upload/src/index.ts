export interface Env {
  CMS_BASE_URL: string
  SANITY_PROJECT_ID: string
  SANITY_DATASET: string
  SANITY_STORAGE_ID: string
  SANITY_API_TOKEN: string
  ALLOWED_ORIGINS: string
}

const MAX_UPLOAD_BYTES = 90_000_000
const SANITY_API_VERSION = 'v2024-06-24'

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('origin')
    const allowedOrigins = env.ALLOWED_ORIGINS.split(',').map(value => value.trim()).filter(Boolean)
    if (origin && !allowedOrigins.includes(origin)) return json({ error: { code: 'ORIGIN_REJECTED', message: 'This origin cannot use the upload transport.' } }, 403)
    const cors = origin ? {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '600',
      vary: 'Origin',
    } : {}
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (request.method !== 'POST') return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST to transfer a file.' } }, 405, cors)

    let segments: string[]
    try { segments = new URL(request.url).pathname.split('/').filter(Boolean).map(decodeURIComponent) }
    catch { return json({ error: { code: 'INVALID_UPLOAD_PATH', message: 'The upload destination is invalid.' } }, 400, cors) }
    if (segments.length !== 3 || segments[0] !== 'upload' || !/^[a-z][a-zA-Z0-9_-]{0,62}$/.test(segments[1]!) || !/^doc_[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(segments[2]!)) {
      return json({ error: { code: 'INVALID_UPLOAD_PATH', message: 'The upload destination is invalid.' } }, 404, cors)
    }
    const [, model, id] = segments as [string, string, string]
    const ticket = bearer(request.headers.get('authorization'))
    if (!ticket) return json({ error: { code: 'UPLOAD_TICKET_REQUIRED', message: 'A valid upload ticket is required.' } }, 401, cors)
    const length = Number(request.headers.get('content-length'))
    if (!Number.isSafeInteger(length) || length < 1 || length > MAX_UPLOAD_BYTES) return json({ error: { code: 'UPLOAD_SIZE_UNSUPPORTED', message: 'This transport accepts files up to 90,000,000 bytes.' } }, 413, cors)
    if (!request.body) return json({ error: { code: 'UPLOAD_BODY_REQUIRED', message: 'The upload body is missing.' } }, 400, cors)

    let cms: URL
    try {
      cms = new URL(env.CMS_BASE_URL)
      if (cms.username || cms.password || cms.search || cms.hash || cms.protocol !== 'https:' && !(cms.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(cms.hostname))) throw new Error()
      if (!/^[a-z0-9]{1,32}$/.test(env.SANITY_PROJECT_ID) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(env.SANITY_DATASET) || !env.SANITY_API_TOKEN || !env.SANITY_STORAGE_ID) throw new Error()
    } catch { return json({ error: { code: 'UPLOAD_TRANSPORT_UNAVAILABLE', message: 'The upload transport is not configured.' } }, 503, cors) }

    const cmsPath = `/api/media/upload-intents/${encodeURIComponent(model)}/${encodeURIComponent(id)}`
    let authorization: AuthorizedIntent
    try {
      const response = await fetch(new URL(`${cmsPath}/authorize`, cms), {
        method: 'POST', headers: { authorization: `Bearer ${ticket}`, accept: 'application/json' }, redirect: 'manual', signal: request.signal,
      })
      if (!response.ok) return json({ error: { code: 'UPLOAD_INTENT_REJECTED', message: 'The upload is cancelled, expired, or unauthorized.' } }, response.status, cors)
      authorization = await readBoundedJSON(response) as unknown as AuthorizedIntent
    } catch {
      return json({ error: { code: 'UPLOAD_AUTHORIZATION_FAILED', message: 'The CMS could not authorize this transfer.' } }, 502, cors)
    }
    if (authorization.model !== model || authorization.id !== id || authorization.storage !== env.SANITY_STORAGE_ID ||
      !Number.isSafeInteger(authorization.size) || authorization.size !== length || authorization.size > MAX_UPLOAD_BYTES ||
      !safeFilename(authorization.filename) || !/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(authorization.contentType) ||
      !Number.isFinite(Date.parse(authorization.expiresAt)) || Date.parse(authorization.expiresAt) <= Date.now()) {
      return json({ error: { code: 'UPLOAD_INTENT_MISMATCH', message: 'The transfer does not match the authorized upload.' } }, 400, cors)
    }

    const assetType = authorization.contentType.startsWith('image/') ? 'images' : 'files'
    const sanityURL = new URL(`https://${env.SANITY_PROJECT_ID}.api.sanity.io/${SANITY_API_VERSION}/assets/${assetType}/${encodeURIComponent(env.SANITY_DATASET)}`)
    sanityURL.searchParams.set('filename', authorization.filename)
    let assetResponse: Response
    try {
      assetResponse = await fetch(sanityURL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.SANITY_API_TOKEN}`,
          'content-type': authorization.contentType,
          'content-length': String(authorization.size),
          accept: 'application/json',
        },
        body: request.body,
        redirect: 'manual',
        signal: request.signal,
      })
    } catch {
      return json({ error: { code: 'PROVIDER_TRANSFER_UNKNOWN', message: 'The provider transfer ended without a verifiable response.' } }, 502, cors)
    }
    if (!assetResponse.ok) {
      const status = assetResponse.status
      await assetResponse.body?.cancel().catch(() => undefined)
      return json({ error: { code: 'PROVIDER_TRANSFER_FAILED', message: `The storage provider rejected the upload (HTTP ${status}).` } }, 502, cors)
    }

    let objectKey: string
    try {
      const value: unknown = await readBoundedJSON(assetResponse)
      const doc = isRecord(value) && isRecord(value.document) ? value.document : undefined
      if (!doc || typeof doc._id !== 'string' || typeof doc.size !== 'number' || doc.size !== authorization.size ||
        typeof doc.mimeType !== 'string' || authorization.contentType !== 'application/octet-stream' && doc.mimeType !== authorization.contentType || typeof doc.originalFilename !== 'string' || doc.originalFilename !== authorization.filename) throw new Error()
      objectKey = doc._id
      if (!/^(?:image-[a-zA-Z0-9]+-\d+x\d+-[a-z0-9]+|file-[a-zA-Z0-9]+-[a-z0-9]+)$/i.test(objectKey)) throw new Error()
    } catch {
      return json({ error: { code: 'PROVIDER_RESPONSE_INVALID', message: 'The storage provider response could not be verified.' } }, 502, cors)
    }

    let completion: Response | undefined
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        completion = await fetch(new URL(`${cmsPath}/complete`, cms), {
          method: 'POST',
          headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ objectKey }),
          redirect: 'manual',
          signal: request.signal,
        })
        if (completion.status < 500) break
        await completion.body?.cancel().catch(() => undefined)
      } catch { completion = undefined }
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)))
    }
    if (!completion) {
      return json({ error: { code: 'UPLOAD_FINALIZATION_PENDING', message: 'The file reached storage, but the CMS has not confirmed the asset yet. Retry finalization from the upload queue.' } }, 502, cors)
    }
    if (!completion.ok) {
      if (completion.status >= 500) return json({ error: { code: 'UPLOAD_FINALIZATION_PENDING', message: 'The file reached storage, but the CMS has not confirmed the asset yet. Retry finalization from the upload queue.' } }, 502, cors)
      return json({ error: { code: 'UPLOAD_FINALIZATION_REJECTED', message: 'The CMS rejected the stored asset during verification.' } }, completion.status, cors)
    }
    const headers = new Headers(cors)
    headers.set('content-type', 'application/json; charset=utf-8')
    headers.set('cache-control', 'no-store')
    return new Response(completion.body, { status: completion.status, headers })
  },
}

interface AuthorizedIntent {
  model: string
  id: string
  storage: string
  filename: string
  contentType: string
  size: number
  expiresAt: string
}

function bearer(value: string | null): string | undefined {
  const match = value && /^Bearer ([A-Za-z0-9_-]{43})$/.exec(value)
  return match?.[1]
}

function safeFilename(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 180 && !/[\u0000-\u001f\u007f/\\]/.test(value) && value !== '.' && value !== '..'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readBoundedJSON(response: Response): Promise<Record<string, unknown>> {
  if (!response.body) throw new Error('The upstream response body is missing.')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const item = await reader.read()
      if (item.done) break
      size += item.value.byteLength
      if (size > 64 * 1024) throw new Error('The upstream response is too large.')
      chunks.push(item.value)
    }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined)
    throw error
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes))
  if (!isRecord(value)) throw new Error('The upstream response is invalid.')
  return value
}

function json(value: unknown, status: number, extra?: HeadersInit): Response {
  const headers = new Headers(extra)
  headers.set('content-type', 'application/json; charset=utf-8')
  headers.set('cache-control', 'no-store')
  return new Response(JSON.stringify(value), { status, headers })
}
