import { expect, test, vi } from 'vite-plus/test'
import { Job } from './jobs.js'
import { createJobsAPI, createJobTransactionAPI } from './jobs-runtime.js'

const name = 'reports.issue'
function runtime({
  manualRetry,
  status = 'failed',
  attempts = 1,
  registered = true,
  missing = false,
  lost = false,
} = {}) {
  const record = {
    id: 'execution',
    name,
    status,
    attempts,
    input: { private: true },
    scheduledAt: '2026-01-01T00:00:00.000Z',
  }
  const job = Job({
    name,
    input: { parse: (x) => x },
    ...(manualRetry === undefined ? {} : { manualRetry }),
    async run() {
      return null
    },
  })
  const store = {
    requestCancel: vi.fn(async () => false),
    get: async () => (missing ? null : record),
    list: vi.fn(async ({ pagination }) => ({ rows: [record], pagination: pagination.mode === 'off' ? false : pagination.mode === 'cursor'
      ? { mode: 'cursor', limit: pagination.limit, ...(pagination.total ? { total: { items: 1 } } : {}), nav: { has: { prev: false, next: false }, cursors: { prev: null, next: null } } }
      : { mode: 'page', page: pagination.page, limit: pagination.limit, range: { from: 1, to: 1 }, ...(pagination.total ? { total: { items: 1, pages: 1 } } : {}), nav: { has: { prev: false, next: false }, pages: { prev: null, next: null } } } })),
    attempts: async () => [{ attempt: 1, status: 'failed' }],
    retry: vi.fn(async () => (lost ? null : { ...record, status: 'queued' })),
    createSchedule: vi.fn(async (input) => ({ id: input.id, nextRunAt: input.nextRunAt })),
    updateSchedule: vi.fn(async () => true),
    listSchedules: async () => [
      { id: 'weekly', name, timeZone: 'UTC', recurrence: { kind: 'calendar', cron: '0 9 * * 1' } },
    ],
  }
  const api = createJobsAPI(
    registered ? [job] : [],
    { jobs: store },
    new AbortController().signal,
    vi.fn(),
    (_, __, execute) => execute(),
  )
  return { api, store }
}

test.each([
  ['default policy', {}, true],
  ['last allowed attempt', { manualRetry: true, attempts: 99 }, true],
  ['attempt ceiling', { attempts: 100 }, false],
  ['above the ceiling', { attempts: 101 }, false],
  ['manual retry disabled', { manualRetry: false }, false],
  ['missing definition', { registered: false }, false],
  ...['queued', 'running', 'cancelled', 'succeeded'].map((status) => [status, { status }, false]),
])('history, detail and execution agree on manual retry for %s', async (_, options, allowed) => {
  const { api, store } = runtime(options)
  const { results: [summary] } = await api.list()
  const detail = await api.get('execution')
  expect(summary.retryAvailable).toBe(allowed)
  expect(detail).toEqual({ ...summary, attemptHistory: [{ attempt: 1, status: 'failed' }] })
  expect(detail).not.toHaveProperty('input')
  if (allowed) {
    expect(await api.retry('execution')).toMatchObject({
      status: 'queued',
      retryAvailable: false,
      attempts: options.attempts ?? 1,
    })
    expect(store.retry).toHaveBeenCalledExactlyOnceWith('execution', options.attempts ?? 1)
  } else {
    await expect(api.retry('execution')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(store.retry).not.toHaveBeenCalled()
  }
})

test('missing history and a lost atomic retry are both refused without fabricating a queued job', async () => {
  for (const missing of [true, false]) {
    const { api, store } = runtime({ missing, lost: true })
    await expect(api.retry('execution')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(store.retry).toHaveBeenCalledTimes(missing ? 0 : 1)
  }
})

test('history rejects invalid pagination before querying and forwards the normalized plan and status', async () => {
  const { api, store } = runtime()
  for (const limit of [0, -1, 1.5, NaN, 101])
    await expect(api.list({ pagination: { limit } })).rejects.toMatchObject({ code: 'INVALID_PAGINATION' })
  expect(store.list).not.toHaveBeenCalled()
  for (const limit of [1, 100]) {
    const query = { pagination: { mode: 'page', limit, page: 2, total: true }, status: 'failed' }
    await api.list(query)
    expect(store.list).toHaveBeenLastCalledWith({ pagination: { mode: 'page', limit, page: 2, offset: limit, total: true }, status: 'failed' })
  }
  await api.list()
  expect(store.list).toHaveBeenLastCalledWith({ pagination: { mode: 'page', page: 1, offset: 0, limit: 20, total: false } })
})

test('history returns canonical page, cursor, and disabled pagination envelopes', async () => {
  const { api, store } = runtime()
  const page = await api.list({ pagination: { page: 1, limit: 1, total: true } })
  expect(page).toMatchObject({ results: [{ id: 'execution' }], pagination: { mode: 'page', total: { items: 1, pages: 1 } } })
  const cursor = await api.list({ pagination: { mode: 'cursor', limit: 5 } })
  expect(cursor).toMatchObject({ results: [{ id: 'execution' }], pagination: { mode: 'cursor', nav: { has: { next: false } } } })
  const unpaginated = await api.list({ pagination: false })
  expect(unpaginated).toEqual({ results: [expect.objectContaining({ id: 'execution' })], pagination: false })
  expect(store.list).toHaveBeenLastCalledWith({ pagination: { mode: 'off', page: 1, offset: 0, limit: 1000, total: false } })
})

test('invalid schedule changes fail before storage and cannot replace a known recurrence', async () => {
  const { api, store } = runtime()
  for (const input of [
    { everyMs: 999 },
    { everyMs: 31536000001 },
    { everyMs: 1000.5 },
    { cron: '  ' },
    { cron: 'bad' },
    { everyMs: 1000, cron: '* * * * *' },
    { timeZone: 'Invalid/Zone' },
  ]) {
    await expect(api.updateSchedule('weekly', input)).rejects.toThrow()
    await expect(api.createSchedule({ name, input: {}, ...input })).rejects.toThrow()
  }
  expect(store.updateSchedule).not.toHaveBeenCalled()
  expect(store.createSchedule).not.toHaveBeenCalled()
})

test('interval boundaries and calendar zone edits derive the next execution from the same clock', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-03-28T12:00:00Z'))
    const { api, store } = runtime()
    for (const [everyMs, expected] of [
      [1000, '2026-03-28T12:00:01.000Z'],
      [31536000000, '2027-03-28T12:00:00.000Z'],
    ]) {
      const result = await api.createSchedule({ name, input: {}, everyMs })
      expect(result).toMatchObject({
        active: true,
        nextRunAt: expected,
        recurrence: { kind: 'interval', everyMs },
      })
    }
    expect(await api.updateSchedule('weekly', { timeZone: 'Europe/Warsaw' })).toBe(true)
    expect(store.updateSchedule).toHaveBeenCalledWith('weekly', {
      timeZone: 'Europe/Warsaw',
      nextRunAt: '2026-03-30T07:00:00.000Z',
      recurrence: { kind: 'calendar', cron: '0 9 * * 1' },
      maxAttempts: 3,
    })
  } finally {
    vi.useRealTimers()
  }
})

