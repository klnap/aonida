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

  get category() {
    const { status, code } = this.problem
    if (code === 'CANCELLED') return 'cancelled'
    if (code === 'INVALID_RESPONSE') return 'invalid_response'
    if (status === 0) return 'transport'
    if (status === 401) return 'authentication'
    if (status === 403) return 'authorization'
    if (status === 404) return 'not_found'
    if (status === 409) return 'conflict'
    if (status === 429) return 'rate_limit'
    if (status >= 500) return 'server'
    if (status === 422 || code === 'VALIDATION_FAILED' || code?.startsWith('INVALID_') && code !== 'INVALID_JSON' && code !== 'INVALID_REQUEST') return 'validation'
    return 'invalid_request'
  }

  constructor(problem: ContentProblem, options?: ErrorOptions) {
    super(problem.detail ?? problem.title ?? `Content request failed (${problem.status})`, options)
    this.name = 'ContentRequestError'
    this.problem = problem
  }
}

export interface ContentTransportOptions {
  /** Origin or base URL of the aonida Content API. */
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
    const result = await readContent(send, url, {
      method, headers, redirect: 'error', ...(request.signal ? { signal: request.signal } : {}),
      ...(method === 'POST' ? { body: serialized } : {}),
    }, value => validResult(query, value))
    return result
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
    const value = await readContent(send, url, { method: 'GET', headers, redirect: 'error', ...(request.signal ? { signal: request.signal } : {}) })
    if (value === null) return null
    if (value && typeof value === 'object' && 'destinationPath' in value && 'statusCode' in value &&
      typeof value.destinationPath === 'string' && (value.statusCode === 301 || value.statusCode === 302)) {
      return { destinationPath: value.destinationPath, statusCode: value.statusCode }
    }
    throw new ContentRequestError({ status: 200, code: 'INVALID_RESPONSE', title: 'Invalid redirect response.' })
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function natural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

// Generated field types are erased. Validate the observable envelope, including every composite member.
function validResult(query: unknown, value: unknown): boolean {
  if (!record(query)) return false
  if (record(query.queries)) {
    const entries = Object.entries(query.queries)
    return record(value) && Object.keys(value).length === entries.length && entries.every(([key, member]) =>
      Object.hasOwn(value, key) && validMember(member, value[key]))
  }
  return validMember(query, value)
}

function validMember(query: unknown, value: unknown): boolean {
  if (!record(query)) return false
  if (query.operation === 'count') return natural(value)
  const select = query.select
  const document = (item: unknown) => record(item) && (record(select)
    ? Object.keys(select).every(key => Object.hasOwn(item, key)) : typeof item.id === 'string')
  if (query.operation !== undefined && query.operation !== 'find') return value === null || document(value)
  if (!record(value) || !Array.isArray(value.items) || !value.items.every(document)) return false
  const info = value.pageInfo
  if (!record(info) || !natural(info.limit) || info.limit === 0 || typeof info.hasNextPage !== 'boolean') return false
  const pagination = record(query.pagination) ? query.pagination : undefined
  if (pagination?.mode === 'cursor') return info.mode === 'cursor' &&
    (info.hasNextPage ? typeof info.nextCursor === 'string' && info.nextCursor.length > 0 : info.nextCursor === null)
  return info.mode === 'page' && natural(info.page) && info.page > 0 && typeof info.hasPreviousPage === 'boolean' &&
    (pagination?.includeTotal !== true || natural(info.total) && natural(info.totalPages))
}

async function readContent(send: typeof fetch, url: URL, init: RequestInit, validate?: (value: unknown) => boolean): Promise<unknown> {
  let response: Response | undefined
  let body: unknown
  try {
    init.signal?.throwIfAborted()
    response = await send(url, init)
    body = await response.json()
    if (response.ok) {
      if (validate && !validate(body)) throw new TypeError('Unexpected Content API result shape.')
      return body
    }
  } catch (cause) {
    if (init.signal?.aborted || cause instanceof Error && cause.name === 'AbortError') {
      throw new ContentRequestError({ status: 0, code: 'CANCELLED', title: 'Content request cancelled.' }, { cause })
    }
    if (!response) throw new ContentRequestError({ status: 0, code: 'TRANSPORT_ERROR', title: 'Content request failed.' }, { cause })
    if (response.ok) {
      const requestId = response.headers.get('x-request-id')
      throw new ContentRequestError({ status: response.status, code: 'INVALID_RESPONSE', title: 'Invalid Content API response.',
        ...(requestId && /^[\w.:-]{1,128}$/.test(requestId) ? { requestId } : {}) }, { cause })
    }
  }
  const value = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const text = (key: string) => typeof value[key] === 'string' ? value[key].slice(0, 512) : undefined
  const type = text('type'), title = text('title'), code = text('code'), detail = text('detail')
  const requestId = response.headers.get('X-Request-Id') ?? text('requestId')
  const path = text('path'), queryKey = text('queryKey')
  throw new ContentRequestError({
    status: response.status, ...(type ? { type } : {}), ...(code && /^[A-Z][A-Z0-9_]{0,79}$/.test(code) ? { code } : {}),
    ...(requestId && /^[\w.:-]{1,128}$/.test(requestId) ? { requestId } : {}),
    ...(response.status < 500 ? {
      ...(title ? { title } : {}), ...(detail ? { detail } : {}), ...(path ? { path } : {}),
      ...(queryKey ? { queryKey } : {}), ...(typeof value.limit === 'number' && Number.isFinite(value.limit) ? { limit: value.limit } : {}),
    } : {}),
  })
}
