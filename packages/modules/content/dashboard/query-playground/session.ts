import { CONTENT_QUERY_LIMITS, CONTENT_QUERY_PATH } from '@aonida/modules/browser'
import { createWorkspace } from './workspace-state.js'
import type { QueryWorkspaceSnapshot } from './workspace-state.js'
import type { QueryExecution } from './result.js'

const RESPONSE_BYTES = CONTENT_QUERY_LIMITS.responseBytes
export interface Completed extends QueryExecution {
  id: string
  source: string
  variables: string
  statusText: string
  expanded: Set<string>
  scroll: { top: number; left: number }
}
function tabId(scope: string): string {
  const key = 'tbd-query-tab:' + scope
  try {
    const current = sessionStorage.getItem(key)
    if (current && /^[\w-]{36}$/.test(current)) return current
    const id = crypto.randomUUID()
    sessionStorage.setItem(key, id)
    return id
  } catch { return crypto.randomUUID() }
}

export function createSession(scope: string) {
  const tab = tabId(scope)
  let storage = createWorkspace(scope + ':' + tab)
  let release: (() => void) | undefined
  let disposed = false
  // A duplicated tab can inherit sessionStorage. An exclusive browser lock gives it its own recovery slot.
  const ready = new Promise<void>(resolve => {
    if (!navigator.locks) { resolve(); return }
    function claim(id: string): void {
      void navigator.locks.request('tbd-query-workspace:' + scope + ':' + id, { ifAvailable: true }, lock => {
        if (disposed && !snapshot) { resolve(); return }
        if (!lock) {
          // A copy can itself be duplicated. Claim the replacement before sharing its ID.
          claim(crypto.randomUUID())
          return
        }
        if (id !== tab) {
          storage = createWorkspace(scope + ':' + id)
          try { sessionStorage.setItem('tbd-query-tab:' + scope, id) } catch { /* In-memory recovery remains available. */ }
        }
        return new Promise<void>(unlock => { release = unlock; resolve() })
      }).catch(() => resolve())
    }
    claim(tab)
  })
  let visibility: string | undefined
  let snapshot: QueryWorkspaceSnapshot | undefined
  const results = new Map<string, Completed>()
  const histories = new Map<string, unknown>()
  let current: AbortController | undefined
  let presetWrite: Promise<unknown> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let pendingWrite: Promise<boolean> = Promise.resolve(true)
  let persistenceAvailable = true
  let revision = 0
  let durableRevision = 0
  let watchingUnload = false
  function guardUnload(event: BeforeUnloadEvent) {
    event.preventDefault()
    void session.flush()
  }
  function updateUnloadGuard() {
    const needsGuard = !disposed && revision !== durableRevision && Boolean(snapshot?.working && Object.keys(snapshot.working).length)
    if (needsGuard === watchingUnload) return
    watchingUnload = needsGuard
    if (needsGuard) window.addEventListener('beforeunload', guardUnload)
    else window.removeEventListener('beforeunload', guardUnload)
  }
  const session = {
    scope,
    results,
    histories,
    saveHistory(id: string, value: unknown) {
      if (disposed || bytesForJSON(value) > 160_000) return
      histories.delete(id)
      histories.set(id, value)
      while (histories.size > 4) histories.delete(histories.keys().next().value!)
    },
    applyVisibility(schema: unknown) {
      const current = JSON.stringify(schema)
      if (visibility !== undefined && visibility !== current) {
        session.cancel()
        results.clear()
      }
      visibility = current
    },
    get persistenceAvailable() { return persistenceAvailable },
    get hasPendingPresetWrite() { return Boolean(presetWrite) },
    trackPresetWrite<T>(operation: Promise<T>) {
      presetWrite = operation
      const clear = () => { if (presetWrite === operation) presetWrite = undefined }
      void operation.then(clear, clear)
      return operation
    },
    async waitForPresetWrites() {
      const currentWrite = presetWrite
      if (currentWrite) await currentWrite.catch(() => undefined)
    },
    async load() {
      await ready
      const loaded = snapshot ??= await storage.load()
      persistenceAvailable = storage.available
      return loaded
    },
    update(value: QueryWorkspaceSnapshot, report: (available: boolean) => void) {
      snapshot = value
      revision++
      updateUnloadGuard()
      clearTimeout(timer)
      timer = setTimeout(() => { void session.flush().then(report) }, 350)
    },
    flush() {
      clearTimeout(timer)
      const latest = snapshot
      const saving = revision
      if (!latest || disposed || saving === durableRevision) return pendingWrite
      pendingWrite = pendingWrite.then(async () => {
        await ready
        if (saving <= durableRevision) return true
        persistenceAvailable = await storage.save(latest)
        if (persistenceAvailable) durableRevision = saving
        updateUnloadGuard()
        return persistenceAvailable
      })
      return pendingWrite
    },
    cancel() { current?.abort(); current = undefined },
    dispose() {
      const finalWrite = session.flush()
      disposed = true
      updateUnloadGuard()
      session.cancel()
      results.clear()
      histories.clear()
      void finalWrite.then(() => release?.(), () => release?.())
    },
    async run(id: string, request: string, source: string, variables: string): Promise<'done' | 'cancelled'> {
      session.cancel()
      const controller = new AbortController()
      current = controller
      const started = performance.now()
      try {
        const response = await fetch(CONTENT_QUERY_PATH, { method: 'POST', credentials: 'omit', redirect: 'error',
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, application/problem+json' }, body: request })
        const reader = response.body?.getReader()
        if (!reader) throw new Error('response')
        const decoder = new TextDecoder('utf-8', { fatal: true })
        let text = '', sizeBytes = 0
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            sizeBytes += value.byteLength
            if (sizeBytes > RESPONSE_BYTES) { void reader.cancel().catch(() => undefined); throw new Error('limit') }
            text += decoder.decode(value, { stream: true })
          }
          text += decoder.decode()
        } finally { reader.releaseLock() }
        const durationMs = Math.round(performance.now() - started)
        const value: unknown = JSON.parse(text)
        if (current !== controller || disposed) return 'cancelled'
        // Draft responses require a future authenticated Preview boundary. Retain the ordinary denial only.
        if (requestsDraft(request) && response.ok) throw new Error('authorization')
        results.delete(id)
        results.set(id, { id: crypto.randomUUID(), response: value, status: response.status, statusText: response.statusText, sizeBytes, durationMs, completedAt: Date.now(),
          source, variables, expanded: new Set(['']), scroll: { top: 0, left: 0 } })
        while (results.size > 4 || [...results.values()].reduce((total, item) => total + item.sizeBytes, 0) > RESPONSE_BYTES * 3) {
          results.delete(results.keys().next().value!)
        }
        return 'done'
      } catch (error) {
        if (current !== controller || controller.signal.aborted || disposed) return 'cancelled'
        throw error
      } finally { if (current === controller) current = undefined }
    },
  }
  return session
}
function requestsDraft(request: string): boolean {
  const query = JSON.parse(request) as { draft?: unknown; queries?: Record<string, { draft?: unknown }> }
  return query.draft === true || Boolean(query.queries && Object.values(query.queries).some(item => item?.draft === true))
}
export type WorkspaceSession = ReturnType<typeof createSession>

function bytesForJSON(value: unknown): number { return new TextEncoder().encode(JSON.stringify(value)).length }
