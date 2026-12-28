import { createHash } from 'node:crypto'
import type { ContentAPI } from '@aonida/modules/content'
import { ContentError, CONTENT_LOCALIZATION_PATH, CONTENT_REDIRECT_PATH, CONTENT_QUERY_LIMITS } from '@aonida/modules/content'
import type { ContentQueryRequest } from '@aonida/modules/content'

export { CONTENT_LOCALIZATION_PATH, CONTENT_QUERY_PATH, CONTENT_REDIRECT_PATH } from '@aonida/modules/content'

/** Mount at CONTENT_QUERY_PATH in any server that supports standard Request and Response objects. */
export function createContentRequestHandler(content: Pick<ContentAPI, 'query'> & Partial<Pick<ContentAPI, 'getLocalizationConfig' | 'resolveRedirect'>>): (request: Request, correlationId?: string) => Promise<Response> {
  return contentHandler(content)
}

export function contentHandler(content: Parameters<typeof createContentRequestHandler>[0], observe?: (event: string, outcome: string, durationMs: number) => void): ReturnType<typeof createContentRequestHandler> {
  return async (request, correlationId) => {
    const requestId = typeof correlationId === 'string' && /^[\w.:-]{1,128}$/.test(correlationId)
      ? correlationId : crypto.randomUUID()
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(CONTENT_QUERY_LIMITS.requestMs)])
    const headers = { 'Cache-Control': 'private, no-store', 'X-Request-Id': requestId, 'X-Content-Type-Options': 'nosniff' }
    function problem(status: number, code: string, detail: string, extra?: object, allow?: string): Response {
      return new Response(request.method === 'HEAD' ? null : JSON.stringify({ type: `urn:aonida:problem:${code.toLowerCase().replaceAll('_', '-')}`, title: title(status), status, code, detail, requestId, ...extra }), {
        status,
        headers: { ...headers, 'Content-Type': 'application/problem+json; charset=UTF-8', ...(status === 405 ? { Allow: allow ?? 'GET, HEAD, POST' } : {}) },
      })
    }
    try {
      const url = new URL(request.url)
      if (url.pathname === CONTENT_LOCALIZATION_PATH) {
        if (request.method !== 'GET') return problem(405, 'METHOD_NOT_ALLOWED', 'This endpoint accepts GET requests.', undefined, 'GET')
        if (url.search) return problem(400, 'INVALID_REQUEST', 'Locale discovery does not accept query parameters.')
        if (!content.getLocalizationConfig) return problem(503, 'INTERNAL_ERROR', 'The public locale configuration is unavailable.')
        signal.throwIfAborted()
        const localization = await untilAbort(content.getLocalizationConfig(), signal)
        signal.throwIfAborted()
        return Response.json(localization, { headers: { ...headers, 'Cache-Control': 'no-store' } })
      }
      if (url.pathname === CONTENT_REDIRECT_PATH) {
        if (request.method !== 'GET') return problem(405, 'METHOD_NOT_ALLOWED', 'This endpoint accepts GET requests.', undefined, 'GET')
        if (!content.resolveRedirect) return problem(404, 'NOT_PUBLIC', 'Redirect lookup is not enabled.')
        if ([...url.searchParams.keys()].some(key => key !== 'path' && key !== 'scope') || url.searchParams.getAll('path').length !== 1 || url.searchParams.getAll('scope').length > 1) {
          return problem(400, 'INVALID_REQUEST', 'Redirect lookup requires one path parameter and at most one scope parameter.')
        }
        signal.throwIfAborted()
        const path = url.searchParams.get('path')!
        const scope = url.searchParams.get('scope')
        const result = await untilAbort(content.resolveRedirect(scope === null ? path : { scope, path }, signal), signal)
        signal.throwIfAborted()
        return Response.json(result, { headers })
      }
      let serialized: string
      const head = request.method === 'HEAD'
      if (request.method === 'GET' || head) {
        if (Buffer.byteLength(url.href) > CONTENT_QUERY_LIMITS.getUrlBytes) return problem(414, 'REQUEST_TOO_LARGE', 'The query URL exceeds the supported size limit.', { limit: CONTENT_QUERY_LIMITS.getUrlBytes })
        if ([...url.searchParams.keys()].some(key => key !== 'query') || url.searchParams.getAll('query').length !== 1) {
          return problem(400, 'INVALID_REQUEST', 'GET requires exactly one query parameter.')
        }
        serialized = url.searchParams.get('query')!
      } else if (request.method === 'POST') {
        if (url.search) return problem(400, 'INVALID_REQUEST', 'POST query options belong in the JSON body.')
        if (request.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
          return problem(415, 'JSON_REQUIRED', 'POST requests must use application/json.')
        }
        const encoding = request.headers.get('Content-Encoding')?.trim().toLowerCase()
        if (encoding && encoding !== 'identity') return problem(415, 'CONTENT_ENCODING_UNSUPPORTED', 'Compressed request bodies are not supported.')
        const length = request.headers.get('Content-Length')
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > CONTENT_QUERY_LIMITS.requestBytes)) {
          return problem(413, 'REQUEST_TOO_LARGE', 'The request body exceeds the supported size limit.', { limit: CONTENT_QUERY_LIMITS.requestBytes })
        }
        serialized = await readBody(request, signal)
      } else return problem(405, 'METHOD_NOT_ALLOWED', 'This endpoint accepts GET, HEAD and POST requests.')
      let input: unknown
      try { input = JSON.parse(serialized) } catch { return problem(400, 'INVALID_JSON', 'The query must contain valid JSON.') }
      signal.throwIfAborted()
      const eligible = request.method !== 'POST' &&
        !['authorization', 'cookie', 'x-api-key'].some(name => request.headers.has(name))
      let identity: string | undefined
      const result = await untilAbort(content.query(input as ContentQueryRequest, {
        signal, ...(eligible ? { onRepresentation: (value: string) => { identity = value } } : {}),
      }), signal)
      signal.throwIfAborted()
      const started = observe ? performance.now() : 0
      const body = JSON.stringify(result)
      observe?.('serialization', 'success', performance.now() - started)
      const json = { ...headers, 'Content-Type': 'application/json' }
      if (!identity) return new Response(head ? null : body, { headers: json })
      const digest = createHash('sha256').update(identity).update('\0application/json\0').update(body).digest('base64url')
      const etag = 'W/"' + digest + '"'
      const metadata = { ...json, ETag: etag, Vary: 'Authorization, Cookie, X-API-Key, Accept-Encoding',
        'Cache-Control': 'public, no-cache, must-revalidate' }
      const condition = request.headers.get('if-none-match')?.trim()
      if (condition === '*' || condition?.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag.slice(2))) {
        return new Response(null, { status: 304, headers: metadata })
      }
      return new Response(head ? null : body, { headers: metadata })
    } catch (error) {
      if (signal.aborted) return problem(504, 'DATABASE_TIMEOUT', 'The content request timed out.')
      if (error instanceof ContentError) {
        if (error.status >= 500) return problem(error.status, error.code, 'The Content API request failed.')
        const { path, queryKey, limit } = error.details ?? {}
        return problem(error.status, error.code, error.message.slice(0, 512), {
          ...(path ? { path: path.slice(0, 500) } : {}), ...(queryKey ? { queryKey: queryKey.slice(0, 128) } : {}),
          ...(typeof limit === 'number' ? { limit } : {}),
        })
      }
      return problem(500, 'INTERNAL_ERROR', 'The Content API request failed.')
    }
  }
}

function untilAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

async function readBody(request: Request, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const reader = request.body?.getReader()
  if (!reader) throw new ContentError(400, 'INVALID_REQUEST', 'The query requires a JSON body.')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let body = '', bytes = 0
  const abort = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return body + decoder.decode()
      bytes += value.byteLength
      if (bytes > CONTENT_QUERY_LIMITS.requestBytes) {
        abort()
        throw new ContentError(413, 'REQUEST_TOO_LARGE', 'The request body exceeds the supported size limit.', { limit: CONTENT_QUERY_LIMITS.requestBytes })
      }
      body += decoder.decode(value, { stream: true })
    }
  } catch (error) {
    if (error instanceof TypeError && !signal.aborted) throw new ContentError(400, 'INVALID_REQUEST', 'The request body must be valid UTF-8 JSON.')
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
    reader.releaseLock()
  }
}

function title(status: number): string {
  switch (status) {
    case 400: return 'Invalid request'
    case 401: return 'Unauthorized'
    case 403: return 'Forbidden'
    case 404: return 'Not found'
    case 405: return 'Method not allowed'
    case 409: return 'Conflict'
    case 413: case 414: return 'Request too large'
    case 415: return 'Unsupported media type'
    case 503: case 504: return 'Service unavailable'
    default: return status >= 500 ? 'Internal server error' : 'Query rejected'
  }
}
