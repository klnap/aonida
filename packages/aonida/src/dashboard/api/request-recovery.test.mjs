import { expect, test } from 'vite-plus/test'
import { DashboardClient } from './client.js'

function delayed(status = 200) {
  const reading = Promise.withResolvers()
  const body = new ReadableStream(
    {
      pull(controller) {
        reading.resolve(controller)
      },
    },
    { highWaterMark: 0 },
  )
  const client = new DashboardClient(
    '/api/admin',
    async () => new Response(body, { status, headers: { 'x-request-id': 'trace-1' } }),
  )
  return { client, reading: reading.promise }
}

for (const [kind, request, result, status] of [
  [
    'directory',
    (client, signal) => client.lookupActiveIdentities('posts', 'author', 'Ada', signal),
    { contractVersion: 1, users: [{ id: 'a', name: 'Ada' }] },
    200,
  ],
  ['settings', (client, signal) => client.getSchedulingSettings(signal), null, 200],
  [
    'artifact',
    (client, signal) => client.downloadContentTransferJob('job', signal),
    'private',
    200,
  ],
  [
    'artifact failure',
    (client, signal) => client.downloadContentTransferJob('job', signal),
    { error: { code: 'MISSING', message: 'Gone' } },
    404,
  ],
]) {
  test('cancellation wins during body consumption for ' + kind, async () => {
    const { client, reading } = delayed(status)
    const control = new AbortController()
    const pending = request(client, control.signal)
    const stream = await reading
    control.abort()
    if (result === null) stream.error(control.signal.reason)
    else {
      stream.enqueue(new TextEncoder().encode(JSON.stringify(result)))
      stream.close()
    }
    await expect(pending).rejects.toBe(control.signal.reason)
  })
}

test('interrupted write confirmation keeps the request trace and requires reconciliation', async () => {
  const { client, reading } = delayed()
  const pending = client.updateSchedulingSettings('UTC')
  const stream = await reading
  stream.error(new Error('interrupted'))
  await expect(pending).rejects.toMatchObject({
    code: 'INVALID_RESPONSE',
    outcome: 'unknown',
    requestId: 'trace-1',
  })
})

test('cancelled downloads do not initiate an export request', async () => {
  let requests = 0
  const client = new DashboardClient('/api/admin', async () => {
    requests++
    return new Response()
  })
  const control = new AbortController()
  control.abort()
  await expect(client.downloadContentTransferJob('job', control.signal)).rejects.toBe(
    control.signal.reason,
  )
  expect(requests).toBe(0)
})

for (const [status, outcome, expected] of [
  [503, 'committed', 'committed'],
  [500, 'rolled_back', 'rolled_back'],
  [408, undefined, 'unknown'],
  [502, 'unrecognized', 'unknown'],
  [409, 'not_started', 'not_started'],
]) {
  test('write recovery uses ' + expected + ' for ' + status, async () => {
    const client = new DashboardClient('/api/admin', async () =>
      Response.json(
        { error: { code: 'FAILED', message: 'Save failed', outcome } },
        { status, headers: { 'x-request-id': 'trace-2' } },
      ),
    )
    await expect(client.updateSchedulingSettings('UTC')).rejects.toMatchObject({
      status,
      code: 'FAILED',
      requestId: 'trace-2',
      outcome: expected,
    })
  })
}
