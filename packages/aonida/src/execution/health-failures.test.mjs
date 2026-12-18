import { expect, test, vi } from 'vite-plus/test'
import { OperationError } from '../errors.js'
import { checkReadiness, collectDiagnostics, createHealthHandler } from './health.js'

const unavailable = async () => {
  throw new Error('private provider details')
}
test('readiness distinguishes migration incompatibility from connection loss without exposing it to public probes', async () => {
  const read = vi
    .fn()
    .mockRejectedValue(new OperationError('DATABASE_MIGRATION_ERROR', 'private migration'))
  const database = { operations: { ping: unavailable }, localization: { read } }
  expect(await checkReadiness({ database })).toEqual({
    ready: false,
    reason: 'database-unavailable',
  })
  expect(read).not.toHaveBeenCalled()
  database.operations.ping = async () => {}
  expect(await checkReadiness({ database })).toEqual({
    ready: false,
    reason: 'schema-incompatible',
  })
  const handler = createHealthHandler(() => checkReadiness({ database }))
  for (const [path, status, result] of [
    ['live', 200, 'ok'],
    ['ready', 503, 'unavailable'],
    ['other', 404, 'not-found'],
  ]) {
    const response = await handler(new Request('https://example.test/health/' + path))
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ status: result })
  }
  expect(read).toHaveBeenCalledTimes(2)
  read.mockRejectedValueOnce(new Error('private provider details'))
  expect(await checkReadiness({ database })).toEqual({
    ready: false,
    reason: 'database-unavailable',
  })
})

test('independent storage probe failures preserve successful connectivity without exposing provider messages', async () => {
  const database = {
    operations: { ping: async () => {}, migrationStatus: unavailable },
    localization: { read: unavailable },
    jobs: { list: unavailable, workerStatus: unavailable },
    outbox: { status: unavailable },
    transaction: unavailable,
  }
  const report = await collectDiagnostics({
    database,
    registeredWorkflows: 1,
    referenceIndexes: unavailable,
  })
  expect(report).toMatchObject({
    database: 'available',
    schema: 'unavailable',
    worker: { state: 'unavailable' },
    outbox: { state: 'unavailable' },
  })
  for (const capability of ['references', 'queue', 'workflows', 'outbox'])
    expect(report.checks).toContainEqual(
      expect.objectContaining({ capability, status: 'unavailable', severity: 'error' }),
    )
  expect(JSON.stringify(report)).not.toContain('private provider details')
})
