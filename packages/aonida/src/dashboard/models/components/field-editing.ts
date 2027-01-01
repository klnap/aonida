import type { DashboardField } from 'aonida/contracts/dashboard'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { DashboardClient, DocumentCoordination, DocumentEditProof } from '../../api/client.js'

export function patchPaths(fields: readonly DashboardField[], patch: Record<string, unknown>, prefix: string[] = []): string[][] {
  const paths: string[][] = []
  for (const field of fields) {
    if (!Object.hasOwn(patch, field.name)) continue
    const path = [...prefix, field.name]
    const value = patch[field.name]
    if (field.type === 'group' && value && typeof value === 'object')
      paths.push(...patchPaths(field.fields ?? [], value as Record<string, unknown>, path))
    else paths.push(path)
  }
  return paths
}

// Acknowledgements and background renewals must never extend editing activity.
const inactivityMs = 120_000

// One serial queue for a document and locale. A failed renewal never silently reacquires.
export class FieldEditing {
  private readonly clientId = crypto.randomUUID()
  private readonly held = new Map<string, { key: string; fence: string }>()
  private tail = Promise.resolve()
  private timer?: ReturnType<typeof setTimeout> | undefined
  private activeUntil = 0
  private suspended = false
  private lost: unknown
  private closed = false

  constructor(private client: DashboardClient, private model: string, private id: string, private locale?: string,
    private notify?: (participants: DocumentCoordination['participants']) => void,
    private failure?: (error: unknown) => void,
    private currentVersion?: () => number | undefined) {}

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation)
    this.tail = next.then(() => {}, () => {})
    return next
  }

  private fences() {
    return Object.fromEntries([...this.held.values()].map(item => [item.key, item.fence]))
  }

  private async exchange(action: 'acquire' | 'sync' | 'release', paths: readonly (readonly string[])[] = []) {
    const result = await this.client.coordinateDocument(this.model, this.id, {
      clientId: this.clientId, action, paths, fences: this.fences(), ...(this.locale ? { locale: this.locale } : {}),
    })
    if (!this.closed) this.notify?.(result.participants)
    if (action === 'release') return
    const expected = this.currentVersion?.()
    if (action === 'sync' && this.suspended && expected !== undefined && result.version !== expected)
      throw new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'The document changed while editing was paused.')
    const prior = [...this.held.keys()]
    this.held.clear()
    for (const lease of result.leases) if (lease.mine && lease.fence)
      this.held.set(JSON.stringify(lease.path), { key: lease.key, fence: lease.fence })
    if ([...prior, ...paths.map(path => JSON.stringify(path))].some(key => !this.held.has(key)))
      throw new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'Editing access changed.')
    clearTimeout(this.timer)
    if (this.closed || !this.held.size) return
    const remaining = Math.min(...result.leases.filter(item => item.mine).map(item => Date.parse(item.expiresAt) - Date.parse(result.now)))
    if (!Number.isFinite(remaining) || remaining <= 0) throw new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'Editing access expired.')
    this.timer = setTimeout(this.renew, Math.ceil(remaining / 2))
  }

  private renew = () => {
    if (this.closed || this.lost || !this.held.size) return
    if (Date.now() >= this.activeUntil) {
      this.suspended = true
      return
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.suspended = true
      document.addEventListener('visibilitychange', this.renew, { once: true })
      return
    }
    void this.enqueue(async () => {
      if (!this.closed && this.held.size && Date.now() < this.activeUntil) {
        await this.exchange('sync')
        this.suspended = false
      }
    }).catch(error => { this.lost = error; if (!this.closed) this.failure?.(error) })
  }

  proof(paths: readonly (readonly string[])[], intent = true): Promise<DocumentEditProof> {
    return this.enqueue(async () => {
      if (this.lost) throw this.lost
      if (this.closed) throw new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'Editing stopped.')
      const resume = this.held.size && (this.suspended || Date.now() >= this.activeUntil)
      if (intent || !this.held.size) this.activeUntil = Date.now() + inactivityMs
      if (resume) {
        this.suspended = true
        try {
          await this.exchange('sync')
          this.suspended = false
        } catch (error) { this.lost = error; throw error }
      }
      const missing = paths.filter(path => !this.held.has(JSON.stringify(path)))
      if (missing.length) {
        try { await this.exchange('acquire', missing) }
        catch (error) { this.lost = error; throw error }
      }
      return { clientId: this.clientId, paths, fences: this.fences() }
    })
  }

  committed() {
    this.suspended = false
    this.held.clear()
    clearTimeout(this.timer)
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.renew)
    // Dispatch known fences before page teardown can interrupt an in-flight renewal.
    const release = this.held.size ? this.exchange('release').catch(() => {}) : undefined
    this.held.clear()
    return this.enqueue(async () => {
      // An acquisition already in flight may have returned additional fences.
      const late = this.held.size ? this.exchange('release').catch(() => {}) : undefined
      this.held.clear()
      await Promise.all([release, late])
    })
  }
}
