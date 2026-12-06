import { OperationError } from './errors.js'
import type { DatabaseAdapter, MigrationStatus, OutboxStatus } from './database/types.js'

/** Operational evidence, never configuration alone. `unknown` means it could not be determined, not that it is fine. */
export interface RuntimeDiagnostics {
  readonly process: 'available'
  /** From a bounded trivial query. */
  readonly database: 'available' | 'unavailable' | 'unconfigured'
  /** From reading the project registry: `incompatible` means a required table or column is missing. */
  readonly schema: 'available' | 'incompatible' | 'unavailable' | 'unknown'
  readonly project: 'initialized' | 'uninitialized' | 'unknown'
  /** Needs the application's migration manifest; `unavailable` when it was not supplied or cannot be read. */
  readonly migrations: MigrationStatus
  /** Storage adapters and the media database are wired; their availability is not probed. */
  readonly storage: 'configured' | 'unconfigured'
  /** An adapter is wired; the provider is never called. */
  readonly translation: 'configured' | 'unconfigured'
  /** Persisted queue state. `degraded` means terminal failures exist or due deliveries are overdue. */
  readonly outbox: { readonly state: 'unconfigured' | 'available' | 'degraded' | 'unavailable' } & Partial<OutboxStatus>
  /** A dispatcher is an external process; only its persisted effects are visible here. */
  readonly dispatcher: 'unknown'
}

export interface Readiness { readonly ready: boolean; readonly reason?: 'database-unavailable' | 'schema-incompatible' }

export interface HealthDependencies {
  readonly database: DatabaseAdapter | undefined
  readonly storageConfigured: boolean
  readonly translationConfigured: boolean
}

const probeMs = 3_000
const overdueSeconds = 600

function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('probe timed out')), probeMs) })]).finally(() => clearTimeout(timer))
}

/** Database reachable and its schema readable. An uninitialized project is ready: it is waiting for first-run setup. */
export async function checkReadiness(dependencies: HealthDependencies): Promise<Readiness> {
  const { database } = dependencies
  if (!database) return { ready: true }
  try { await bounded(database.operations ? database.operations.ping() : Promise.resolve()) }
  catch { return { ready: false, reason: 'database-unavailable' } }
  if (!database.localization) return { ready: true }
  try { await bounded(database.localization.read()); return { ready: true } }
  catch (error) { return { ready: false, reason: error instanceof OperationError && error.code === 'DATABASE_MIGRATION_ERROR' ? 'schema-incompatible' : 'database-unavailable' } }
}

export async function collectDiagnostics(dependencies: HealthDependencies): Promise<RuntimeDiagnostics> {
  const { database } = dependencies
  const base = { process: 'available', storage: dependencies.storageConfigured ? 'configured' : 'unconfigured', translation: dependencies.translationConfigured ? 'configured' : 'unconfigured', dispatcher: 'unknown' } as const
  if (!database) return { ...base, database: 'unconfigured', schema: 'unknown', project: 'unknown', migrations: { state: 'unavailable', detail: 'No database is configured.' }, outbox: { state: 'unconfigured' } }
  let reachable = true
  try { if (database.operations) await bounded(database.operations.ping()) } catch { reachable = false }
  if (!reachable) return { ...base, database: 'unavailable', schema: 'unknown', project: 'unknown', migrations: { state: 'unavailable', detail: 'The database is unavailable.' }, outbox: { state: database.outbox ? 'unavailable' : 'unconfigured' } }

  let schema: RuntimeDiagnostics['schema'] = 'unknown'
  let project: RuntimeDiagnostics['project'] = 'unknown'
  try {
    const state = database.localization ? await bounded(database.localization.read()) : undefined
    if (state) { schema = 'available'; project = state.initialized ? 'initialized' : 'uninitialized' }
  } catch (error) { schema = error instanceof OperationError && error.code === 'DATABASE_MIGRATION_ERROR' ? 'incompatible' : 'unavailable' }

  let migrations: MigrationStatus = { state: 'unavailable', detail: 'The adapter cannot report migration status.' }
  try { if (database.operations) migrations = await bounded(database.operations.migrationStatus()) } catch { migrations = { state: 'unavailable', detail: 'Migration status could not be read.' } }

  let outbox: RuntimeDiagnostics['outbox'] = { state: 'unconfigured' }
  if (database.outbox) {
    try {
      const status = await bounded(database.outbox.status())
      const failed = status.rejected.count + status.exhausted.count > 0
      const overdue = (status.oldestDueSeconds ?? 0) > overdueSeconds
      outbox = { state: failed || overdue ? 'degraded' : 'available', ...status }
    } catch { outbox = { state: 'unavailable' } }
  }
  return { ...base, database: 'available', schema, project, migrations, outbox }
}

/** Framework-independent probe handler for `/health/live` and `/health/ready`. Responses are minimal and never cached. */
export function createHealthHandler(readiness: () => Promise<Readiness>): (request: Request) => Promise<Response> {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
  return async request => {
    const { pathname } = new URL(request.url)
    if (request.method !== 'GET' && request.method !== 'HEAD') return Response.json({ status: 'method-not-allowed' }, { status: 405, headers: { ...headers, Allow: 'GET, HEAD' } })
    if (pathname.endsWith('/live')) return Response.json({ status: 'ok' }, { headers })
    if (pathname.endsWith('/ready')) {
      const result = await readiness().catch(() => ({ ready: false }))
      return Response.json({ status: result.ready ? 'ready' : 'unavailable' }, { status: result.ready ? 200 : 503, headers })
    }
    return Response.json({ status: 'not-found' }, { status: 404, headers })
  }
}