test('cancellation reports a lost state transition without manufacturing success', async () => {
  const { api, store } = runtime()
  expect(await api.cancel('finished')).toBe(false)
  expect(store.requestCancel).toHaveBeenCalledExactlyOnceWith('finished')
})

test('calendar edits persist a trimmed expression and preserve explicit overlap policy', async () => {
  const { api, store } = runtime()
  await api.updateSchedule('weekly', { cron: '  0 9 * * 2  ', overlap: 'allow' })
  expect(store.updateSchedule).toHaveBeenCalledWith(
    'weekly',
    expect.objectContaining({
      recurrence: { kind: 'calendar', cron: '0 9 * * 2' },
      overlap: 'allow',
    }),
  )
})

test('retry refusal distinguishes policy restrictions from a lost transition', async () => {
  await expect(runtime({ manualRetry: false }).api.retry('execution')).rejects.toThrow(
    /cannot be retried/,
  )
  await expect(runtime({ lost: true }).api.retry('execution')).rejects.toThrow(/Only failed jobs/)
  await expect(runtime().api.list({ pagination: { limit: 0 } })).rejects.toMatchObject({ code: 'INVALID_PAGINATION' })
})

test('ordinary and transactional enqueue validate the same bounded priority before writing', async () => {
  const definition = Job({ name: 'test.priority', input: { parse: () => null }, async run() { return null } })
  const enqueue = vi.fn(async (row) => ({
    ...row, status: 'queued', attempts: 0, attemptsInBudget: 0,
  }))
  const database = { jobs: { enqueue } }
  const jobs = createJobsAPI([definition], database, new AbortController().signal, () => {}, async (_record, _actor, run) => run())
  const transaction = createJobTransactionAPI([definition], { enqueue })
  for (const api of [jobs, transaction]) {
    for (const priority of [-1, 0.1, 11, NaN]) {
      await expect(api.enqueue(definition.name, null, { priority })).rejects.toThrow('priority')
    }
    expect(await api.enqueue(definition.name, null)).toMatchObject({ priority: 0 })
    expect(await api.enqueue(definition.name, null, { priority: 10 })).toMatchObject({ priority: 10 })
  }
  expect(enqueue.mock.calls.map(([row]) => row.priority)).toEqual([0, 10, 0, 10])
})
