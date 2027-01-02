import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { DashboardClient, DocumentCoordination } from '../../api/client.js'
import type { FieldEditing } from './field-editing.js'
import type { FieldEditOwnershipError } from './field-editing.js'

type Lease = DocumentCoordination['leases'][number]
type LeaseSnapshot = { identity: object; leases: ReadonlyMap<string, Lease> }

export function fieldLockKey(locale: string | undefined, path: string | readonly string[]): string {
  return JSON.stringify([locale ?? null, typeof path === 'string' ? path : path.join('.')])
}

export function leasesForIdentity(snapshot: LeaseSnapshot | undefined, identity: object): ReadonlyMap<string, Lease> {
  return snapshot?.identity === identity ? snapshot.leases : new Map()
}

export const FieldLocks = createContext<{
  leases: ReadonlyMap<string, Lease>
  refresh: () => void
  avatars: ReadonlyMap<string, string>
  failures: ReadonlyMap<string, FieldEditOwnershipError>
  retry: (locale: string | undefined, path: readonly string[]) => void
  discard: (locale: string | undefined, path: readonly string[]) => void
  compare: () => void
} | undefined>(undefined)

// Read the authorized scope once. Never send a proof or acquire while observing.
export function useFieldLocks(client: DashboardClient, model: string, id: string, scopes: string,
  editors: Map<string, FieldEditing>, session: unknown) {
  const identity = useMemo(() => ({}), [client, model, id, scopes, editors, session])
  const [snapshot, setSnapshot] = useState<LeaseSnapshot>()
  const refresh = useRef<() => void>(() => {})
  useEffect(() => {
    const controller = new AbortController()
    const clientId = crypto.randomUUID()
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending = false
    let queued = false
    const load = async () => {
      if (controller.signal.aborted) return
      if (pending) { queued = true; return }
      pending = true
      clearTimeout(timer)
      try {
        const results: DocumentCoordination[] = []
        // The server serializes coordination with document mutations. Keep locale
        // reads sequential so an all-locales editor cannot contend with itself.
        for (const locale of JSON.parse(scopes) as string[]) {
          let result: DocumentCoordination | undefined
          for (let attempt = 0; !result; attempt++) {
            try {
              result = await client.coordinateDocument(model, id,
                { action: 'sync', clientId, fences: {}, ...(locale && { locale }) }, controller.signal)
            } catch (error) {
              if (!(error instanceof DashboardRequestError) || error.code !== 'REFERENCE_BUSY' || attempt >= 2) throw error
              await new Promise<void>(resolve => {
                const finish = () => { controller.signal.removeEventListener('abort', abort); resolve() }
                const timer = setTimeout(finish, (attempt + 1) * 100)
                const abort = () => { clearTimeout(timer); finish() }
                controller.signal.addEventListener('abort', abort, { once: true })
              })
            }
            if (controller.signal.aborted) return
          }
          results.push(result)
          if (controller.signal.aborted) return
        }
        const current = new Map<string, Lease>()
        let delay = Infinity
        for (const result of results) for (const lease of result.leases) {
          const remaining = Date.parse(lease.expiresAt) - Date.parse(result.now)
          if (lease.mine || !Number.isFinite(remaining) || remaining <= 0 ||
              [...editors.values()].some(editor => editor.owns(lease.key))) continue
          current.set(lease.key, lease)
          delay = Math.min(delay, remaining)
        }
        setSnapshot({ identity, leases: current })
        if (current.size) timer = setTimeout(() => {
          if (document.visibilityState === 'visible') void load()
          else setSnapshot({ identity, leases: new Map() })
        }, delay + 1)
      } catch {
        if (!controller.signal.aborted) setSnapshot({ identity, leases: new Map() })
      } finally {
        pending = false
        if (queued && !controller.signal.aborted) { queued = false; void load() }
      }
    }
    refresh.current = () => { void load() }
    const resume = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', resume)
    refresh.current()
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', resume) }
  }, [client, model, id, scopes, editors, session, identity])
  return { leases: leasesForIdentity(snapshot, identity), refresh: useCallback(() => refresh.current(), []) }
}
