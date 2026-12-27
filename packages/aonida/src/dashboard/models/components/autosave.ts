import type { DashboardModel } from 'aonida/contracts/dashboard'

export function autosaveInterval(model: Pick<DashboardModel, 'lifecycle'>) {
  const drafts = model.lifecycle?.drafts
  return drafts && drafts.autosave ? drafts.autosave.interval : undefined
}

export function scheduleAutosave(timer: { current: number | undefined; deadline?: number | undefined }, interval: number | undefined,
  save: () => void, clock: Pick<Window, 'setTimeout' | 'clearTimeout'> = window, maxWait?: number, now = Date.now()) {
  if (timer.current === undefined || maxWait === undefined) timer.deadline = undefined
  if (timer.current !== undefined) clock.clearTimeout(timer.current)
  timer.current = undefined
  if (interval === undefined) return
  if (maxWait !== undefined) timer.deadline ??= now + maxWait
  const token = clock.setTimeout(() => {
    if (timer.current !== token) return
    timer.current = undefined
    save()
  }, timer.deadline === undefined ? interval : Math.max(0, Math.min(interval, timer.deadline - now)))
  timer.current = token
}
