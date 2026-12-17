import { expect, test, vi } from 'vite-plus/test'
import { defineJob } from './jobs.js'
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
