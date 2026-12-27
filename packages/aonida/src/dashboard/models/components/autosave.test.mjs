import { afterEach, expect, test, vi } from 'vite-plus/test'
import { autosavePolicy, cancelAutosave, scheduleAutosave } from './autosave.js'

afterEach(() => vi.useRealTimers())

test('manual editing has no timer', () => {
  for (const drafts of [false, { autosave: false }]) expect(autosavePolicy({ lifecycle: { drafts } })).toBeUndefined()
})

test('coalesces edits, cancels clean changes and bounds continuous typing', () => {
  vi.useFakeTimers()
  const timer = { current: undefined }
  const save = vi.fn()
  const edit = value => scheduleAutosave(timer, { debounce: 800, maxWait: 5000 }, () => save(value), globalThis)
  edit('cancel')
  vi.advanceTimersByTime(600)
  cancelAutosave(timer, globalThis)
  vi.advanceTimersByTime(5000)
  expect(save).not.toHaveBeenCalled()
  edit('a')
  vi.advanceTimersByTime(799)
  edit('ab')
  vi.advanceTimersByTime(799)
  expect(save).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(save).toHaveBeenCalledWith('ab')
  for (let i = 0; i < 10; i++) {
    edit(i)
    vi.advanceTimersByTime(500)
  }
  expect(save).toHaveBeenCalledTimes(2)
  expect(save).toHaveBeenLastCalledWith(9)
  edit('new burst')
  vi.advanceTimersByTime(800)
  expect(save).toHaveBeenLastCalledWith('new burst')
})
