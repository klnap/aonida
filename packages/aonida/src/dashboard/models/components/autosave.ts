import { createContext } from 'react'
import { DashboardRequestError, type DashboardDocument, type DashboardDocumentResult, type DashboardModel } from 'aonida/contracts/dashboard'

export function autosaveInterval(model: Pick<DashboardModel, 'lifecycle'>) {
  const drafts = model.lifecycle?.drafts
  return drafts && drafts.autosave ? drafts.autosave.interval : undefined
}

export function scheduleAutosave(timer: { current: number | undefined; deadline?: number | undefined }, interval: number | undefined,
  save: (reason: 'debounce' | 'maxWait') => void, clock: Pick<Window, 'setTimeout' | 'clearTimeout'> = window, maxWait?: number, now = Date.now()) {
  if (timer.current === undefined || maxWait === undefined) timer.deadline = undefined
  if (timer.current !== undefined) clock.clearTimeout(timer.current)
  timer.current = undefined
  if (interval === undefined) return
  if (maxWait !== undefined) timer.deadline ??= now + maxWait
  const capped = timer.deadline !== undefined && timer.deadline - now <= interval
  const token = clock.setTimeout(() => {
    if (timer.current !== token) return
    timer.current = undefined
    save(capped ? 'maxWait' : 'debounce')
  }, timer.deadline === undefined ? interval : Math.max(0, Math.min(interval, timer.deadline - now)))
  timer.current = token
}

// Retire synchronously, before React unmounts the previous account's editor.
export function bindAutosaveSession(timer: { current: number | undefined; deadline?: number | undefined },
  retire: () => void, target: Pick<Window, 'addEventListener' | 'removeEventListener' | 'clearTimeout' | 'setTimeout'> = window) {
  const controller = new AbortController()
  const close = () => {
    if (controller.signal.aborted) return
    target.removeEventListener('aonida-auth-required', close)
    controller.abort()
    scheduleAutosave(timer, undefined, () => {}, target)
    retire()
  }
  target.addEventListener('aonida-auth-required', close)
  return { signal: controller.signal, close }
}

/** A failed read cannot turn an acknowledged mutation into a retryable write. */
export async function refreshCommittedLocale(
  committed: DashboardDocument,
  locale: string,
  read: () => Promise<DashboardDocumentResult>,
): Promise<DashboardDocument> {
  const { document } = await read().catch(() => ({ document: null }))
  if (document && document.id === committed.id && document.version === committed.version &&
      (document.locale === undefined || document.locale === locale)) return document
  throw new DashboardRequestError(0, 'DOCUMENT_REFRESH_FAILED', 'Saved document could not be refreshed.',
    [], undefined, undefined, undefined, undefined, [], 'committed')
}

type SavePhase = 'debounce' | 'maxWait' | 'pending' | 'sending' | 'acknowledged' | 'failed' | 'conflict' | 'retry' | 'unknown' | 'refreshFailed' | 'newer'
export type SaveObservation = {
  phase: SavePhase
  attempt: number
  baseline: number
  elapsed: number
}

/** One mounted editor, no request, document, error or field data. */
export function saveObservations(now = () => performance.now()) {
  let attempt = 0
  let started = 0
  let baseline = 0
  let inFlight = false
  let history: readonly SaveObservation[] = []
  const listeners = new Set<() => void>()
  return {
    snapshot: () => history,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          history = []
        }
      }
    },
    record(phase: SavePhase, version: number) {
      const time = now()
      if (phase === 'sending') {
        attempt++
        baseline = version
        started = time
        inFlight = true
      }
      const active = phase !== 'debounce' && phase !== 'maxWait' && phase !== 'retry' && phase !== 'newer' && inFlight
      if (listeners.size) {
        history = [...history.slice(-31), {
          phase, attempt, baseline: active ? baseline : version, elapsed: active ? Math.round(time - started) : 0,
        }]
        for (const listener of listeners) listener()
      }
      if (phase === 'acknowledged' || phase === 'failed' || phase === 'conflict' || phase === 'unknown' || phase === 'refreshFailed')
        inFlight = false
    },
  }
}

export type SaveTrace = ReturnType<typeof saveObservations>
export const EditorSaveInspector = import.meta.env?.DEV
  ? createContext<((trace: SaveTrace) => () => void) | null>(null)
  : null

export type RuleObservation = {
  readonly path: string
  readonly kind: 'visibility' | 'required' | 'readOnly' | 'options' | 'validation' | 'computed'
  readonly owner: string
  readonly rule: string
  readonly dependencies: readonly string[]
  readonly result: string
  readonly rowIdentity?: string
}

export function ruleObservations() {
  let history: readonly RuleObservation[] = []
  // Keep only current, value-free decisions for mounted fields. Opening the
  // Inspector can explain a hidden field without re-evaluating its conditions.
  const current = new Set<RuleObservation>()
  const listeners = new Set<() => void>()
  return {
    snapshot: () => history,
    subscribe(listener: () => void) {
      if (!listeners.size) history = [...current].slice(-100)
      listeners.add(listener)
      return () => { listeners.delete(listener); if (!listeners.size) history = [] }
    },
    mount(decisions: readonly RuleObservation[]) {
      for (const decision of decisions) current.add(decision)
      if (listeners.size && decisions.length) {
        history = [...history, ...decisions].slice(-100)
        for (const listener of listeners) listener()
      }
      return () => { for (const decision of decisions) current.delete(decision) }
    },
    record(observation: RuleObservation) {
      if (!listeners.size) return
      history = [...history.slice(-99), observation]
      for (const listener of listeners) listener()
    },
  }
}

export type RuleTrace = ReturnType<typeof ruleObservations>
export const EditorRuleTrace = createContext<RuleTrace | undefined>(undefined)
export const EditorRuleInspector = import.meta.env?.DEV
  ? createContext<((trace: RuleTrace) => () => void) | null>(null)
  : null

export type OptionRequest = { readonly key: string; readonly fieldPath: string; readonly rowIdentity: string | undefined; readonly generation: number }
export function advanceOptionRequest(previous: OptionRequest, key: string, fieldPath: string, rowIdentity?: string): OptionRequest {
  if (previous.key === key && previous.fieldPath === fieldPath && previous.rowIdentity === rowIdentity) return previous
  return { key, fieldPath, rowIdentity, generation: previous.generation + 1 }
}
export function isCurrentOptionRequest(request: OptionRequest, generation: number, fieldPath: string, rowIdentity?: string): boolean {
  return request.generation === generation && request.fieldPath === fieldPath && request.rowIdentity === rowIdentity
}
