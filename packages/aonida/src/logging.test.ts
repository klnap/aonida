import { createOperationId } from './models/identity.js'
import { expect, test } from 'vite-plus/test'
import { jsonLogger, operationalLogger, type LogEntry } from './logging.js'

test('structured logging drops sensitive keys, getters and circular objects', () => {
  const lines: string[] = []
  const entry = { level: 'error' as const, component: 'example', event: 'failed', requestId: 'request-1',
    apiKey: 'secret', get detail(): string { throw new Error('secret') } }
  Object.assign(entry, { circular: entry })
  jsonLogger(line => lines.push(line))(entry)
  expect(JSON.parse(lines[0]!)).toEqual({ level: 'error', component: 'example', event: 'failed', requestId: 'request-1', time: expect.any(String) })
})

test('operational sinks receive only bounded fields without invoking getters or forwarding errors', () => {
  const captured: LogEntry[] = []
  const lines: string[] = []
  let reads = 0
  const safe = { level: 'warn' as const, component: 'jobs', event: 'attempt.failed', attempt: 2,
    correlationId: crypto.randomUUID(), code: 'PROVIDER_TIMEOUT' }
  const input = { ...safe, message: 'Bearer marker', detail: 'postgres://user:marker@example.test',
    sql: 'select marker', otp: '123456', document: 'private marker', requestId: 'Bearer marker',
    get durationMs() { reads++; return 10 } }
  Object.assign(input, { cause: new Error('marker'), bytes: new Uint8Array([1, 2]), circular: input })
  operationalLogger(entry => captured.push(entry))(input)
  jsonLogger(line => lines.push(line))(input)
  expect(reads).toBe(0)
  expect(captured).toEqual([safe])
  expect(JSON.parse(lines[0]!)).toEqual({ ...safe, time: expect.any(String) })
})

test('sink failures do not replace the business result or the original exception', () => {
  const log = operationalLogger(() => { throw Error('sink failed') })
  const original = Error('operation failed')
  function run(fail: boolean) {
    try {
      if (fail) throw original
      return 42
    } finally { log({ level: 'info', component: 'runtime', event: 'finished' }) }
  }
  expect(run(false)).toBe(42)
  expect(() => run(true)).toThrow(original)
})

test('each app attaches only its current operation reference to accepted work', () => {
  const events: LogEntry[] = []
  const first = createOperationId(), second = createOperationId()
  const a = operationalLogger(entry => events.push(entry), () => first)
  const b = operationalLogger(entry => events.push(entry), () => second)
  const accepted = { level: 'info' as const, component: 'jobs', event: 'enqueued', executionId: crypto.randomUUID() }
  a(accepted)
  b(accepted)
  expect(events).toEqual([{ ...accepted, correlationId: first }, { ...accepted, correlationId: second }])
})
