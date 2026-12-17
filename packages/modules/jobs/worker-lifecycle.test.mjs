import { expect, test, vi } from 'vite-plus/test'
import { defineJob, JobError } from './jobs.js'
import { createJobsAPI } from './jobs-runtime.js'

const record = {
  id: 'execution',
  name: 'test.worker',
  input: null,
  attempts: 1,
  attemptsInBudget: 1,
  maxAttempts: 3,
}

function worker(run, overrides = {}) {
  const shutdown = new AbortController()
  const job = defineJob({ name: record.name, input: { parse: () => null }, run })
  const store = {
    processSchedules: async () => 0,
    pruneExecutions: async () => 0,
    claim: vi.fn(async () => [record]),
    fail: vi.fn(async () => true),
    complete: vi.fn(async () => true),
    ...overrides,
  }
  const jobs = createJobsAPI([job], { jobs: store }, shutdown.signal, vi.fn(), (_, __, execute) =>
    execute(),
  )
  return { jobs, store, shutdown }
}

test('drain waits for a pending claim to surrender ownership before the database closes', async () => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const order = []
  const run = vi.fn()
  const { jobs, shutdown, store } = worker(run, {
    claim: vi.fn(async () => {
      started.resolve()
      await release.promise
      return [record]
    }),
    fail: vi.fn(async () => {
      order.push('released')
      return true
    }),
  })
  const batch = jobs.processBatch()
  await started.promise
  shutdown.abort()
  const closing = jobs.drain().then(() => order.push('closed'))
  expect(await jobs.processBatch()).toMatchObject({ claimed: 0 })
  release.resolve()
  expect(await batch).toMatchObject({ claimed: 1, failed: 1 })
  await closing
  expect(order).toEqual(['released', 'closed'])
  expect(run).not.toHaveBeenCalled()
  expect(store.claim).toHaveBeenCalledTimes(1)
  expect(store.fail).toHaveBeenCalledWith(
    expect.objectContaining({ code: 'SHUTDOWN', retryAt: expect.any(String) }),
  )
})

test('drain bounds waiting without cancelling the handler or dropping a later drain', async () => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const { jobs, store } = worker(async () => {
    started.resolve()
    await release.promise
    return 'done'
  })
  vi.useFakeTimers()
  try {
    const batch = jobs.processBatch()
    await started.promise
    for (const invalid of [-1, 0.5, 30001])
      await expect(jobs.drain(invalid)).rejects.toThrow(RangeError)
    await jobs.drain(0)
    const timedOut = vi.fn()
    const first = jobs.drain(50).then(timedOut)
    const second = jobs.drain(30000).then(() => expect(store.complete).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(49)
    expect(timedOut).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await first
    expect(store.complete).not.toHaveBeenCalled()
    release.resolve()
    await second
    expect(await batch).toMatchObject({ completed: 1 })
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    release.resolve()
    vi.useRealTimers()
  }
})

test.each([
  [1, 1, 1000],
  [4, 4, 8000],
  [9, 9, 256000],
  [10, 10, undefined],
  [98, 1, 1000],
  [100, 1, undefined],
])(
  'attempt %i with budget usage %i respects retry limits and isolates partial results',
  async (attempts, attemptsInBudget, delay) => {
    const claimed = { ...record, attempts, attemptsInBudget, maxAttempts: 10 }
    const { jobs, store } = worker(
      async () => {
        throw new JobError('retry\u0000 requested', {
          retryable: true,
          code: 'DEFERRED',
          result: { rows: 4 },
        })
      },
      { claim: async () => [claimed] },
    )
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-03-01T00:00:00Z'))
      expect(await jobs.processBatch()).toMatchObject({ failed: 1 })
      const [failure] = store.fail.mock.calls[0]
      expect(failure).toMatchObject({ code: 'DEFERRED', message: 'retry requested' })
      if (delay === undefined) {
        expect(failure).not.toHaveProperty('retryAt')
        expect(failure.result).toEqual({ rows: 4 })
      } else {
        expect(Date.parse(failure.retryAt) - Date.now()).toBe(delay)
        expect(failure).not.toHaveProperty('result')
      }
      expect(store.complete).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  },
)

