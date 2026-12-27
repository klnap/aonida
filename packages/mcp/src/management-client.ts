import process from 'node:process'
import { ManagementClientError } from './index.js'

/** Management API client shared by the developer CLI and the local MCP server. It has no process-level side effects. */
export { managementApiBase as managementApi } from './index.js'
const maxResponseBytes = 16 * 1_048_576
const requestTimeoutMs = 15_000
const translationTimeoutMs = 5 * 60_000
export const transferTimeoutMs = 10 * 60_000

/**
 * The machine credential comes only from the AONIDA_API_KEY environment variable: never an argument, never a URL, never
 * printed. It is sent in the x-api-key header to the loopback target only (redirects are refused), and the server decides
 * what it may do.
 */
export function managementCredential(): string | undefined {
  return process.env.AONIDA_API_KEY ?? process.env.TBD_API_KEY
}

function credentialHeader(): Record<string, string> {
  const key = managementCredential()
  if (key === undefined || key === '') return {}
  if (!/^[\x21-\x7e]{16,256}$/.test(key)) invalidArguments('AONIDA_API_KEY is not a valid credential.')
  return { 'x-api-key': key }
}

export { ManagementClientError, segment } from './index.js'


export function invalidArguments(message: string): never {
  throw new ManagementClientError(message, 'INVALID_ARGUMENTS', 2, 'not_started')
}

/** Accepts only an explicit loopback application origin. Redirects are refused by the exchange. */
export function resolveManagementTarget(option: string | undefined): URL {
  const value = option ?? process.env.AONIDA_URL ?? process.env.TBD_CMS_URL
  if (!value) invalidArguments('Choose an explicit local target with --url http://127.0.0.1:4173 or set AONIDA_URL.')
  let target: URL
  try { target = new URL(value!) } catch { invalidArguments('--url must be an absolute URL.') }
  if (target!.protocol !== 'http:' || target!.hostname !== '127.0.0.1' || target!.username || target!.password ||
      target!.pathname !== '/' || target!.search || target!.hash || !target!.port) {
    invalidArguments('The development tools only accept an explicit http://127.0.0.1:<port> application origin without credentials or a path.')
  }
  const port = Number(target!.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) invalidArguments('--url must contain a valid TCP port.')
  const apiPath = process.env.AONIDA_API_PATH
  if (apiPath !== undefined) {
    if (!/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?$/.test(apiPath) || /^\/health(?:\/|$)/i.test(apiPath))
      invalidArguments('AONIDA_API_PATH must be an absolute API path of unambiguous segments outside /health.')
    target.pathname = apiPath.replace(/\/$/, '')
  }
  return target
}

export function concat(chunks: readonly Uint8Array[], length: number): Uint8Array {
  const output = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength }
  return output
}

export type Fetcher = (input: URL, init: RequestInit) => Promise<Response>

/** `fetcher` replaces the network (Remote MCP calls the Management API in-process); a custom fetcher never receives AONIDA_API_KEY. */
export interface Transfer { readonly fetcher?: Fetcher; readonly signal?: AbortSignal; readonly body?: Blob; readonly contentType?: string; readonly timeoutMs?: number; readonly binary?: boolean }

export async function request<T = unknown>(target: URL, method: string, path: string, body?: unknown, signal?: AbortSignal, fetcher?: Fetcher): Promise<T> {
  return exchange(target, method, path, body === undefined ? {} : { body: JSON.stringify(body) }, { ...(path.includes('/translation/') ? { timeoutMs: translationTimeoutMs } : {}), ...(signal ? { signal } : {}), ...(fetcher ? { fetcher } : {}) }) as Promise<T>
}

