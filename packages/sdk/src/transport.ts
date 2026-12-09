import { CONTENT_QUERY_PATH, CONTENT_REDIRECT_PATH } from './contracts.js'
import type { ContentRedirectRequest, ContentRedirectResult } from './contracts.js'
import type { ContentErrorCode } from './contracts.js'

export type ContentProblemCode = ContentErrorCode | 'JSON_REQUIRED' | 'CONTENT_ENCODING_UNSUPPORTED' | 'METHOD_NOT_ALLOWED' | 'INVALID_JSON'

/** Safe information returned by the Content API Problem Details response. */
export interface ContentProblem {
  readonly type?: string
  readonly title?: string
  readonly status: number
  readonly code?: ContentProblemCode | (string & {})
  readonly detail?: string
  readonly requestId?: string
  readonly path?: string
  readonly queryKey?: string
  readonly limit?: number
}

export class ContentRequestError extends Error {
  readonly problem: ContentProblem

  constructor(problem: ContentProblem) {
    super(problem.detail ?? problem.title ?? `Content request failed (${problem.status})`)
    this.name = 'ContentRequestError'
    this.problem = problem
  }
}

export interface ContentTransportOptions {
  /** Origin or base URL of the CMS installation. */
  readonly url: string
  readonly fetch?: typeof globalThis.fetch
  readonly headers?: HeadersInit
}

export interface ContentRequestOptions {
  readonly signal?: AbortSignal
  readonly headers?: HeadersInit
  readonly method?: 'GET' | 'POST'
}

/** Sends one request to the canonical Content API endpoint. */
export function createContentTransport(options: ContentTransportOptions) {
  const endpoint = new URL(CONTENT_QUERY_PATH, options.url)
  if ((endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') || endpoint.username || endpoint.password) {
    throw new TypeError('Content API requires an HTTP(S) URL without embedded credentials.')
  }
  const send = options.fetch ?? globalThis.fetch
  const defaults = new Headers(options.headers)
  return async (query: unknown, request: ContentRequestOptions = {}): Promise<unknown> => {
    const serialized = JSON.stringify(query)
    if (serialized === undefined) throw new TypeError('The content query must be JSON serializable.')
    const url = new URL(endpoint)
    const method = request.method ?? 'POST'
    const headers = new Headers(defaults)
    new Headers(request.headers).forEach((value, key) => headers.set(key, value))
    headers.set('Accept', 'application/json, application/problem+json')
    if (method === 'GET') url.searchParams.set('query', serialized)
    else headers.set('Content-Type', 'application/json')
    const response = await send(url, {
      method, headers, redirect: 'error', ...(request.signal ? { signal: request.signal } : {}),
      ...(method === 'POST' ? { body: serialized } : {}),
    })
    if (response.ok) return response.json()
    let body: unknown
    try { body = await response.json() } catch { request.signal?.throwIfAborted() }
    const value = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const string = (key: string) => typeof value[key] === 'string' ? value[key] as string : undefined
    const type = string('type'), title = string('title'), code = string('code'), detail = string('detail')
    const requestId = string('requestId') ?? response.headers.get('X-Request-Id') ?? undefined
    const path = string('path'), queryKey = string('queryKey')
    throw new ContentRequestError({ status: response.status,
      ...(type ? { type } : {}), ...(title ? { title } : {}), ...(code ? { code } : {}),
      ...(detail ? { detail } : {}), ...(requestId ? { requestId } : {}), ...(path ? { path } : {}),
      ...(queryKey ? { queryKey } : {}), ...(typeof value.limit === 'number' && Number.isFinite(value.limit) ? { limit: value.limit } : {}),
    })
  }
}

/** Resolves an explicitly public redirect through the canonical Content API boundary. */
export function createRedirectTransport(options: ContentTransportOptions) {
  const endpoint = new URL(CONTENT_REDIRECT_PATH, options.url)
  if ((endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') || endpoint.username || endpoint.password) {
    throw new TypeError('Content API requires an HTTP(S) URL without embedded credentials.')
  }
  const send = options.fetch ?? globalThis.fetch
  const defaults = new Headers(options.headers)
  return async (input: string | ContentRedirectRequest, request: ContentRequestOptions = {}): Promise<ContentRedirectResult | null> => {
    const path = typeof input === 'string' ? input : input.path
    const url = new URL(endpoint)
    url.searchParams.set('path', path)
    if (typeof input !== 'string') url.searchParams.set('scope', input.scope)
    const headers = new Headers(defaults)
    new Headers(request.headers).forEach((value, key) => headers.set(key, value))
    headers.set('Accept', 'application/json, application/problem+json')
    const response = await send(url, { method: 'GET', headers, redirect: 'error', ...(request.signal ? { signal: request.signal } : {}) })
    if (response.ok) {
      const value: unknown = await response.json()
      if (value === null) return null
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const result = value as Record<string, unknown>
        if (typeof result.destinationPath === 'string' && (result.statusCode === 301 || result.statusCode === 302)) {
          return { destinationPath: result.destinationPath, statusCode: result.statusCode }
        }
      }
      throw new TypeError('The Content API returned an invalid redirect response.')
    }
    let body: unknown
    try { body = await response.json() } catch { request.signal?.throwIfAborted() }
    const value = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const title = typeof value.title === 'string' ? value.title : undefined
    const code = typeof value.code === 'string' ? value.code : undefined
    const detail = typeof value.detail === 'string' ? value.detail : undefined
    const requestId = typeof value.requestId === 'string' ? value.requestId : undefined
    throw new ContentRequestError({ status: response.status, ...(title ? { title } : {}), ...(code ? { code } : {}),
      ...(detail ? { detail } : {}), ...(requestId ? { requestId } : {}) })
  }
}