test('lost ownership aborts the handler after a transient heartbeat failure and fences late writes', async () => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const heartbeat = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ owned: false })
  const { jobs, store } = worker(
    async ({ ctx }) => {
      started.resolve(ctx)
      await finish.promise
      return 'late'
    },
    { heartbeat, progress: vi.fn() },
  )
  vi.useFakeTimers()
  try {
    const batch = jobs.processBatch({ leaseMs: 6000 })
    const ctx = await started.promise
    await vi.advanceTimersByTimeAsync(2000)
    expect(ctx.signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(2000)
    expect(ctx.signal.aborted).toBe(true)
    await expect(ctx.reportProgress({ percent: 100 })).rejects.toBe(ctx.signal.reason)
    finish.resolve()
    expect(await batch).toMatchObject({ completed: 0, failed: 0, leaseLost: 1 })
    expect(store.progress).not.toHaveBeenCalled()
    expect(store.complete).not.toHaveBeenCalled()
    expect(store.fail).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    finish.resolve()
    vi.useRealTimers()
  }
})

test('missing definitions fail only owned executions and never dispatch a different handler', async () => {
  const run = vi.fn()
  const { jobs, store } = worker(run, {
    claim: async () => ['owned', 'lost'].map((id) => ({ ...record, id, name: 'removed.handler' })),
    fail: vi.fn(async ({ id }) => id === 'owned'),
  })
  expect(await jobs.processBatch()).toMatchObject({ claimed: 2, failed: 1, leaseLost: 1 })
  expect(run).not.toHaveBeenCalled()
  expect(store.fail.mock.calls.map(([failure]) => failure.code)).toEqual([
    'DEFINITION_MISSING',
    'DEFINITION_MISSING',
  ])
  expect(store.complete).not.toHaveBeenCalled()
})

test('failure to persist a retry propagates after the other claimed handler settles', async () => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const unavailable = new Error('transaction rolled back')
  const { jobs, store } = worker(
    async ({ ctx }) => {
      if (ctx.executionId === 'retry') throw new JobError('busy', { retryable: true })
      await finish.promise
      return 'saved'
    },
    {
      claim: async () => ['retry', 'independent'].map((id) => ({ ...record, id })),
      fail: vi.fn(async () => {
        started.resolve()
        throw unavailable
      }),
    },
  )
  const settled = vi.fn()
  const result = jobs.processBatch().catch(settled)
  await started.promise
  expect(settled).not.toHaveBeenCalled()
  finish.resolve()
  await result
  expect(settled).toHaveBeenCalledWith(unavailable)
  expect(store.fail).toHaveBeenCalledTimes(1)
  expect(store.complete).toHaveBeenCalledTimes(1)
  expect(store.complete).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'independent', result: 'saved' }),
  )
})

test('rejected user dispatch and incomplete persisted identities cannot execute as system', async () => {
  const run = vi.fn()
  const { jobs, store } = worker(run, {
    enqueue: vi.fn(),
    claim: async () => [
      { ...record, id: 'missing', actorType: 'user' },
      { ...record, id: 'unauthorized', actorType: 'user', actorId: 'editor' },
    ],
  })
  await expect(
    jobs.enqueue(record.name, null, { actor: { type: 'user', id: 'editor' } }),
  ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
  expect(store.enqueue).not.toHaveBeenCalled()
  expect(await jobs.processBatch()).toMatchObject({ failed: 2, completed: 0 })
  expect(store.fail.mock.calls.map(([failure]) => [failure.id, failure.code]).sort()).toEqual([
    ['missing', 'RECORD_ACCESS_DENIED'],
    ['unauthorized', 'INVALID_OPERATION'],
  ])
  expect(run).not.toHaveBeenCalled()
})

test.each([
  [
    'circular',
    () => {
      const result = {}
      result.self = result
      return result
    },
  ],
  ['oversized UTF-8', () => 'ą'.repeat(16384)],
  ['bigint', () => 1n],
])(
  '%s results fail without returning sensitive serializer details or retrying',
  async (_, result) => {
    const { jobs, store } = worker(async () => result())
    expect(await jobs.processBatch()).toMatchObject({ failed: 1 })
    expect(store.complete).not.toHaveBeenCalled()
    const [failure] = store.fail.mock.calls[0]
    expect(failure).toMatchObject({
      code: 'JOB_FAILED',
      message: 'The job handler failed. Detailed error text was omitted.',
    })
    expect(failure).not.toHaveProperty('retryAt')
    expect(failure).not.toHaveProperty('result')
  },
)
