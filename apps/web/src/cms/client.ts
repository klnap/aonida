import 'server-only'
import * as v from 'valibot'
import { ContentRequestError, createClient } from '@klnap/cms-sdk'
import { websiteConfig } from './config'
import type { ContentSchema } from './schema.generated'

const timeoutMs = 10_000
const maxResponseBytes = 2 * 1024 * 1024

/** The CMS could not answer. It is never cached and never rendered as missing content. */
export class CmsUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = 'CmsUnavailableError' }
}

/** Timeout, response bound and no Next.js fetch cache: caching happens in the 'use cache' functions. */
async function boundedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const signal = AbortSignal.any([...(init?.signal ? [init.signal] : []), AbortSignal.timeout(timeoutMs)])
  const response = await fetch(input, { ...init, cache: 'no-store', signal })
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > maxResponseBytes) { await response.body?.cancel(); throw new Error('The CMS response is too large.') }
  if (!response.body) return response
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxResponseBytes) { await reader.cancel(); throw new Error('The CMS response is too large.') }
    chunks.push(value)
  }
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete('content-encoding')
  return new Response(new Blob(chunks as BlobPart[]), { status: response.status, statusText: response.statusText, headers })
}

export function cms() {
  return createClient<ContentSchema>({ url: websiteConfig().url, fetch: boundedFetch })
}

/** Content API 4xx answers are programming errors and surface as they are; everything else is upstream failure. */
export async function upstream<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (error instanceof ContentRequestError && error.problem.status >= 400 && error.problem.status < 500) throw error
    throw new CmsUnavailableError('The CMS content service is unavailable.', { cause: error })
  }
}

const localizationSchema = v.object({
  defaultLocale: v.string(),
  locales: v.array(v.object({ code: v.string(), label: v.string(), direction: v.picklist(['ltr', 'rtl']) })),
  models: v.array(v.object({ model: v.string(), locales: v.array(v.string()) })),
})
export type CmsLocalization = v.InferOutput<typeof localizationSchema>

/** Public locale registry and per-model effective locales, from the Content API. */
export async function fetchLocalization(): Promise<CmsLocalization> {
  return upstream(async () => {
    const response = await boundedFetch(new URL('/api/content/v1/localization', websiteConfig().url), { headers: { accept: 'application/json' }, redirect: 'error' })
    if (!response.ok) throw new Error(`Locale discovery failed (${response.status}).`)
    return v.parse(localizationSchema, await response.json())
  })
}
