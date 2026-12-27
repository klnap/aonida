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

type ContentFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface ContentTransportOptions {
  /** Origin or base URL of the aonida Content API. */
  readonly url: string
  readonly fetch?: ContentFetch
  readonly headers?: HeadersInit
}

export interface ContentRequestOptions {
  readonly signal?: AbortSignal
  readonly headers?: HeadersInit
  readonly method?: 'GET' | 'POST'
}

function contentEndpoint(path: string, url: string): URL {
  const endpoint = new URL(url)
  if ((endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') || endpoint.username || endpoint.password)
    throw new TypeError('Content API requires an HTTP(S) URL without embedded credentials.')
  // Inspect the input before URL normalization can remove traversal segments.
  if (!/^https?:\/\/[^/?#\\\s]+(?:\/[A-Za-z0-9_-]+)*\/?$/i.test(url))
    throw new TypeError('Content API URL path must be normalized and cannot include a query or fragment.')
  const base = endpoint.pathname.replace(/\/$/, '') || '/api'
  endpoint.pathname = base + path.slice('/api'.length)
  return endpoint
}

/** Sends one request to the canonical Content API endpoint. */
export function createContentTransport(options: ContentTransportOptions) {
  const endpoint = contentEndpoint(CONTENT_QUERY_PATH, options.url)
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
  const endpoint = contentEndpoint(CONTENT_REDIRECT_PATH, options.url)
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
  if (query.operation === 'search') return validSearch(query, value)
  if (query.operation !== undefined && query.operation !== 'find') return value === null || document(value)
  return validPaginated(query, value, document)
}

function validPaginated(query: Record<string, unknown>, value: unknown, document: (item: unknown) => boolean): boolean {
  if (!record(value) || !Array.isArray(value.results) || !value.results.every(document)) return false
  if (value.pagination === false) return query.pagination === false
  if (query.pagination === false) return false
  const info = value.pagination
  if (!record(info) || !record(info.nav) || !record(info.nav.has) || typeof info.nav.has.prev !== 'boolean' || typeof info.nav.has.next !== 'boolean') return false
  const request = record(query.pagination) ? query.pagination : undefined
  if (info.mode === 'cursor') {
    if (request?.mode !== 'cursor' || 'page' in info || 'range' in info || 'pages' in info.nav) return false
    if (!natural(info.limit) || info.limit === 0 || !record(info.nav.cursors)) return false
    const prev = info.nav.cursors.prev, next = info.nav.cursors.next
    if (!(prev === null || typeof prev === 'string' && prev.length > 0) || !(next === null || typeof next === 'string' && next.length > 0)) return false
    if (info.nav.has.prev !== (prev !== null) || info.nav.has.next !== (next !== null)) return false
    return validTotal(info.total, request?.total === true, 'cursor')
  }
  if (info.mode !== 'page' || request?.mode === 'cursor' || !natural(info.page) || info.page < 1 || !natural(info.limit) || info.limit < 1 || !record(info.range) || !natural(info.range.from) || !natural(info.range.to) || !record(info.nav.pages)) return false
  const prev = info.nav.pages.prev, next = info.nav.pages.next
  if (!(prev === null || natural(prev) && prev > 0) || !(next === null || natural(next) && next > 0)) return false
  if (info.nav.has.prev !== (prev !== null) || info.nav.has.next !== (next !== null)) return false
  if (prev !== null && prev !== (info.page > 1 ? info.page - 1 : null) || next !== null && next !== info.page + 1) return false
  if (value.results.length === 0 ? info.range.from !== 0 || info.range.to !== 0 : info.range.from < 1 || info.range.to < info.range.from || info.range.to - info.range.from + 1 !== value.results.length) return false
  if (info.total !== undefined && (!record(info.total) || !natural(info.total.items) || !natural(info.total.pages) || info.total.pages !== Math.ceil(info.total.items / info.limit))) return false
  if (request?.total === true && info.total === undefined) return false
  return true
}

function validTotal(total: unknown, required: boolean, mode: 'cursor'): boolean {
  if (total === undefined) return !required
  return record(total) && natural(total.items) && Object.keys(total).every(key => key === 'items')
}

function validHighlights(value: unknown, data: unknown): boolean {
  return record(data) && record(value) && Object.keys(value).length <= 3 && Object.entries(value).every(([name, segments]) =>
    Object.hasOwn(data, name) && typeof data[name] === 'string' && Array.isArray(segments) && segments.length <= 3 &&
    segments.every(segment => record(segment) && typeof segment.text === 'string' && typeof segment.matched === 'boolean') &&
    segments.some(segment => segment.matched) && data[name].includes(segments.map(segment => segment.text).join('')))
}

function validSearch(query: Record<string, unknown>, value: unknown): boolean {
  const selected = query.model
  if (query.groupBy === 'model') {
    if (!record(selected) || !record(value) || !record(value.results) || !record(value.pagination)) return false
    const results = value.results
    const paginations = value.pagination
    const names = Object.keys(selected)
    return Object.keys(results).length === names.length && names.every(name => {
      const request = selected[name]
      const docs = results[name]
      const pagination = paginations[name]
      if (!Array.isArray(docs) || !record(request)) return false
      if (query.highlight === true) {
        if (!record(value.meta) || !record(value.meta.highlights)) return false
        const entries = value.meta.highlights[name]
        if (!Array.isArray(entries) || entries.length !== docs.length || !entries.every((entry, i) => validHighlights(entry, docs[i]))) return false
      }
      const select = request.select
      const doc = (item: unknown) => record(item) && (record(select) ? Object.keys(select).every(key => Object.hasOwn(item, key)) : typeof item.id === 'string')
      const inherited = request.pagination ?? query.pagination
      return docs.every(doc) && (pagination === false ? inherited === false : record(pagination) && validPaginated({ pagination: inherited }, { results: docs, pagination }, doc))
    })
  }
  const names = Array.isArray(selected) ? selected : typeof selected === 'string' ? [selected] : record(selected) ? Object.keys(selected) : undefined
  const doc = (item: unknown) => {
    if (!record(item) || typeof item.model !== 'string' || (names && !names.includes(item.model)) || !record(item.data)) return false
    if (query.highlight === true && (!record(item.meta) || !validHighlights(item.meta.highlights, item.data))) return false
    const model = record(selected) ? selected[item.model] : undefined
    const select = record(model) ? model.select : query.select
    return record(select) ? Object.keys(select).every(key => Object.hasOwn(item.data as object, key)) : typeof item.data.id === 'string'
  }
  return validPaginated(query, value, doc)
}

async function readContent(send: ContentFetch, url: URL, init: RequestInit, validate?: (value: unknown) => boolean): Promise<unknown> {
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
