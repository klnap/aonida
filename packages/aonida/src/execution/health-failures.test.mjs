import { referenceIndexProbe } from '../application/app-services.js'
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

test('reference readiness distinguishes an unused index, missing adapter and model requiring repair', async () => {
  const creator = { id: 'creator', fields: [] }
  const exhibit = { id: 'exhibit', fields: [{ type: 'relationship', name: 'artist', relationTo: 'creator' }] }
  const schema = { models: [creator, exhibit] }
  const referenceIndexReady = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const database = { documents: { integrity: { referenceIndexReady } } }
  const inspect = async referenceIndexes => (await collectDiagnostics({ database, referenceIndexes }))
    .checks.find(check => check.capability === 'references')
  expect(await inspect(undefined)).toMatchObject({ status: 'unknown' })
  expect(await inspect(referenceIndexProbe({ models: [creator] }, database))).toMatchObject({ status: 'disabled' })
  expect(await inspect(referenceIndexProbe(schema, { documents: {} }))).toMatchObject({
    status: 'unavailable',
    remediation: 'Check the database adapter’s reference-index support and connectivity, then rerun Doctor.',
  })
  const probe = referenceIndexProbe(schema, database)
  expect(await inspect(probe)).toMatchObject({ status: 'degraded', remediation: expect.stringContaining('references:reindex exhibit') })
  const recovered = await inspect(probe)
  expect(recovered).toMatchObject({ status: 'healthy' })
  expect(recovered).not.toHaveProperty('remediation')
  expect(referenceIndexReady).toHaveBeenCalledTimes(2)
  expect(referenceIndexReady).toHaveBeenCalledWith('exhibit', expect.any(String))
})

test('search requires a ready marker even with zero pending sources and isolates failed probes', async () => {
  const inspect = async (searchStatus, searchRequested = true) => {
    const database = { operations: { ping: async () => {}, searchStatus } }
    const report = await collectDiagnostics({ database, searchRequested })
    expect(report.database).toBe('available')
    return report.checks.find(check => check.capability === 'search')
  }
  expect(await inspect(async () => null, false)).toMatchObject({ status: 'disabled' })
  expect(await inspect(async () => ({ prepared: true, ready: false, pending: 0 }))).toMatchObject({ status: 'degraded' })
  const failed = await inspect(unavailable)
  expect(failed.status).toBe('unavailable')
  expect(JSON.stringify(failed)).not.toContain('private provider details')
})

test('a stalled search probe preserves reference evidence and the next read recovers without writes', async () => {
  const searchStatus = vi.fn()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce({ prepared: true, ready: false, pending: 0, model: 'article' })
    .mockResolvedValueOnce({ prepared: true, ready: true, pending: 0 })
  const transaction = vi.fn()
  const dependencies = {
    database: { operations: { ping: async () => {}, searchStatus }, transaction },
    searchRequested: true,
    referenceIndexes: async () => ({ status: 'healthy' }),
  }
  vi.useFakeTimers()
  try {
    const stalled = collectDiagnostics(dependencies)
    await vi.runAllTimersAsync()
    const report = await stalled
    expect(report.database).toBe('available')
    expect(report.checks).toContainEqual(expect.objectContaining({
      capability: 'references', status: 'healthy',
    }))
    expect(report.checks).toContainEqual(expect.objectContaining({
      capability: 'search', status: 'unavailable', severity: 'error',
    }))
    const incomplete = await collectDiagnostics(dependencies)
    expect(incomplete.checks).toContainEqual(expect.objectContaining({
      capability: 'search', status: 'degraded', message: expect.stringContaining('article'),
      remediation: expect.stringContaining('search:status'),
    }))
    const recovered = await collectDiagnostics(dependencies)
    expect(recovered.checks).toContainEqual(expect.objectContaining({
      capability: 'search', status: 'healthy',
    }))
    expect(searchStatus.mock.calls).toEqual([[true], [true], [true]])
    expect(transaction).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

test('a stalled reference probe preserves search readiness and recovers after index repair', async () => {
  const creator = { id: 'creator', fields: [] }
  const exhibit = { id: 'exhibit', fields: [{ type: 'relationship', name: 'artist', relationTo: 'creator' }] }
  const referenceIndexReady = vi.fn()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true)
  const searchStatus = vi.fn().mockResolvedValue({ prepared: true, ready: true, pending: 0 })
  const transaction = vi.fn()
  const database = { operations: { ping: async () => {}, searchStatus }, documents: { integrity: { referenceIndexReady } }, transaction }
  const dependencies = { database, searchRequested: true, referenceIndexes: referenceIndexProbe({ models: [creator, exhibit] }, database) }
  vi.useFakeTimers()
  try {
    const stalled = collectDiagnostics(dependencies)
    await vi.runAllTimersAsync()
    const report = await stalled
    expect(report.database).toBe('available')
    expect(report.checks).toContainEqual(expect.objectContaining({ capability: 'search', status: 'healthy' }))
    expect(report.checks).toContainEqual(expect.objectContaining({ capability: 'references', status: 'unavailable', severity: 'error' }))

    const incomplete = await collectDiagnostics(dependencies)
    expect(incomplete.checks).toContainEqual(expect.objectContaining({
      capability: 'references', status: 'degraded', remediation: expect.stringContaining('references:reindex exhibit'),
    }))
    const recovered = await collectDiagnostics(dependencies)
    expect(recovered.checks).toContainEqual(expect.objectContaining({ capability: 'references', status: 'healthy' }))
    expect(searchStatus.mock.calls).toEqual([[true], [true], [true]])
    expect(referenceIndexReady).toHaveBeenCalledTimes(3)
    expect(transaction).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})
