import { expect, test, vi } from 'vite-plus/test'
import { bindAutosaveSession, advanceOptionRequest, isCurrentOptionRequest, saveObservations, autosaveInterval, refreshCommittedLocale, scheduleAutosave } from './autosave.js'

test('dependent option results become stale when an array row moves at the same field path', () => {
  const first = advanceOptionRequest({ key: '', fieldPath: '', generation: 0 }, '["en",["same"]]', 'items.0.choice', 'itm_00000000000000000000000000')
  const moved = advanceOptionRequest(first, '["en",["same"]]', 'items.0.choice', 'itm_00000000000000000000000001')
  expect(moved.generation).toBe(first.generation + 1)
  expect(isCurrentOptionRequest(moved, first.generation, 'items.0.choice', 'itm_00000000000000000000000000')).toBe(false)
  expect(isCurrentOptionRequest(moved, moved.generation, 'items.0.choice', 'itm_00000000000000000000000001')).toBe(true)
})

test('dependent option results become stale when their source values change for the same row', () => {
  const first = advanceOptionRequest(
    { key: '', fieldPath: '', generation: 0 },
    '["en",["category-a"],"items.0.choice","itm_00000000000000000000000000"]',
    'items.0.choice',
    'itm_00000000000000000000000000',
  )
  const changed = advanceOptionRequest(
    first,
    '["en",["category-b"],"items.0.choice","itm_00000000000000000000000000"]',
    'items.0.choice',
    'itm_00000000000000000000000000',
  )

  expect(changed.generation).toBe(first.generation + 1)
  expect(isCurrentOptionRequest(changed, first.generation, 'items.0.choice', 'itm_00000000000000000000000000')).toBe(false)
  expect(isCurrentOptionRequest(changed, changed.generation, 'items.0.choice', 'itm_00000000000000000000000000')).toBe(true)
})

test('only the last scheduled edit runs and disabling autosave cancels a queued callback', () => {
  const timer = { current: undefined }
  const callbacks = []
  const cleared = []
  const calls = []
  const clock = {
    setTimeout(run, delay) { callbacks.push({ run, delay }); return callbacks.length },
    clearTimeout(id) { cleared.push(id) },
  }
  const interval = drafts => autosaveInterval({ lifecycle: { drafts, revisions: false } })
  expect(interval(false)).toBeUndefined()
  expect(interval({ autosave: false })).toBeUndefined()
  for (const edit of ['old', 'latest']) {
    scheduleAutosave(timer, interval({ autosave: { interval: 1500 } }), () => calls.push(edit), clock)
  }
  expect(cleared).toEqual([1])
  expect(callbacks.map(item => item.delay)).toEqual([1500, 1500])
  callbacks[1].run()
  callbacks[0].run()
  expect(calls).toEqual(['latest'])
  scheduleAutosave(timer, 500, () => calls.push('cancelled'), clock)
  scheduleAutosave(timer, interval(false), () => calls.push('disabled'), clock)
  callbacks[2].run()
  expect(cleared).toEqual([1, 3])
  expect(calls).toEqual(['latest'])
})

