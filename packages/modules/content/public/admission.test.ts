import { expect, test, vi } from 'vite-plus/test'
import { createContentAPI } from './index.js'
import { ContentError, CONTENT_QUERY_LIMITS } from './types.js'

function fixture(pause?: () => Promise<void>, trace?: import('aonida/logging').Logger) {
  const deadlines: number[] = []
  let resume!: () => void
  const held = new Promise<void>(resolve => { resume = resolve })
  const api = createContentAPI({ version: 1, models: [
    { id: 'products', idPrefix: 'products', singleton: false, publishing: false, contentPublic: true, localization: 'none', fields: [] },
  ] }, {
    async read({ deadline }) {
      deadlines.push(deadline)
      await (pause ? pause() : held)
      throw new ContentError(503, 'INTERNAL_ERROR', 'Fixture offline')
    },
  }, undefined, [], undefined, undefined, false, undefined, trace)
  const request = (signal?: AbortSignal) => api.query({ model: 'products', operation: 'count' }, signal ? { signal } : {})
    .catch((error: ContentError) => error.code)
  return { deadlines, resume, request }
}

test('one wave waits behind eight active reads and reuses slots even on database failure', async () => {
  vi.useFakeTimers()
  try {
    const { deadlines, resume, request } = fixture()
    const original = Date.now() + CONTENT_QUERY_LIMITS.executionMs
    const burst = Array.from({ length: 16 }, () => request())
    expect(deadlines).toHaveLength(8)
    expect(await request()).toBe('QUERY_LIMIT')
    vi.advanceTimersByTime(10)
    resume()
    expect(await Promise.all(burst)).toEqual(Array(16).fill('INTERNAL_ERROR'))
    expect(deadlines).toEqual(Array(16).fill(original))
    expect(vi.getTimerCount()).toBe(0)
    expect(await request()).toBe('INTERNAL_ERROR')
  } finally { vi.useRealTimers() }
})

test('queued cancellation and overload expiry free capacity without starting database work', async () => {
  vi.useFakeTimers()
  try {
    const admissions: unknown[] = []
    const { deadlines, resume, request } = fixture(undefined, entry => {
      if (entry.event === 'admission') admissions.push(entry.outcome)
      throw Error('unavailable sink')
    })
    const active = Array.from({ length: 8 }, () => request())
    const controller = new AbortController()
    const cancelled = request(controller.signal)
    controller.abort()
    expect(await cancelled).toBe('DATABASE_TIMEOUT')
    expect(vi.getTimerCount()).toBe(0)
    const excess = Array.from({ length: 8 }, () => request())
    expect(vi.getTimerCount()).toBe(8)
    vi.advanceTimersByTime(50)
    expect(await Promise.all(excess)).toEqual(Array(8).fill('QUERY_LIMIT'))
    expect(vi.getTimerCount()).toBe(0)
    expect(deadlines).toHaveLength(8)
    const next = request()
    resume()
    await Promise.all(active)
    expect(await next).toBe('INTERNAL_ERROR')
    expect(deadlines).toHaveLength(9)
    expect(admissions).toEqual([...Array(8).fill('immediate'), 'cancelled', ...Array(8).fill('overloaded'), 'queued'])
  } finally { vi.useRealTimers() }
})

test('a late slot cannot admit expired work even before the timer callback runs', async () => {
  vi.useFakeTimers()
  try {
    const { deadlines, resume, request } = fixture()
    const active = Array.from({ length: 8 }, () => request())
    const late = request()
    vi.setSystemTime(Date.now() + CONTENT_QUERY_LIMITS.executionMs)
    resume()
    await Promise.all(active)
    expect(await late).toBe('DATABASE_TIMEOUT')
    expect(deadlines).toHaveLength(8)
    expect(vi.getTimerCount()).toBe(0)
    expect(await request()).toBe('INTERNAL_ERROR')
  } finally { vi.useRealTimers() }
})

test('saturation cannot continually refill the waiting wave', async () => {
  const finishes: (() => void)[] = []
  const { request } = fixture(() => new Promise<void>(resolve => { finishes.push(resolve) }))
  vi.useFakeTimers()
  try {
    const active = Array.from({ length: 8 }, () => request())
    const wave = Array.from({ length: 8 }, () => request())
    finishes.shift()!()
    await active[0]
    const excess = request()
    expect(vi.getTimerCount()).toBe(7)
    expect(await excess).toBe('QUERY_LIMIT')
    for (const finish of finishes.splice(0)) finish()
    await Promise.all(active)
    for (const finish of finishes.splice(0)) finish()
    await Promise.all(wave)
    expect(finishes).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})
