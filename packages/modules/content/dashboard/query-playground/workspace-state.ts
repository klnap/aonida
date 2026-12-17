const databaseName = 'tbd-cms-query-workspace'
const storeName = 'workspaces'
const maxRecords = 12
const maxAge = 14 * 24 * 60 * 60 * 1000

export interface QueryWorkspaceDraft {
  readonly queryId: string | null
  readonly querySource: string
  readonly variablesSource: string
  readonly baseVersion: number | null
  readonly updatedAt: number
}
export interface QueryWorkspaceLayout {
  readonly sidebarOpen?: boolean | undefined
  readonly variablesOpen?: boolean | undefined
  readonly sidebarWidth?: number | undefined
  readonly editorWidth?: number | undefined
  readonly variablesHeight?: number | undefined
  readonly queryWrap?: boolean | undefined
  readonly variablesWrap?: boolean | undefined
  readonly responseWrap?: boolean | undefined
  readonly expandedGroups?: readonly string[] | undefined
  readonly sidebarScrollTop?: number | undefined
}
export interface QueryWorkspaceSnapshot {
  readonly working?: Readonly<Record<string, QueryWorkspaceDraft & { name: string }>>
  readonly active?: string
  readonly positions?: Readonly<Record<string, { anchor: number; head: number; top: number; left: number }>>
  readonly layout?: QueryWorkspaceLayout
}
interface StoredRecord {
  readonly version?: 1
  readonly id: string
  readonly scope: string
  readonly updatedAt: number
  readonly snapshot: QueryWorkspaceSnapshot
}

export function createWorkspace(scope: string) {
  let snapshot: QueryWorkspaceSnapshot = {}
  let loadedStamp: number | undefined
  let available = true
  async function load(): Promise<QueryWorkspaceSnapshot> {
    try {
      const database = await openDatabase()
      try {
        const record = await request<StoredRecord | undefined>(database.transaction(storeName).objectStore(storeName).get(scope))
        loadedStamp = record?.updatedAt
        if (!record) return snapshot
        if (record.scope !== scope || Date.now() - record.updatedAt > maxAge || !validRecord(record)) {
          available = record.scope === scope && Date.now() - record.updatedAt > maxAge
          return snapshot
        }
        snapshot = sanitize(record.snapshot)
        return snapshot
      } finally { database.close() }
    } catch { available = false; return snapshot }
  }
  async function save(next: QueryWorkspaceSnapshot): Promise<boolean> {
    const record: StoredRecord = { version: 1, id: scope, scope, updatedAt: Math.max(Date.now(), (loadedStamp ?? 0) + 1), snapshot: sanitize(next) }
    if (!validRecord(record)) return false
    snapshot = record.snapshot
    try {
      const database = await openDatabase()
      try {
        const tx = database.transaction(storeName, 'readwrite')
        const store = tx.objectStore(storeName)
        const stored = await request<StoredRecord | undefined>(store.get(scope))
        const expired = stored && stored.scope === scope && Date.now() - stored.updatedAt > maxAge
        if (stored?.updatedAt !== loadedStamp || stored && !expired && (stored.scope !== scope || !validRecord(stored))) {
          available = false
          return false
        }
        const all = await request<StoredRecord[]>(store.getAll())
        const now = Date.now()
        for (const item of all) {
          if (item.id !== scope && Number.isFinite(item.updatedAt) && now - item.updatedAt > maxAge) store.delete(item.id)
        }
        if (!stored && all.filter(item => item.id !== scope && (!Number.isFinite(item.updatedAt) || now - item.updatedAt <= maxAge)).length >= maxRecords) {
          // Keep other tabs' recoverable work; surface capacity failure instead of evicting it silently.
          available = false
          return false
        }
        store.put(record)
        await transactionDone(tx)
        loadedStamp = record.updatedAt
      } finally { database.close() }
      available = true
      return true
    } catch { available = false; return false }
  }
  return { load, save, current: () => snapshot, clear: () => { snapshot = {} }, get available() { return available } }
}
function sanitize(value: QueryWorkspaceSnapshot): QueryWorkspaceSnapshot {
  const layout = value.layout ? {
    sidebarOpen: typeof value.layout.sidebarOpen === 'boolean' ? value.layout.sidebarOpen : undefined,
    variablesOpen: typeof value.layout.variablesOpen === 'boolean' ? value.layout.variablesOpen : undefined,
    sidebarWidth: bounded(value.layout.sidebarWidth, 176, 384),
    editorWidth: bounded(value.layout.editorWidth, 30, 70), variablesHeight: bounded(value.layout.variablesHeight, 80, 420),
    queryWrap: typeof value.layout.queryWrap === 'boolean' ? value.layout.queryWrap : undefined,
    variablesWrap: typeof value.layout.variablesWrap === 'boolean' ? value.layout.variablesWrap : undefined,
    responseWrap: typeof value.layout.responseWrap === 'boolean' ? value.layout.responseWrap : undefined,
    expandedGroups: Array.isArray(value.layout.expandedGroups) ? value.layout.expandedGroups.filter(item => typeof item === 'string').slice(0, 100) : undefined,
    sidebarScrollTop: bounded(value.layout.sidebarScrollTop, 0, 5_000_000),
  } : undefined
  const working = Object.fromEntries(Object.entries(value.working ?? {}).slice(0, 8).flatMap(([key, item]) =>
    /^(?:new:)?[0-9a-f-]{36}$/.test(key) && item && typeof item.name === 'string' && typeof item.querySource === 'string' &&
    typeof item.variablesSource === 'string' && new TextEncoder().encode(item.querySource).length <= 65536 &&
    new TextEncoder().encode(item.variablesSource).length <= 16384
      ? [[key, { name: item.name.slice(0, 100), queryId: key.startsWith('new:') ? null : key, querySource: item.querySource, variablesSource: item.variablesSource,
        baseVersion: Number.isSafeInteger(item.baseVersion) && item.baseVersion! > 0 ? item.baseVersion : null, updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : 0 }]] : []))
  const positions = Object.fromEntries(Object.entries(value.positions ?? {}).slice(0, 16).flatMap(([key, item]) =>
    /^(?:new:)?[0-9a-f-]{36}:(?:query|variables)$/.test(key) && item && ['anchor','head','top','left'].every(name => typeof item[name as keyof typeof item] === 'number' && Number.isFinite(item[name as keyof typeof item]))
      ? [[key, { anchor: Math.floor(bounded(item.anchor, 0, 65536)!), head: Math.floor(bounded(item.head, 0, 65536)!),
        top: bounded(item.top, 0, 5_000_000)!, left: bounded(item.left, 0, 5_000_000)! }]] : []))
  return { ...(layout ? { layout } : {}), working, positions,
    ...(typeof value.active === 'string' && /^(?:new:)?[0-9a-f-]{36}$/.test(value.active) ? { active: value.active } : {}) }
}
function bounded(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : undefined
}
function validRecord(record: StoredRecord): boolean {
  try {
    return (record.version === undefined || record.version === 1) &&
      Number.isSafeInteger(record.updatedAt) && record.updatedAt > 0 && record.snapshot &&
      typeof record.snapshot === 'object' && !Array.isArray(record.snapshot) &&
      record.scope === record.id && new TextEncoder().encode(JSON.stringify(record.snapshot)).byteLength <= 750_000
  } catch { return false }
}
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(databaseName, 1)
    open.onupgradeneeded = () => open.result.createObjectStore(storeName, { keyPath: 'id' })
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
}
function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { value.onsuccess = () => resolve(value.result); value.onerror = () => reject(value.error) })
}
function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error); transaction.onabort = () => reject(transaction.error) })
}
