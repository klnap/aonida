import type { DashboardModel } from 'aonida/contracts/dashboard'

export function autosaveInterval(model: Pick<DashboardModel, 'lifecycle'>) {
  const drafts = model.lifecycle?.drafts
  return drafts && drafts.autosave ? drafts.autosave.interval : undefined
}

export function scheduleAutosave(timer: { current: number | undefined }, interval: number | undefined,
  save: () => void, clock: Pick<Window, 'setTimeout' | 'clearTimeout'> = window) {
  if (timer.current !== undefined) clock.clearTimeout(timer.current)
  timer.current = undefined
  if (interval === undefined) return
  const token = clock.setTimeout(() => {
    if (timer.current !== token) return
    timer.current = undefined
    save()
  }, interval)
  timer.current = token
}
