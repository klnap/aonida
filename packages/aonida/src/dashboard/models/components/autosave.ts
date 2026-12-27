import type { DashboardModel } from 'aonida/contracts/dashboard'

export function autosavePolicy(model: Pick<DashboardModel, 'lifecycle'>) {
  const drafts = model.lifecycle?.drafts
  return drafts && drafts.autosave ? drafts.autosave : undefined
}

export type SaveTimer = { current: number | undefined; started?: number }

export function cancelAutosave(timer: SaveTimer, clock: Pick<Window, 'clearTimeout'> = window) {
  if (timer.current !== undefined) clock.clearTimeout(timer.current)
  timer.current = undefined
  delete timer.started
}

export function scheduleAutosave(timer: SaveTimer, policy: NonNullable<ReturnType<typeof autosavePolicy>>,
  save: () => void, clock: Pick<Window, 'setTimeout' | 'clearTimeout'> = window) {
  const now = performance.now()
  timer.started ??= now
  if (timer.current !== undefined) clock.clearTimeout(timer.current)
  const delay = Math.max(0, Math.min(policy.debounce, policy.maxWait - (now - timer.started)))
  const token = clock.setTimeout(() => {
    if (timer.current !== token) return
    timer.current = undefined
    delete timer.started
    save()
  }, delay)
  timer.current = token
}