/** One bounded HTTP exchange. A mutation whose outcome cannot be read is reported as unknown and never retried. */
export async function exchange(target: URL, method: string, path: string, payload: { readonly body?: string }, transfer: Transfer): Promise<unknown> {
  const sendsOrigin = method !== 'GET' && method !== 'HEAD'
  // Planning is a POST only to carry its body; it persists nothing, so a lost response is not an unknown mutation.
  const mutating = sendsOrigin && !path.endsWith('/configuration/plan')
  // A lost translation response may still have been billed, so it is reported like an unknown mutation and never retried.
  const body = transfer.body ?? payload.body
  if (transfer.signal?.aborted) throw new ManagementClientError('Request cancelled before dispatch.', 'CANCELLED', 3, 'not_started')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), transfer.timeoutMs ?? requestTimeoutMs)
  timer.unref()
  // Caller cancellation (for example an MCP host) aborts the exchange; a mutation then reports an unknown outcome.
  const signal = transfer.signal ? AbortSignal.any([controller.signal, transfer.signal]) : controller.signal
  let response: Response
  try {
    const url = new URL(path, target)
    if (target.pathname !== '/' && url.pathname.startsWith('/api/')) {
      url.pathname = target.pathname + url.pathname.slice('/api'.length)
    }
    response = await (transfer.fetcher ?? fetch)(url, {
      method,
      headers: {
        accept: transfer.binary ? '*/*' : 'application/json',
        ...(transfer.body ? { 'content-type': transfer.contentType ?? 'application/octet-stream' } : payload.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(sendsOrigin ? { origin: target.origin } : {}),
        ...(transfer.fetcher ? {} : credentialHeader()),
      },
      ...(body === undefined ? {} : { body }),
      signal,
      redirect: 'error',
    })
  } catch (error) {
    clearTimeout(timer)
    if (error instanceof ManagementClientError) throw error
    throw new ManagementClientError('Could not complete the request.', transfer.signal?.aborted ? 'CANCELLED' : 'TRANSPORT_ERROR', 3,
      mutating ? 'unknown' : 'not_applicable')
  }
  // A successful binary download is streamed by the caller under the transfer timeout.
  if (transfer.binary && response.ok) return response

  let text: string
  try { text = await readBounded(response) }
  catch (error) {
    clearTimeout(timer)
    throw new ManagementClientError('The response could not be read safely.', transfer.signal?.aborted ? 'CANCELLED' : 'INVALID_RESPONSE', 3,
      mutating ? 'unknown' : 'not_applicable', response.status)
  }
  clearTimeout(timer)
  let payloadValue: unknown
  try { payloadValue = text.length ? JSON.parse(text) : null }
  catch { throw new ManagementClientError(`The server returned a non-JSON response (HTTP ${response.status}).`, 'INVALID_RESPONSE', 3,
    mutating ? 'unknown' : 'not_applicable', response.status) }
  if (!response.ok) {
    const envelope = typeof payloadValue === 'object' && payloadValue !== null && !Array.isArray(payloadValue) ? (payloadValue as Record<string, unknown>).error : undefined
    const failure = typeof envelope === 'object' && envelope !== null && !Array.isArray(envelope) ? envelope as Record<string, unknown> : {}
    const status = response.status
    const code = typeof failure.code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(failure.code) ? failure.code : 'HTTP_ERROR'
    const requestId = response.headers.get('x-request-id') ?? failure.requestId
    const details = {
      ...(typeof requestId === 'string' && /^[\w.:-]{1,128}$/.test(requestId) ? { requestId } : {}),
      ...(typeof failure.domainCode === 'string' && /^[a-z][\w.-]{1,159}$/.test(failure.domainCode) ? { domainCode: failure.domainCode } : {}),
      ...(Array.isArray(failure.validationIssues) && status < 500 && ![401,403,404].includes(status) ? {
        validationIssues: failure.validationIssues.slice(0, 25).flatMap(issue =>
          typeof issue?.path === 'string' && /^[\w.[\]-]{1,256}$/.test(issue.path) && typeof issue.code === 'string' && /^[\w-]{1,80}$/.test(issue.code)
            ? [{ path: issue.path, code: issue.code }] : []),
      } : {}),
    }
    throw new ManagementClientError(`Management request failed (HTTP ${status}).`, code, status >= 500 ? 3 : 1,
      mutating ? (failure.outcome === 'not_started' || failure.outcome === 'committed' || failure.outcome === 'rolled_back' ? failure.outcome :
        status >= 500 || status === 408 || failure.outcome === 'unknown' ? 'unknown' : 'rejected') : 'not_applicable', status, details)
  }
  if (payloadValue === null || typeof payloadValue !== 'object' || Array.isArray(payloadValue) ||
      'error' in payloadValue || ('contractVersion' in payloadValue && payloadValue.contractVersion !== 1)) {
    throw new ManagementClientError('Expected a Management response object.', 'INVALID_RESPONSE', 3,
      mutating ? 'unknown' : 'not_applicable', response.status)
  }
  return payloadValue
}

async function readBounded(response: Response): Promise<string> {
  const length = response.headers.get('content-length')
  if (length && /^\d+$/.test(length) && Number(length) > maxResponseBytes) throw new Error('response exceeds the 16 MiB limit')
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxResponseBytes) {
        await reader.cancel()
        throw new Error('response exceeds the 16 MiB limit')
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  return new TextDecoder('utf-8', { fatal: true }).decode(concat(chunks, total))
}

export function safeMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'network or filesystem failure'
  return error.name === 'AbortError' ? 'request timed out' : error.message.slice(0, 300)
}


