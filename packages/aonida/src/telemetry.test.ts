import { expect, test } from 'vite-plus/test'
import { createTelemetry } from './telemetry.js'

const attempt = { level: 'info', component: 'jobs', event: 'attempt.finished', outcome: 'completed', durationMs: 42 } as const

test('a stalled exporter has a bounded queue and cannot hold shutdown or another app', async () => {
  const wait = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  const stalled = createTelemetry((_entry, abort) => { signal = abort; return wait.promise })
  const healthy = createTelemetry(() => {})
  for (let i = 0; i < 200; i++) stalled.record({ ...attempt, executionId: crypto.randomUUID(), user: String(i) })
  healthy.record(attempt)
  await healthy.close()
  expect(healthy.stats()).toMatchObject({ delivered: 1, dropped: 0 })
  expect(stalled.stats()).toMatchObject({ dropped: 72, outstanding: 128,
    jobs: { completed: 200 }, attemptDurationMs: { le10: 0, le100: 200, le1000: 200, total: 200 } })
  await Promise.all([stalled.close(), stalled.close()])
  expect(signal?.aborted).toBe(true)
  wait.resolve()
  await wait.promise
  expect(stalled.stats()).toMatchObject({ dropped: 200, delivered: 0, outstanding: 0 })
}, 3000)

test('failed exports are counted once and do not block later sanitized records', async () => {
  const lines: string[] = []
  const telemetry = createTelemetry(entry => {
    lines.push(JSON.stringify(entry))
    if (lines.length === 1) throw Error('private')
    if (lines.length === 2) return Promise.reject(Error('private'))
  })
  telemetry.record({ ...attempt, outcome: 'failed', retryClass: 'scheduled', message: 'private' })
  telemetry.record({ ...attempt, detail: 'private' })
  telemetry.record(attempt)
  await telemetry.close()
  expect(lines).toHaveLength(3)
  expect(lines.join('')).not.toContain('private')
  expect(telemetry.stats()).toMatchObject({ delivered: 1, dropped: 2, jobs: { completed: 2, failed: 1, retries: 1 } })
})

test('app shutdown drains operational records even when the synchronous logger throws', async () => {
  const { createAppServices } = await import('./application/app-services.js')
  const events: string[] = []
  const services = await createAppServices({ models: [], logger() { throw Error('private') },
    telemetry(entry) { events.push(entry.event) } })
  try {
    services.logger({ ...attempt, message: 'private' })
    expect((await services.diagnostics()).telemetry?.jobs.completed).toBe(1)
  } finally { await services.close() }
  expect(events).toEqual(['started', 'attempt.finished', 'stopped'])
})
