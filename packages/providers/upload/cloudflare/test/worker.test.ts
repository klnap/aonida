import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { signSanityUploadTicket, verifySanityUploadReceipt } from '@aonida/cms/media/upload-protocol'
import worker from '../src/index.js'
import { network } from './network.js'

const secret = 'worker-test-secret-with-at-least-thirty-two-bytes'
const cmsBase = 'https://cms.test'
const workerURL = 'https://worker.test/sanity-storage/upload'
const sanityURL = 'https://testproject.api.sanity.io/v2026-01-01/assets/images/test'
const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

describe('reference Cloudflare upload Worker adaptation', () => {
  beforeEach(() => network.resetHandlers())
  it('claims once, streams to the bound Sanity destination, and signs a canonical receipt', async () => {
    const { token } = await ticket()
    let uploaded: Uint8Array | undefined
    let claimCount = 0
    network.use(
      http.post(`${cmsBase}/api/media/upload-intents/assets/doc_01ar8z5nr9rdqag8m75zcdr001/claim`, ({ request }) => {
        claimCount++
        expect(request.headers.get('authorization')).toBe(`Bearer ${token}`)
        return HttpResponse.json({ status: 'claimed', protocolVersion: 1 }, { status: 201 })
      }),
      http.post(sanityURL, async ({ request }) => {
        expect(request.headers.get('authorization')).toBe('Bearer test-only-token-not-a-credential')
        expect(new URL(request.url).searchParams.get('filename')).toBe('photo.png')
        uploaded = new Uint8Array(await request.arrayBuffer())
        const hash = 'abcd1234'
        return HttpResponse.json({ document: { _id: `image-${hash}-2x2-png`, _type: 'sanity.imageAsset', assetId: hash,
          url: `https://cdn.sanity.io/images/testproject/test/${hash}-2x2.png`, size: bytes.byteLength } })
      }),
    )
    const response = await invoke({ ticket: token, bytes })
    expect(response.status).toBe(200)
    expect(uploaded).toEqual(bytes)
    expect(claimCount).toBe(1)
    const body = await response.json() as { receipt: string }
    const receipt = await verifySanityUploadReceipt(body.receipt, secret, { audience: workerURL })
    expect(receipt.assetId).toBe('image-abcd1234-2x2-png')
    expect(receipt.size).toBe(bytes.byteLength)
  })

  it('rejects a size mismatch before claiming or contacting Sanity', async () => {
    const { token } = await ticket()
    let calls = 0
    network.use(http.post('*', () => { calls++; return HttpResponse.json({}) }))
    const response = await invoke({ ticket: token, bytes, declaredSize: bytes.byteLength + 1 })
    expect(response.status).toBe(400)
    expect(calls).toBe(0)
  })

  it('never sends bytes when the durable CMS claim is rejected', async () => {
    const { token } = await ticket()
    let providerCalls = 0
    network.use(
      http.post(`${cmsBase}/api/media/upload-intents/assets/doc_01ar8z5nr9rdqag8m75zcdr001/claim`, () => new HttpResponse(null, { status: 409 })),
      http.post('*', () => { providerCalls++; return HttpResponse.json({}) }),
    )
    const response = await invoke({ ticket: token, bytes })
    expect(response.status).toBe(409)
    expect(providerCalls).toBe(0)
  })

  it('rejects non-canonical provider asset identities and does not issue a receipt', async () => {
    const { token } = await ticket()
    network.use(
      http.post(`${cmsBase}/api/media/upload-intents/assets/doc_01ar8z5nr9rdqag8m75zcdr001/claim`, () => HttpResponse.json({ status: 'claimed', protocolVersion: 1 }, { status: 201 })),
      http.post(sanityURL, async ({ request }) => {
        await request.arrayBuffer()
        return HttpResponse.json({ document: { _id: 'image-unrelated-2x2-png', _type: 'sanity.imageAsset', assetId: 'other',
          url: 'https://cdn.sanity.io/images/other/project/other.png', size: bytes.byteLength } })
      }),
    )
    const response = await invoke({ ticket: token, bytes })
    expect(response.status, await response.clone().text()).toBe(502)
    expect(await response.text()).not.toContain('receipt')
  })
})

async function ticket() {
  const now = Date.now()
  return signSanityUploadTicket({ audience: workerURL,
    claimEndpoint: `${cmsBase}/api/media/upload-intents/assets/doc_01ar8z5nr9rdqag8m75zcdr001/claim`,
    collection: 'assets', dataset: 'test', expiresAt: now + 60_000, filename: 'photo.png', issuedAt: now,
    maxSize: 1_000_000, mimeType: 'image/png', nonce: '0123456789abcdef', operation: 'create',
    projectId: 'testproject', size: bytes.byteLength, subject: 'user:fixture', version: 1 }, secret)
}

async function invoke(input: { ticket: string; bytes: Uint8Array; declaredSize?: number }) {
  const request = new Request(workerURL, { method: 'POST', headers: {
    authorization: `Bearer ${input.ticket}`, 'content-type': 'image/png', 'content-length': String(input.declaredSize ?? input.bytes.byteLength),
  }, body: input.bytes })
  const context = createExecutionContext()
  const response = await worker.fetch(request, { ...env, SANITY_UPLOAD_SECRET: secret } as typeof env, context)
  await waitOnExecutionContext(context)
  return response
}
