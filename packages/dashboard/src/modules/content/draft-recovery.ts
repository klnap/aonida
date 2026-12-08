import type { DashboardField, DashboardModel } from '@aonida/backend/dashboard-contract'
import type { RevisionChange } from './revision-review.js'
import { revisionChanges } from './revision-review.js'
import type { RevisionScope } from './revision-review.js'

const maxAge = 7 * 24 * 60 * 60 * 1000
const maxRecordBytes = 128 * 1024
const maxRecords = 50
const supported = new Set(['text', 'textarea', 'identifier', 'number', 'boolean', 'date', 'select', 'relationship', 'upload', 'media', 'assetUsage', 'richText', 'json', 'group', 'array', 'blocks'])

export interface DraftRecovery {
  readonly id: string
  readonly scope: string
  readonly version: number
  readonly updated: number
  readonly entries: readonly { readonly key: string; readonly before: unknown; readonly after: unknown }[]
}

export function recoveryField(field: DashboardField): boolean {
  return field.trackChanges !== false && supported.has(field.type)
    && (field.fields?.every(recoveryField) ?? true)
    && (field.blocks?.every(block => block.fields.every(recoveryField)) ?? true)
}

export async function recoveryScope(identity: string, endpoint: string, model: DashboardModel, document: string, scope: string): Promise<string> {
  const schema = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(model.fields)))
  return JSON.stringify([identity, endpoint, model.id, document, scope, Array.from(new Uint8Array(schema))])
}

function openStorage(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('tbd-cms-draft-recovery', 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('drafts', { keyPath: 'id' })
      store.createIndex('scope', 'scope')
      store.createIndex('updated', 'updated')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openStorage()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction('drafts', mode)
      transaction.onerror = transaction.onabort = () => reject(transaction.error)
      const request = run(transaction.objectStore('drafts'))
      transaction.oncomplete = () => resolve(request.result)
    })
  } finally { database.close() }
}

export async function listRecovery(scope: string): Promise<DraftRecovery[]> {
  const matches = await transaction('readonly', store => store.index('scope').getAll(scope)) as DraftRecovery[]
  return matches.filter(record => record.updated >= Date.now() - maxAge).sort((a, b) => b.updated - a.updated)
}

/** Inspect indexed keys for known editor scopes without loading recovered field values. */
export async function activeRecoveryScopes(scopes: ReadonlySet<string>): Promise<ReadonlySet<string>> {
  const database = await openStorage()
  try {
    return await new Promise<ReadonlySet<string>>((resolve, reject) => {
      const tx = database.transaction('drafts', 'readonly')
      const store = tx.objectStore('drafts')
      const active = store.index('updated').getAllKeys(IDBKeyRange.lowerBound(Date.now() - maxAge), maxRecords)
      const matches = new Map<IDBValidKey, string>()
      const scan = store.index('scope').openKeyCursor()
      let scanned = 0
      scan.onsuccess = () => {
        const row = scan.result
        if (!row || scanned++ >= maxRecords) return
        if (typeof row.key === 'string' && scopes.has(row.key)) matches.set(row.primaryKey, row.key)
        row.continue()
      }
      tx.oncomplete = () => resolve(new Set(active.result.flatMap(key => {
        const scope = matches.get(key)
        return scope ? [scope] : []
      })))
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Draft recovery storage could not be read.'))
    })
  } finally { database.close() }
}

export async function discardRecovery(id: string): Promise<void> {
  await transaction('readwrite', store => store.delete(id))
}

export async function storeRecovery(id: string, scope: string, version: number, changes: readonly RevisionChange[]): Promise<boolean> {
  const eligible = changes.filter(change => !change.redacted && recoveryField(change.field))
  if (!changes.length) { await discardRecovery(id); return true }
  if (!eligible.length) return false
  const record: DraftRecovery = { id, scope, version, updated: Date.now(), entries: eligible.map(change => ({ key: change.key, before: change.before, after: change.after })) }
  if (new TextEncoder().encode(JSON.stringify(record)).length > maxRecordBytes) return false
  const database = await openStorage()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction('drafts', 'readwrite')
      const store = tx.objectStore('drafts')
      tx.oncomplete = () => resolve()
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Draft recovery storage is full.'))
      const scan = store.index('updated').openKeyCursor()
      let retained = 0
      scan.onsuccess = () => {
        const cursor = scan.result
        if (!cursor) {
          if (retained >= maxRecords) tx.abort()
          else store.put(record)
          return
        }
        if (Number(cursor.key) < Date.now() - maxAge) store.delete(cursor.primaryKey)
        else if (cursor.primaryKey !== id) retained++
        cursor.continue()
      }
    })
  } finally { database.close() }
  return eligible.length === changes.length
}

export function recoveryChanges(record: DraftRecovery, model: DashboardModel, scopes: readonly RevisionScope[]): RevisionChange[] {
  return record.entries.flatMap(entry => {
    let identity: unknown
    try { identity = JSON.parse(entry.key) } catch { return [] }
    if (!Array.isArray(identity) || identity.length < 2) return []
    const [locale, ...path] = identity
    const scope = scopes.find(candidate => (candidate.locale ?? null) === locale)
    if (!scope || !path.every(segment => typeof segment === 'string')) return []
    let fields = model.fields
    let field: DashboardField | undefined
    for (const segment of path) {
      field = fields.find(candidate => candidate.name === segment && candidate.trackChanges !== false)
      if (!field) return []
      fields = field.type === 'group' ? field.fields ?? [] : []
    }
    if (!field || field.type === 'group' || !recoveryField(field) || scope.shared && field.localized || scope.locale && !field.localized) return []
    return [{ field, scope, name: [scope.key, ...path].filter(Boolean).join('.'), key: entry.key, path, before: entry.before, after: entry.after, details: [] }]
  })
}

export function pendingRecovery(model: DashboardModel, baseline: Record<string, unknown>, values: Record<string, unknown>, workspace?: Parameters<typeof revisionChanges>[3]): RevisionChange[] {
  return revisionChanges(model, baseline, values, workspace ?? [{ key: '' }], true)
}
