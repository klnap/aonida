import { expect, test } from 'vite-plus/test'
import { createRequestInspector } from './request-inspector.js'

const firstRequest = 'request-1'
const secondRequest = 'request-2'
const span = (requestId: string, component: string, durationMs: number) =>
  ({
    level: 'debug',
    component,
    event: 'phase.finished',
    requestId,
    outcome: 'success',
    durationMs,
  }) as const

test('aggregates only observed safe spans and reports nested overlap without inventing database evidence', () => {
  let now = 10
  const inspector = createRequestInspector({
    development: true,
    sessionId: 'session-one',
    now: () => now,
  })
  inspector.record(span(firstRequest, 'content', 10))
  now = 20
  inspector.record(span(firstRequest, 'content-cache', 15))
  inspector.record({
    ...span(firstRequest, 'content', 5),
    message: 'private value',
    query: 'SELECT secret',
    payload: 'sentinel-payload',
    queryString: 'token=sentinel-query',
    filePath: '/private/sentinel-file',
  })
  inspector.record({ ...span(firstRequest, 'content', 5), requestId: '/tmp/private-file' })
  const [trace] = inspector.traces()
  expect(trace).toMatchObject({
    requestId: firstRequest,
    wallMs: 20,
    observedWorkMs: 20,
    overlapMs: 10,
    database: { status: 'unavailable', reason: 'query-observer-has-no-request-timing' },
    nPlusOne: { status: 'insufficient-evidence' },
  })
  expect(JSON.stringify(trace)).not.toContain('private')
  expect(JSON.stringify(trace)).not.toContain('sentinel')
  expect(trace?.spans[2]?.requestId).toBe(firstRequest)
  expect(JSON.stringify(trace)).not.toContain('SELECT')
  expect(trace?.spans).toHaveLength(3)
})

test('does not expose sensitive content passed as operation metadata', () => {
  const inspector = createRequestInspector({
    development: true,
    sessionId: 'session-one',
  })
  inspector.record({
    ...span(firstRequest, 'content', 5),
    operation: 'private-content-sentinel',
  })

  inspector.record({ ...span(firstRequest, 'content', 10), operation: 'findById' })
  const [trace] = inspector.traces()
  expect(trace?.spans).toHaveLength(2)
  expect(trace?.spans[0]).not.toHaveProperty('operation')
  expect(trace?.spans[1]?.operation).toBe('findById')
  expect(JSON.stringify(trace)).not.toContain('private-content-sentinel')
})

test('wall time includes the outer span when a nested span starts later', () => {
  let now = 30
  const inspector = createRequestInspector({
    development: true,
    sessionId: 'session-one',
    now: () => now,
  })

  inspector.record(span(firstRequest, 'inner', 10))
  now = 100
  inspector.record(span(firstRequest, 'outer', 100))

  expect(inspector.traces()[0]).toMatchObject({
    wallMs: 100,
    observedWorkMs: 100,
    overlapMs: 10,
  })
})

test('bounds traces to one development session and clears them when the session changes', () => {
  let now = 20
  const inspector = createRequestInspector({
    development: true,
    sessionId: 'session-one',
    capacity: 2,
    now: () => now++,
  })
  inspector.record(span(firstRequest, 'content', 1))
  inspector.record(span(secondRequest, 'content', 1))
  inspector.record(span(firstRequest, 'content-cache', 1))
  expect(inspector.stats()).toMatchObject({ enabled: true, spanCount: 2, dropped: 1 })
  expect(inspector.traces().map((trace) => trace.requestId)).toEqual([secondRequest, firstRequest])
  inspector.setSession('session-two')
  expect(inspector.stats()).toMatchObject({ enabled: true, spanCount: 0, dropped: 0 })
  expect(inspector.traces()).toEqual([])
})

test('isolates concurrent app instances and reports bounded sampling after session changes', () => {
  let firstNow = 10
  let secondNow = 20
  const first = createRequestInspector({
    development: true,
    sessionId: 'session-one',
    capacity: 1,
    now: () => firstNow++,
  })
  const second = createRequestInspector({
    development: true,
    sessionId: 'session-one',
    capacity: 1,
    now: () => secondNow++,
  })

  first.record({ ...span('request-1', 'content', 5), message: 'first-instance-secret' })
  second.record({ ...span('request-1', 'database', 7), query: 'second-instance-secret' })
  expect(first.traces()[0]?.spans.map(({ component }) => component)).toEqual(['content'])
  expect(second.traces()[0]?.spans.map(({ component }) => component)).toEqual(['database'])
  expect(JSON.stringify([...first.traces(), ...second.traces()])).not.toContain('secret')

  first.record(span('request-2', 'cache', 2))
  expect(first.stats()).toMatchObject({ spanCount: 1, dropped: 1 })
  expect(first.traces().map(({ requestId }) => requestId)).toEqual(['request-2'])
  expect(second.stats()).toMatchObject({ spanCount: 1, dropped: 0 })

  second.setSession('session-two')
  expect(second.stats()).toMatchObject({ enabled: true, spanCount: 0, dropped: 0 })
  expect(second.traces()).toEqual([])
  expect(first.traces().map(({ requestId }) => requestId)).toEqual(['request-2'])
})

test('disabled inspection records no events', () => {
  const inspector = createRequestInspector({ development: false, sessionId: 'session-one' })
  inspector.record(span(firstRequest, 'content', 10))
  expect(inspector.stats()).toMatchObject({ enabled: false, spanCount: 0, dropped: 0 })
  expect(inspector.traces()).toEqual([])
})
