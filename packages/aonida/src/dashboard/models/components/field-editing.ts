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

export function omitFieldPaths(fields: readonly DashboardField[], patch: Record<string, unknown>, omitted: readonly (readonly string[])[], prefix: readonly string[] = []): Record<string, unknown> {
  const blocked = new Set(omitted.map(path => path.join('.')))
  const result: Record<string, unknown> = {}
  for (const field of fields) {
    if (!Object.hasOwn(patch, field.name)) continue
    const value = patch[field.name]
    const path = [...prefix, field.name]
    if (field.type === 'group' && value && typeof value === 'object' && !Array.isArray(value)) {
      const children = omitFieldPaths(field.fields ?? [], value as Record<string, unknown>, omitted, path)
      if (Object.keys(children).length) result[field.name] = children
    } else if (!blocked.has(path.join('.'))) result[field.name] = value
  }
  return result
}

export function applyFieldPatch(fields: readonly DashboardField[], before: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const result = structuredClone(before)
  for (const field of fields) {
    if (!Object.hasOwn(patch, field.name)) continue
    const value = patch[field.name]
    const previous = before[field.name]
    result[field.name] = field.type === 'group' && value && typeof value === 'object' && !Array.isArray(value)
      ? applyFieldPatch(field.fields ?? [], previous && typeof previous === 'object' && !Array.isArray(previous)
        ? previous as Record<string, unknown> : {}, value as Record<string, unknown>)
      : structuredClone(value)
  }
  return result
}

export function pendingAfterFieldDiscard(pending: Record<string, unknown> | 'latest' | undefined, current: Record<string, unknown>) {
  return pending && pending !== 'latest' ? structuredClone(current) : pending
}

// Acknowledgements and background renewals must never extend editing activity.
const inactivityMs = 120_000

export class FieldEditOwnershipError extends DashboardRequestError {
  override readonly cause: unknown

  constructor(readonly paths: readonly (readonly string[])[], cause: unknown) {
    const requestError = cause instanceof DashboardRequestError ? cause : undefined
    super(requestError?.status ?? 409, requestError?.code ?? 'CONCURRENCY_CONFLICT',
      requestError?.message ?? 'Field editing access could not be confirmed.', requestError?.issues,
      requestError?.validation, requestError?.params, requestError?.presentation, requestError?.errorReason,
      requestError?.validationIssues, requestError?.outcome, requestError?.requestId)
    this.name = 'FieldEditOwnershipError'
    this.cause = cause
  }
}

// One serial queue for a document and locale. A failed renewal never silently reacquires.
export class FieldEditing {
  private readonly clientId = crypto.randomUUID()
  private readonly held = new Map<string, { key: string; path: readonly string[]; fence: string }>()
  private tail = Promise.resolve()
  private timer?: ReturnType<typeof setTimeout> | undefined
  private activeUntil = 0
  private suspended = false
  private readonly lost = new Map<string, FieldEditOwnershipError>()
  private closed = false

  constructor(private client: DashboardClient, private model: string, private id: string, private locale?: string,
    private notify?: (participants: DocumentCoordination['participants']) => void,
    private failure?: (error: FieldEditOwnershipError) => void,
    private currentVersion?: () => number | undefined) {}

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation)
    this.tail = next.then(() => {}, () => {})
    return next
  }

  owns(key: string) {
    return [...this.held.values()].some(item => item.key === key)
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
      this.held.set(JSON.stringify(lease.path), { key: lease.key, path: lease.path, fence: lease.fence })
    const missing = [...new Set([...prior, ...paths.map(path => JSON.stringify(path))])].filter(key => !this.held.has(key))
    if (missing.length) throw new FieldEditOwnershipError(missing.map(key => JSON.parse(key) as string[]),
      new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'Editing access changed.'))
    clearTimeout(this.timer)
    if (this.closed || !this.held.size) return
    const remaining = Math.min(...result.leases.filter(item => item.mine).map(item => Date.parse(item.expiresAt) - Date.parse(result.now)))
    if (!Number.isFinite(remaining) || remaining <= 0) throw new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'Editing access expired.')
    this.timer = setTimeout(this.renew, Math.ceil(remaining / 2))
  }

  private renew = () => {
    if (this.closed || !this.held.size) return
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
    }).catch(error => {
      const failure = error instanceof FieldEditOwnershipError ? error
        : new FieldEditOwnershipError([...this.held.values()].map(item => item.path), error)
      for (const path of failure.paths) this.lost.set(JSON.stringify(path), failure)
      if (!this.closed) this.failure?.(failure)
    })
  }

  proof(paths: readonly (readonly string[])[], intent = true): Promise<DocumentEditProof> {
    return this.enqueue(async () => {
      if (this.closed) throw new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'Editing stopped.')
      const failed = paths.map(path => this.lost.get(JSON.stringify(path))).find(Boolean)
      if (failed) throw failed
      const resume = this.held.size && (this.suspended || Date.now() >= this.activeUntil)
      if (intent || !this.held.size) this.activeUntil = Date.now() + inactivityMs
      if (resume) {
        this.suspended = true
        try {
          await this.exchange('sync')
          this.suspended = false
        } catch (error) {
          const failure = error instanceof FieldEditOwnershipError ? error
            : new FieldEditOwnershipError([...this.held.values()].map(item => item.path), error)
          for (const path of failure.paths) this.lost.set(JSON.stringify(path), failure)
          this.failure?.(failure)
          throw failure
        }
      }
      const missing = paths.filter(path => !this.held.has(JSON.stringify(path)))
      const failures: FieldEditOwnershipError[] = []
      for (const path of missing) {
        try { await this.exchange('acquire', [path]) }
        catch (error) {
          const failure = new FieldEditOwnershipError([path], error)
          this.lost.set(JSON.stringify(path), failure)
          this.failure?.(failure)
          failures.push(failure)
        }
      }
      if (failures.length) throw new FieldEditOwnershipError(failures.flatMap(item => item.paths), failures[0]!.cause)
      return { clientId: this.clientId, paths, fences: this.fences() }
    })
  }

  verify(paths: readonly (readonly string[])[]): Promise<DocumentEditProof> {
    return this.enqueue(async () => {
      if (this.closed) throw new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'Editing stopped.')
      try {
        await this.exchange('sync')
      } catch (error) {
        const failure = error instanceof FieldEditOwnershipError ? error
          : new FieldEditOwnershipError([...this.held.values()].map(item => item.path), error)
        for (const path of failure.paths) this.lost.set(JSON.stringify(path), failure)
        this.failure?.(failure)
        throw failure
      }
      const missing = paths.filter(path => !this.held.has(JSON.stringify(path)))
      if (missing.length) {
        const failure = new FieldEditOwnershipError(missing,
          new DashboardRequestError(409, 'CONCURRENCY_CONFLICT', 'Editing access changed.'))
        for (const path of missing) this.lost.set(JSON.stringify(path), failure)
        this.failure?.(failure)
        throw failure
      }
      return { clientId: this.clientId, paths, fences: this.fences() }
    })
  }

  reacquire(paths: readonly (readonly string[])[]): Promise<DocumentEditProof> {
    for (const path of paths) this.lost.delete(JSON.stringify(path))
    return this.proof(paths, true)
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
