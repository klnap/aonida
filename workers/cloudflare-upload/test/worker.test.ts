import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import worker from '../src/index.js'
import { network } from './network.js'

const model = 'assets'
const id = 'doc_01ar8z5nr9rdqag8m75zcdr001'
const ticket = 'A'.repeat(43)
const origin = 'https://dashboard.test'
const cmsBase = 'https://cms.test'
const providerURL = 'https://testproject.api.sanity.io/v2024-06-24/assets/images/test'
const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

describe('Cloudflare Worker upload transport on workerd', () => {
  it('streams to the configured Sanity endpoint and finalizes only through the CMS intent', async () => {
    let uploaded: Uint8Array | undefined
    let completion: Record<string, unknown> | undefined
    network.use(
      http.post(`${cmsBase}/api/media/upload-intents/${model}/${id}/authorize`, ({ request }) => {
      expect(request.headers.get('authorization')).toBe(`Bearer ${ticket}`)
        return HttpResponse.json(intent())
      }),
      http.post(providerURL, async ({ request }) => {
        expect(request.headers.get('authorization')).toBe('Bearer test-only-token-not-a-credential')
        expect(request.headers.get('content-type')).toBe('image/png')
        expect(request.headers.get('content-length')).toBe(String(bytes.byteLength))
        uploaded = new Uint8Array(await request.arrayBuffer())
        return HttpResponse.json({ document: { _id: 'image-abcd1234-2x2-png', size: bytes.byteLength, mimeType: 'image/png', originalFilename: 'photo.png' } })
      }),
      http.post(`${cmsBase}/api/media/upload-intents/${model}/${id}/complete`, async ({ request }) => {
        expect(request.headers.get('authorization')).toBe(`Bearer ${ticket}`)
        completion = await request.json() as Record<string, unknown>
        return HttpResponse.json({ document: { id, createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:00.000Z' }, translations: [] })
      }),
    )
    const response = await invoke({ origin, bytes })
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
    expect(uploaded).toEqual(bytes)
    expect(completion).toEqual({ objectKey: 'image-abcd1234-2x2-png' })
    const result = await response.json() as { document: { id: string } }
    expect(result.document.id).toBe(id)
    expect(JSON.stringify(result)).not.toContain('test-only-token')
  })

  it('rejects unauthorized origins and request sizes before contacting either service', async () => {
    let calls = 0
    network.use(http.post('*', () => { calls++; return HttpResponse.json({}) }))
    const forbidden = await invoke({ origin: 'https://attacker.invalid', bytes })
    expect(forbidden.status).toBe(403)
    const oversized = await invoke({ origin, bytes, declaredSize: 90_000_001 })
    expect(oversized.status).toBe(413)
    expect(calls).toBe(0)
  })

  it('does not claim completion when provider upload fails', async () => {
    let completionCalls = 0
    network.use(
      http.post(`${cmsBase}/api/media/upload-intents/${model}/${id}/authorize`, () => HttpResponse.json(intent())),
      http.post(providerURL, () => new HttpResponse(null, { status: 429 })),
      http.post(`${cmsBase}/api/media/upload-intents/${model}/${id}/complete`, () => { completionCalls++; return HttpResponse.json({}) }),
    )
    const response = await invoke({ origin, bytes })
    expect(response.status).toBe(502)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('PROVIDER_TRANSFER_FAILED')
    expect(completionCalls).toBe(0)
  })

  it('returns a recoverable finalization state without exposing provider identities', async () => {
    let finalizationCalls = 0
    network.use(
      http.post(`${cmsBase}/api/media/upload-intents/${model}/${id}/authorize`, () => HttpResponse.json(intent())),
      http.post(providerURL, () => HttpResponse.json({ document: { _id: 'image-abcd1234-2x2-png', size: bytes.byteLength, mimeType: 'image/png', originalFilename: 'photo.png' } })),
      http.post(`${cmsBase}/api/media/upload-intents/${model}/${id}/complete`, () => { finalizationCalls++; return new HttpResponse(null, { status: 503 }) }),
    )
    const response = await invoke({ origin, bytes })
    expect(response.status).toBe(502)
    const body = await response.text()
    expect(body).toContain('UPLOAD_FINALIZATION_PENDING')
    expect(body).not.toContain('image-abcd1234-2x2-png')
    expect(finalizationCalls).toBe(3, 'transient CMS failures get bounded idempotent finalization retries')
  })

  it('accepts provider-detected MIME when the authorized browser MIME is generic', async () => {
    const fileURL = 'https://testproject.api.sanity.io/v2024-06-24/assets/files/test?filename=photo.png'
    network.use(
      http.post(`${cmsBase}/api/media/upload-intents/${model}/${id}/authorize`, () => HttpResponse.json({ ...intent(), contentType: 'application/octet-stream' })),
      http.post(fileURL, () => HttpResponse.json({ document: { _id: 'file-abcd1234-png', size: bytes.byteLength, mimeType: 'image/png', originalFilename: 'photo.png' } })),
      http.post(`${cmsBase}/api/media/upload-intents/${model}/${id}/complete`, () => HttpResponse.json({ document: { id }, translations: [] })),
    )
    const response = await invoke({ origin, bytes })
    expect(response.status).toBe(200)
  })
})

function intent() {
  return { model, id, storage: 'sanity', filename: 'photo.png', contentType: 'image/png', size: bytes.byteLength,
    expiresAt: new Date(Date.now() + 60_000).toISOString() }
}

async function invoke(input: { origin?: string; bytes: Uint8Array; declaredSize?: number }): Promise<Response> {
  const headers = new Headers({ authorization: `Bearer ${ticket}`, 'content-type': 'image/png', 'content-length': String(input.declaredSize ?? input.bytes.byteLength) })
  if (input.origin) headers.set('origin', input.origin)
  const request = new Request(`https://worker.test/upload/${model}/${id}`, { method: 'POST', headers, body: input.bytes })
  const context = createExecutionContext()
  const response = await worker.fetch(request, env as unknown as import('../src/index.js').Env, context)
  await waitOnExecutionContext(context)
  return response
}