test('the last edit flushes at the deadline and a lone edit waits only for debounce', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(0)
    const timer = { current: undefined }
    const writes = []
    const edit = value => scheduleAutosave(timer, 1200, reason => {
      writes.push([Date.now(), reason, value])
    }, globalThis, 5000)
    for (const value of ['a', 'ab', 'abc', 'abcd', 'abcde']) {
      if (value !== 'a') vi.advanceTimersByTime(1000)
      edit(value)
    }
    vi.advanceTimersByTime(999)
    expect(writes).toEqual([])
    vi.advanceTimersByTime(1)
    expect(writes).toEqual([[5000, 'maxWait', 'abcde']])
    edit('next')
    vi.advanceTimersByTime(1199)
    expect(writes).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(writes[1]).toEqual([6200, 'debounce', 'next'])
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

test('continuous typing respects maxWait and the next burst starts fresh', () => {
  const timer = { current: undefined }
  const callbacks = []
  const clock = {
    setTimeout(run, delay) { callbacks.push({ run, delay }); return callbacks.length },
    clearTimeout() {},
  }
  const saves = []
  for (const now of [0, 900, 1800, 2700, 3600, 4500]) {
    scheduleAutosave(timer, 1200, reason => saves.push([now, reason]), clock, 5000, now)
  }
  expect(callbacks.at(-1).delay).toBe(500)
  callbacks.at(-1).run()
  callbacks[0].run()
  expect(saves).toEqual([[4500, 'maxWait']])
  scheduleAutosave(timer, 1200, () => {}, clock, 5000, 5400)
  expect(callbacks.at(-1).delay).toBe(1200)
})

test('a failed locale refresh after a shared commit requires reconciliation, never mutation retry', async () => {
  const submitted = { id: 'one', version: 8 }
  const { promise, reject } = Promise.withResolvers()
  const reload = refreshCommittedLocale(submitted, 'pl', () => promise)
  reject(new Error('private response'))
  await expect(reload).rejects.toMatchObject({ outcome: 'committed', code: 'DOCUMENT_REFRESH_FAILED' })
  for (const document of [null, { ...submitted, id: 'other' }, { ...submitted, version: 9 }, { ...submitted, locale: 'en' }]) {
    await expect(refreshCommittedLocale(submitted, 'pl', async () => ({ document })))
      .rejects.toMatchObject({ outcome: 'committed' })
  }
  const document = { ...submitted, locale: 'pl', title: 'Saved' }
  await expect(refreshCommittedLocale(submitted, 'pl', async () => ({ document }))).resolves.toBe(document)
})

test('save observations isolate editors, retain the submitted baseline and release history', () => {
  let time = 10
  const editor = saveObservations(() => time)
  const other = saveObservations()
  editor.record('debounce', 4)
  expect(editor.snapshot()).toEqual([])
  let notifications = 0
  const release = editor.subscribe(() => notifications++)
  editor.record('sending', 4)
  time += 12
  editor.record('pending', 4)
  time += 5
  editor.record('acknowledged', 5)
  editor.record('sending', 5)
  expect(editor.snapshot()).toEqual([
    { phase: 'sending', baseline: 4, attempt: 1, elapsed: 0 },
    { phase: 'pending', baseline: 4, attempt: 1, elapsed: 12 },
    { phase: 'acknowledged', baseline: 4, attempt: 1, elapsed: 17 },
    { phase: 'sending', baseline: 5, attempt: 2, elapsed: 0 },
  ])
  for (let i = 0; i < 40; i++) editor.record('pending', 5)
  expect(editor.snapshot()).toHaveLength(32)
  expect(other.snapshot()).toEqual([])
  release()
  editor.record('conflict', 5)
  expect(editor.snapshot()).toEqual([])
  expect(notifications).toBe(44)
})

test('reopening the save inspector preserves in-flight attempt timing without retaining history', () => {
  let time = 10
  const trace = saveObservations(() => time)
  const first = trace.subscribe(() => {})
  const second = trace.subscribe(() => {})
  trace.record('sending', 4)
  first()
  time += 5
  trace.record('acknowledged', 5)
  expect(trace.snapshot().at(-1)).toEqual({ phase: 'acknowledged', attempt: 1, baseline: 4, elapsed: 5 })
  second()

  trace.record('sending', 7)
  time += 1000
  const close = trace.subscribe(() => {})
  trace.record('acknowledged', 8)
  expect(trace.snapshot()).toEqual([{ phase: 'acknowledged', attempt: 2, baseline: 7, elapsed: 1000 }])
  trace.record('sending', 8)
  expect(trace.snapshot().at(-1)).toEqual({ phase: 'sending', attempt: 3, baseline: 8, elapsed: 0 })
  close()
})

test('a completed attempt cannot lend its baseline to later observations', () => {
  let time = 10
  const trace = saveObservations(() => time)
  const first = trace.subscribe(() => {})
  trace.record('sending', 4)
  first()
  time += 12
  trace.record('acknowledged', 4)

  const second = trace.subscribe(() => {})
  trace.record('pending', 9)
  expect(trace.snapshot()).toEqual([{ phase: 'pending', attempt: 1, baseline: 9, elapsed: 0 }])
  trace.record('sending', 9)
  expect(trace.snapshot().at(-1)).toEqual({ phase: 'sending', attempt: 2, baseline: 9, elapsed: 0 })
  second()
})

test('session expiry retires queued work before a held acknowledgement can resume it', async () => {
  const events = new EventTarget()
  const callbacks = []
  events.setTimeout = callback => callbacks.push(callback)
  events.clearTimeout = () => {}
  const timer = { current: undefined }
  let pending = 'A2'
  let writes = 1
  const session = bindAutosaveSession(timer, () => { pending = undefined }, events)
  const response = Promise.withResolvers()
  const resume = response.promise.then(() => {
    session.signal.throwIfAborted()
    writes++
  })
  scheduleAutosave(timer, 1200, () => writes++, events, 5000)
  events.dispatchEvent(new Event('aonida-auth-required'))
  const next = bindAutosaveSession(timer, () => {}, events)
  scheduleAutosave(timer, 1200, () => writes++, events, 5000)
  callbacks[0]()
  response.resolve()
  await expect(resume).rejects.toMatchObject({ name: 'AbortError' })
  expect(pending).toBeUndefined()
  expect(writes).toBe(1)
  session.close()
  callbacks[1]()
  expect(writes).toBe(2)
  next.close()
})
