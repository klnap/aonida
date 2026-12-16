import { expect, test } from 'vite-plus/test'
import { signSanityUploadTicket, verifySanityUploadReceipt } from 'aonida/media/upload-protocol'
import worker, { handleCloudflareUpload } from '../src/index.js'

const audience = 'https://worker.test/sanity-storage/upload'
const claimEndpoint =
  'https://cms.test/api/media/upload-intents/assets/doc_01ar8z5nr9rdqag8m75zcdr001/claim'
const secret = 'fixture transport signing key for offline tests'
const env = { SANITY_UPLOAD_SECRET: secret, SANITY_API_TOKEN: 'offline-provider' }
const bytes = new Uint8Array([1, 2, 3])
const claimed = () => Response.json({ status: 'claimed', protocolVersion: 1 }, { status: 201 })
const asset = {
  _id: 'file-abc123-pdf',
  assetId: 'abc123',
  _type: 'sanity.fileAsset',
  size: 3,
  url: 'https://cdn.sanity.io/files/project/test/abc123.pdf',
}

async function upload(fetcher, body = bytes, headers = {}, environment = env) {
  const issuedAt = Date.now()
  const { token } = await signSanityUploadTicket(
    {
      audience,
      claimEndpoint,
      collection: 'assets',
      dataset: 'test',
      expiresAt: issuedAt + 60000,
      filename: 'report.pdf',
      issuedAt,
      maxSize: 1024,
      mimeType: 'application/pdf',
      nonce: '0123456789abcdef',
      operation: 'create',
      projectId: 'project',
      size: 3,
      subject: 'user:fixture',
      version: 1,
    },
    secret,
  )
  const request = new Request(audience, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, ...headers },
    body,
  })
  const calls = []
  const response = await handleCloudflareUpload(request, environment, async (url, options) => {
    calls.push({ url: String(url), options })
    return fetcher(calls.length, options)
  })
  return { calls, response, token }
}

test('streamed file claim and provider credentials remain separate and the receipt binds the confirmed asset', async () => {
  let sent
  const { calls, response, token } = await upload(async (step, options) => {
    if (step === 1) return claimed()
    sent = new Uint8Array(await new Response(options.body).arrayBuffer())
    return Response.json({ document: asset })
  })
  expect(response.status).toBe(200)
  expect(sent).toEqual(bytes)
  expect(calls.map((c) => c.url)).toEqual([
    claimEndpoint,
    'https://project.api.sanity.io/v2026-01-01/assets/files/test?filename=report.pdf',
  ])
  expect(calls.map((c) => c.options.redirect)).toEqual(['manual', 'manual'])
  expect(calls.map((c) => c.options.headers.Authorization)).toEqual([
    'Bearer ' + token,
    'Bearer offline-provider',
  ])
  const { receipt } = await response.json()
  expect(await verifySanityUploadReceipt(receipt, secret, { audience })).toMatchObject({
    assetId: asset._id,
    dataset: 'test',
    filename: 'report.pdf',
    size: 3,
    nonce: '0123456789abcdef',
  })
})

test('bad configuration, missing credentials and ticket mismatches stop before the claim', async () => {
  for (const [headers, config, status] of [
    [{}, {}, 503],
    [{}, { ...env, SANITY_API_VERSION: 'bad' }, 503],
    [{ authorization: '' }, env, 401],
    [{ authorization: 'Bearer invalid' }, env, 401],
    [{ 'content-length': '4' }, env, 400],
  ]) {
    const { response, calls } = await upload(() => claimed(), bytes, headers, config)
    expect(response.status).toBe(status)
    expect(calls).toHaveLength(0)
  }
})

test('no forwarding after ambiguous, malformed, oversized or replayed claims', async () => {
  for (const [claim, status] of [
    [() => Promise.reject(new Error('private upstream detail')), 502],
    [() => new Response(null, { status: 409 }), 409],
    [() => Response.redirect('https://elsewhere.test'), 502],
    [() => Response.json({ status: 'claimed', protocolVersion: 2 }, { status: 201 }), 502],
    [() => new Response('x'.repeat(65537), { status: 201 }), 502],
    [() => Response.json([], { status: 201 }), 502],
  ]) {
    const { response, calls } = await upload(claim)
    expect(calls).toHaveLength(1)
    expect(response.status).toBe(status)
    expect(await response.text()).not.toMatch(/receipt|private upstream detail/)
  }
})

test('a provider cannot confirm a truncated, overlong or unread stream', async () => {
  for (const size of [2, 4]) {
    const { response, calls } = await upload(async (step, options) => {
      if (step === 1) return claimed()
      await new Response(options.body).arrayBuffer()
      return Response.json({ document: asset })
    }, new Uint8Array(size))
    expect(response.status).toBe(400)
    expect(calls[1].options.signal.aborted).toBe(true)
  }
  const { response } = await upload((step) =>
    step === 1 ? claimed() : Response.json({ document: asset }),
  )
  expect(response.status).toBe(400)
})

test('provider failures and mismatched identities never issue a receipt or retry', async () => {
  for (const result of [
    () => new Response('upstream detail', { status: 503 }),
    () => Promise.reject(new Error('upstream detail')),
    () => new Response(null),
    () => Response.json({}),
    ...[
      { size: 4 },
      { _type: 'sanity.imageAsset' },
      { assetId: 'abc' },
      { url: asset.url + '?query=1' },
      { url: asset.url.replace('/test/', '/other/') },
      { url: asset.url.replace('abc123.pdf', 'abc1234.pdf') },
      { url: 'invalid' },
    ].map((change) => () => Response.json({ document: { ...asset, ...change } })),
  ]) {
    const { response, calls } = await upload(async (step, options) => {
      if (step === 1) return claimed()
      await new Response(options.body).arrayBuffer()
      return result()
    })
    expect(response.status).toBe(502)
    expect(calls).toHaveLength(2)
    expect(await response.text()).not.toMatch(/receipt|upstream detail|offline-provider/)
  }
})

test('preflight permits only the upload method and expected headers', async () => {
  for (const [method, headers, status] of [
    ['POST', 'Authorization, Content-Type', 204],
    ['PUT', 'Authorization', 400],
    ['POST', 'X-Internal', 400],
  ]) {
    const response = await worker.fetch(
      new Request(audience, {
        method: 'OPTIONS',
        headers: {
          'access-control-request-method': method,
          'access-control-request-headers': headers,
        },
      }),
      {},
    )
    expect(response.status).toBe(status)
  }
  expect((await worker.fetch(new Request(audience), {})).status).toBe(400)
  expect((await worker.fetch(new Request(audience + '/other'), {})).status).toBe(404)
})
