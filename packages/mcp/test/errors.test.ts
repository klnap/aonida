import { expect, test } from 'vite-plus/test'
import { request } from '../src/management-client.js'

const target = new URL('http://127.0.0.1:4173')

test('cancellation before and after dispatch has different mutation semantics', async () => {
  const controller = new AbortController()
  let calls = 0
  const send = () => request(target, 'PATCH', '/test', {}, controller.signal, async () => {
    calls++
    controller.abort()
    throw new Error('private')
  })
  await expect(send()).rejects.toMatchObject({ code: 'CANCELLED', outcome: 'unknown' })
  await expect(send()).rejects.toMatchObject({ code: 'CANCELLED', outcome: 'not_started' })
  expect(calls).toBe(1)
})

test('drops upstream error text and preserves bounded conflict evidence', async () => {
  const error = { code: 'CONCURRENCY_CONFLICT', message: 'private', requestId: 'request-1' }
  await expect(request(target, 'POST', '/test', {}, undefined, async () => Response.json({ error }, { status: 409 })))
    .rejects.toMatchObject({ code: error.code, outcome: 'rejected', message: 'Management request failed (HTTP 409).', details: { requestId: 'request-1' } })
  await expect(request(target, 'POST', '/test', {}, undefined, async () => Response.json(null)))
    .rejects.toMatchObject({ code: 'INVALID_RESPONSE', outcome: 'unknown' })
})

test('does not present a rejected or incompatible Management receipt as a successful write', async () => {
  for (const body of [[], { error: { code: 'FAILED' } }, { contractVersion: 2 }]) {
    await expect(request(target, 'POST', '/test', {}, undefined, async () => Response.json(body)))
      .rejects.toMatchObject({ code: 'INVALID_RESPONSE', outcome: 'unknown' })
  }
})
