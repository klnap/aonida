import { expect, test } from 'vite-plus/test'
import { autosaveInterval, scheduleAutosave } from './autosave.js'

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

test('continuous typing respects maxWait and the next burst starts fresh', () => {
  const timer = { current: undefined }
  const callbacks = []
  const clock = {
    setTimeout(run, delay) { callbacks.push({ run, delay }); return callbacks.length },
    clearTimeout() {},
  }
  const saves = []
  for (const now of [0, 900, 1800, 2700, 3600, 4500]) {
    scheduleAutosave(timer, 1200, () => saves.push(now), clock, 5000, now)
  }
  expect(callbacks.at(-1).delay).toBe(500)
  callbacks.at(-1).run()
  callbacks[0].run()
  expect(saves).toEqual([4500])
  scheduleAutosave(timer, 1200, () => {}, clock, 5000, 5400)
  expect(callbacks.at(-1).delay).toBe(1200)
})
