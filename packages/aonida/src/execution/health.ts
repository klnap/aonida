import { progressChecks } from './progress.js'
import { declarationHint } from '../declaration-checks.js'
import { OperationError, errorCategory, isOperationError } from "../errors.js"
import type { DatabaseAdapter, MigrationStatus, OutboxStatus } from '../database/types.js'
import type { DiagnosticCheck, DiagnosticStatus, DevelopmentDiagnosticStatus } from '../contracts/dashboard/diagnostics.js'
export type { DiagnosticCheck, DiagnosticStatus, DevelopmentDiagnosticStatus } from '../contracts/dashboard/diagnostics.js'
import { relative } from 'node:path'

/** Operational evidence, never configuration alone. `unknown` means it could not be determined, not that it is fine. */
export interface AppDiagnostics {
  readonly process: 'available'
  /** From a bounded trivial query. */
  readonly database: 'available' | 'unavailable' | 'unconfigured' | 'unknown'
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
  /** Evidence from persistent worker leases; this does not assert serverless scheduler availability. */
  readonly worker: { readonly state: 'disabled' | 'active' | 'stale' | 'none' | 'unavailable' | 'unknown'; readonly active?: number; readonly stale?: number }
  /** Webhook dispatcher availability is not probed; use the persisted delivery status. */
  readonly dispatcher: 'unknown'
  readonly development?: DevelopmentDiagnosticStatus
  /** One normalized, bounded view used by CLI, Management API, Dashboard and MCP. */
  readonly checks: readonly DiagnosticCheck[]
}

/** Only controlled summaries cross diagnostic boundaries. Source text and exception messages are private. */
export function diagnosticFromError(error: unknown, root?: string, phase?: DiagnosticCheck['phase']): DiagnosticCheck {
  try { return describeFailure(error, root, phase) }
  catch { return describeFailure(undefined) }
}

function describeFailure(error: unknown, root?: string, phase?: DiagnosticCheck['phase']): DiagnosticCheck {
  type Failure = { name?: string; code?: string; cause?: unknown; stack?: string; message?: string; position?: { file: string; line: number; column: number }; errors?: unknown[] }
  const chain: Failure[] = []
  for (let next = error; next && typeof next === 'object' && chain.length < 5 && !chain.includes(next);) {
    const item = next as Failure
    chain.push(item)
    next = item.cause ?? (Array.isArray(item.errors) ? item.errors[0] : undefined)
  }
  const known = chain.find(isOperationError)
  const hint = root && known ? declarationHint(known) : undefined
  const moduleFailure = root && (known?.code === 'MISSING_DEPENDENCY' || known?.code === 'MODULE_CYCLE')
    ? known.message.replace(/^\[[A-Z_]+\] /, '').match(/^(?:Missing module dependency|Disabled module dependency|Circular module dependency): ((?:content-transfer|[a-z][A-Za-z0-9]{0,63})(?: -> (?:content-transfer|[a-z][A-Za-z0-9]{0,63})){1,15})\./)?.[1]
    : undefined
  const dependencyChain = moduleFailure?.split(' -> ')
  const syntax = chain.find(item => item.name === 'BuildMessage' || item.name === 'SyntaxError')
  const connection = chain.find(item => ['ECONNREFUSED','ETIMEDOUT','ENOTFOUND','ECONNRESET','EAI_AGAIN','28P01'].includes(item.code ?? ''))
  const code = known?.code ?? (chain.some(item => item.code === 'ERR_MODULE_NOT_FOUND' || item.code === 'MODULE_NOT_FOUND') ? 'IMPORT_FAILED'
    : syntax ? 'SOURCE_SYNTAX_ERROR' : connection ? connection.code === '28P01' ? 'DATABASE_CONNECTION_ERROR' : 'CONNECTION_UNAVAILABLE'
    : chain.some(item => item.code === 'EADDRINUSE') ? 'ADDRESS_IN_USE'
    : chain.some(item => item.code === 'DATABASE_OPERATION_ERROR') ? 'DATABASE_OPERATION_ERROR'
    : chain.some(item => item.name === 'AbortError') ? 'CANCELLED' : 'APPLICATION_ERROR')
  // Only surface exact, static declaration diagnostics during local project inspection.
  const workflow = root && code === 'APPLICATION_ERROR' && error instanceof TypeError ? [
    'Expected a stable dotted name, schemas and handler.',
    'Declare a bounded external or idempotent Step with an output schema.',
    'Declare a positive workflow version and explicit durable access.',
    'Invalid scheduled workflow input.',
    'Workflow signals require durable events and stable fields.',
  ].find(message => message === error.message) : undefined
  const storageField = root && code === 'UNSUPPORTED_FIELD_STORAGE'
    ? known?.message.match(/^(?:\[UNSUPPORTED_FIELD_STORAGE\] )?PostgreSQL cannot persist mixed localization inside (?:array|blocks) field "([\w.\[\]-]{1,200})"; child "[\w.\[\]-]{1,200}" must use the same localization setting\.$/)?.[1]
    : undefined
  const selectField = root && code === 'INVALID_FIELD'
    ? known?.message.match(/^(?:\[INVALID_FIELD\] )?Select options at "([\w.\[\]-]{1,200})" need non-empty labels and unique non-empty values\.$/)?.[1]
    : undefined
  const category = errorCategory(code)
  const schema = category === 'schema' || code === 'MODEL_NOT_FOUND'
  const config = schema || category === 'configuration' || code === 'IMPORT_FAILED' || code === 'SOURCE_SYNTAX_ERROR'
  const migration = category === 'migration'
  const database = category === 'persistence' || code === 'DATABASE_CONNECTION_ERROR'
  const status = config || migration ? 'misconfigured' : database || category === 'unavailable' || code === 'ADDRESS_IN_USE' ? 'unavailable' : 'unknown'
  const message = code === 'SOURCE_SYNTAX_ERROR' ? 'The project source could not be parsed.'
    : code === 'IMPORT_FAILED' ? 'A project import could not be resolved.'
    : code === 'ADDRESS_IN_USE' ? 'The configured listening address is in use.'
    : migration ? 'The database schema or migration history is incompatible.'
    : code === 'CONNECTION_UNAVAILABLE' ? 'A configured service could not be reached.'
    : database ? 'The database operation failed. Connection details withheld.'
    : schema ? 'The model declaration could not be compiled.'
    : config ? 'The application configuration is invalid.'
    : code === 'CANCELLED' ? 'The operation was cancelled.' : 'The application operation failed. Exception details withheld.'
  const remediation = storageField ? 'Use the same localization setting for the container and its children, then regenerate and review the migration.'
    : code === 'UNSUPPORTED_FIELD_STORAGE' ? 'Check the field storage shape against the PostgreSQL adapter before generating a migration.'
    : selectField ? 'Use option objects with non-empty labels and unique non-empty values, then rerun config:validate.'
    : workflow ? 'Check Workflow and Step declarations, then rerun config:validate.'
    : code === 'IMPORT_FAILED' ? 'Check import paths, file casing and installed package exports.'
    : code === 'SOURCE_SYNTAX_ERROR' ? 'Correct the syntax and rerun config:validate.'
    : code === 'ADDRESS_IN_USE' ? 'Check PORT and the existing process before starting another instance.'
    : migration ? 'Check aonida migration:status and apply only reviewed forward-only migrations.'
    : code === 'CONNECTION_UNAVAILABLE' ? 'Check the configured service address, network and service readiness.'
    : database ? 'Check database connectivity and credentials, then rerun Doctor.'
    : code === 'MISSING_DEPENDENCY' ? 'Register the required module or correct modules.required.'
    : code === 'MODULE_CYCLE' ? 'Remove a dependency edge from the reported cycle.'
    : code === 'DUPLICATE_MODEL' ? 'Register the model once, either directly or through its owning module.'
    : code === 'MODEL_NOT_FOUND' ? 'Check the referenced model ID and register its owning module.'
    : code === 'UNKNOWN_FIELD_TYPE' ? 'Register the field definition in a configured module.'
    : config ? 'Check app.config.ts and the indicated declaration, then rerun config:validate.'
    : 'Inspect the failing phase and run aonida doctor --json before retrying.'
  const positions = chain.flatMap(item => {
    if (item.position?.file) return [item.position]
    if (typeof item.stack !== 'string') return []
    return item.stack.slice(0, 12000).split('\n').slice(1, 24).flatMap(line => {
      const match = line.match(/(?:^\s*at |\()(?:file:\/\/)?(\/[^()]+):(\d+):(\d+)\)?$/)
      return match ? [{ file: match[1]!, line: Number(match[2]), column: Number(match[3]) }] : []
    })
  })
  const frames = root ? positions.flatMap(({ file, line, column }) => {
    const path = relative(root, file).replaceAll('\\', '/')
    if (!/^[\w./ -]{1,240}\.[cm]?[jt]sx?$/.test(path) || /(^|\/)(\.\.|node_modules|\.aonida)\//.test(path) ||
      !Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) return []
    return [{ file: path, line, column }]
  }).slice(0, 5) : []
  const location = frames[0]
  const detail = known?.message.slice(0, 500).replace(/^\[[A-Z_]+\] /, '')
  // Allow only fixed startup messages and bounded declaration templates. Never echo validator text.
  const startup = root && code === 'INVALID_CONFIG' ? [
    'Production requires authentication.baseURL or AUTH_BASE_URL with the public HTTPS origin.',
    'The authentication base URL must be an absolute HTTP(S) origin.',
    'The authentication base URL must be an HTTP(S) origin without credentials or a path; production requires HTTPS.',
    'Production LocalStorage requires an explicitly configured durable filesystem provider.',
    'Production authentication requires AONIDA_AUTH_SECRET (at least 32 random characters).',
    'AONIDA_AUTH_SECRET must contain at least 32 characters.',
  ].find(message => message === detail) : undefined
  const configurationMessages = [
    'Unknown declaration property.',
    'Expected an object declaration.',
    'Run aonida build before starting the application.',
    'Run this command from the project directory containing app.config.ts.',
    'app.config.ts requires a default configuration export.',
    'app.config.ts must define a models array.',
    'Combined login requires email delivery and operator proofing without alternative authentication paths.',
    'Production login requires authentication.requireEmailCode: true, a delivering email provider and authentication.authorizePasswordRecovery.',
    'Invalid email provider configuration.',
    'Email adapters must provide a name, delivers flag, and send function.',
    'Invalid storage provider configuration.',
  ]
  const declaration = detail && (configurationMessages.includes(detail) ||
    !['MISSING_DEPENDENCY', 'MODULE_CYCLE'].includes(code) && /^(?:Model id "[\w-]+" (?:is registered more than once|from module "[\w-]+" conflicts with an existing model)|Field "[\w.\[\]-]+" references missing model "[\w-]+"|Invalid configuration for field "[\w.\[\]-]+"|Unknown field type "[\w-]+" at [\w.\[\]-]+|Set DATABASE_URL and pass it as database.url in app.config.ts|database.url must (?:be a PostgreSQL connection URL|use postgres:\/\/ or postgresql:\/\/))\.$/.test(detail)) ? detail : undefined
  const dependencyMessage = moduleFailure && known
    ? known.message.replace(/^\[[A-Z_]+\] /, '').split('.', 1)[0] + '.'
    : undefined
  return { code, severity: 'error', capability: 'application', status, message: dependencyMessage ?? startup ?? declaration ?? workflow ?? message, remediation,
    ...hint,
    ...(phase ? { phase } : {}),
    ...(dependencyChain?.[0] ? { owner: dependencyChain[0], declarationPath: 'modules.required', dependencyChain } : {}),
    ...(storageField ? { subject: storageField } : {}),
    ...(selectField ? { subject: selectField } : {}),
    ...(location ? { location } : {}), ...(connection?.code ? { causeCode: connection.code } : {}),
    ...(frames.length && process.env.NODE_ENV !== 'production' ? { frames } : {}) }
}

export interface Readiness { readonly ready: boolean; readonly reason?: 'database-unavailable' | 'schema-incompatible' }

export interface HealthDependencies {
  readonly database: DatabaseAdapter | undefined
  readonly searchRequested?: boolean
  readonly referenceIndexes?: ReturnType<typeof import('../application/app-services.js').referenceIndexProbe>
  readonly storageConfigured: boolean
  readonly storagePurposes?: readonly string[]
  readonly translationConfigured: boolean
  readonly emailDeliveryAvailable?: boolean
  readonly mediaProcessingConfigured?: boolean
  readonly uploadTransportConfigured?: boolean
  readonly registeredModules?: number
  readonly moduleChecks?: readonly DiagnosticCheck[]
  readonly registeredWorkflows?: number
  readonly registeredJobs?: readonly string[]
  readonly importExportConfigured?: boolean
  readonly backgroundImportExportConfigured?: boolean
}

const probeMs = 3_000
const overdueSeconds = 600

export function bounded<T>(work: Promise<T>): Promise<T> {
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

export async function collectDiagnostics(dependencies: HealthDependencies): Promise<AppDiagnostics> {
  const { database } = dependencies
  const base = { process: 'available', storage: dependencies.storageConfigured ? 'configured' : 'unconfigured', translation: dependencies.translationConfigured ? 'configured' : 'unconfigured', dispatcher: 'unknown' } as const
  if (!database) return { ...base, database: 'unconfigured', schema: 'unknown', project: 'unknown', migrations: { state: 'unavailable', detail: 'No database is configured.' }, outbox: { state: 'unconfigured' }, worker: { state: 'disabled' }, checks: [
    check('database', 'unavailable', 'Database is not configured.', 'Configure database.url.'),
    ...(dependencies.moduleChecks ?? []),
    ...optionalProviderChecks(dependencies),
    check('storage', dependencies.storageConfigured ? 'unknown' : 'disabled', dependencies.storageConfigured
      ? `Storage is configured for ${[...(dependencies.storagePurposes ?? [])].sort().join(', ') || 'unnamed'} purpose(s). Configuration alone does not establish reachability.`
      : 'Storage is intentionally not configured.'), check('translation', 'disabled', 'Translation is not configured.'),
    check('email', dependencies.emailDeliveryAvailable ? 'unknown' : 'disabled', dependencies.emailDeliveryAvailable ? 'Email delivery is configured but not probed.' : 'No delivering email adapter is configured.'),
    check('import-export', dependencies.importExportConfigured ? 'unknown' : 'disabled', dependencies.importExportConfigured
      ? 'Import/export is registered; operations require current authorization and database availability.' : 'Import/export is not registered.'),
    check('background-import-export', dependencies.backgroundImportExportConfigured ? 'unknown' : 'disabled', dependencies.backgroundImportExportConfigured
      ? 'Persistent background import/export is configured; worker execution is reported separately.' : 'Background import/export requires persistent Jobs and private, durable storage.'),
    check('authentication', 'unknown', 'Authentication readiness is not verified without an initialized application.'),
    check('queue', 'disabled', 'No database-backed queue is configured.'), check('scheduling', 'disabled', 'Scheduling is not configured.'),
    check('outbox', 'disabled', 'Transactional Outbox is not configured.'), check('worker', 'disabled', 'No persistent Jobs capability is configured.'),
  ] }
  let reachable: boolean | undefined = typeof database.operations?.ping === 'function' ? true : undefined
  try { if (reachable === true) await bounded(database.operations!.ping()) } catch { reachable = false }
  if (reachable === false) return { ...base, database: 'unavailable', schema: 'unknown', project: 'unknown', migrations: { state: 'unavailable', detail: 'The database is unavailable.' }, outbox: { state: database.outbox ? 'unavailable' : 'unconfigured' }, worker: { state: database.jobs ? 'unknown' : 'disabled' }, checks: [
    check('database', 'unavailable', 'The database is unavailable.', 'Check database connectivity and credentials.'),
    ...(dependencies.moduleChecks ?? []),
    check('schema', 'unknown', 'Schema state could not be checked while the database was unavailable.'),
    ...optionalProviderChecks(dependencies),
    check('storage', dependencies.storageConfigured ? 'unknown' : 'disabled', dependencies.storageConfigured
      ? `Storage is configured for ${[...(dependencies.storagePurposes ?? [])].sort().join(', ') || 'unnamed'} purpose(s). Configuration alone does not establish reachability.`
      : 'Storage is intentionally not configured.'),
    check('translation', dependencies.translationConfigured ? 'unknown' : 'disabled', dependencies.translationConfigured
      ? 'Translation is configured; no external provider call was made.' : 'Translation is intentionally not configured.'),
    check('email', dependencies.emailDeliveryAvailable ? 'unknown' : 'disabled', dependencies.emailDeliveryAvailable
      ? 'A delivering email adapter is configured; recipient delivery is not probed.' : 'No delivering email adapter is configured.'),
    check('import-export', dependencies.importExportConfigured ? 'unknown' : 'disabled', dependencies.importExportConfigured
      ? 'Import/export is registered; operations require database availability.' : 'Import/export is not registered.'),
    check('background-import-export', dependencies.backgroundImportExportConfigured ? 'unknown' : 'disabled', dependencies.backgroundImportExportConfigured
      ? 'Persistent background import/export is configured; worker execution is reported separately.' : 'Background import/export requires persistent Jobs and private, durable storage.'),
    check('queue', database.jobs ? 'unavailable' : 'disabled', database.jobs ? 'Queue connectivity could not be checked.' : 'No database-backed queue is configured.'),
    check('references', 'unknown', 'Reference-index readiness could not be checked while the database was unavailable.'),
    check('search', 'unknown', 'Search readiness could not be checked while the database was unavailable.'),
    check('worker', 'unknown', 'Worker availability is not currently verifiable; no worker heartbeat is registered.'),
    check('outbox', database.outbox ? 'unavailable' : 'disabled', database.outbox ? 'Outbox state could not be checked.' : 'Transactional Outbox is not configured.'),
  ] }

  let schema: AppDiagnostics['schema'] = 'unknown'
  let project: AppDiagnostics['project'] = 'unknown'
  try {
    const state = database.localization ? await bounded(database.localization.read()) : undefined
    if (state) { schema = 'available'; project = state.initialized ? 'initialized' : 'uninitialized' }
  } catch (error) { schema = error instanceof OperationError && error.code === 'DATABASE_MIGRATION_ERROR' ? 'incompatible' : 'unavailable' }

  let migrations: MigrationStatus = { state: 'unavailable', detail: 'The adapter cannot report migration status.' }
  try { if (database.operations) migrations = await bounded(database.operations.migrationStatus()) } catch { migrations = { state: 'unavailable', detail: 'Migration status could not be read.' } }

  let outbox: AppDiagnostics['outbox'] = { state: 'unconfigured' }
  if (database.outbox) {
    try {
      const status = await bounded(database.outbox.status())
      const failed = status.rejected.count + status.exhausted.count > 0
      const overdue = (status.oldestDueSeconds ?? 0) > overdueSeconds
      outbox = { state: failed || overdue ? 'degraded' : 'available', ...status }
    } catch { outbox = { state: 'unavailable' } }
  }
  let queueState: DiagnosticStatus = database.jobs ? 'unknown' : 'disabled'
  if (database.jobs?.probeQueue) {
    try { await bounded(database.jobs.probeQueue()); queueState = 'healthy' }
    catch { queueState = 'unavailable' }
  } else if (database.jobs && typeof database.jobs.list === 'function') {
    try { await bounded(database.jobs.list({ pagination: { mode: 'page', page: 1, limit: 1, offset: 0, total: false } })); queueState = 'healthy' }
    catch { queueState = 'unavailable' }
  }
  let worker: AppDiagnostics['worker'] = { state: database.jobs ? 'unknown' : 'disabled' }
  if (database.jobs?.workerStatus) {
    try {
      const status = await bounded(database.jobs.workerStatus())
      worker = { state: status.active > 0 ? 'active' : status.stale > 0 ? 'stale' : 'none', ...status }
    } catch { worker = { state: 'unavailable' } }
  }
  let referenceState: DiagnosticStatus = 'unknown'
  let incompleteModel: string | undefined
  if (dependencies.referenceIndexes) try {
    const result = await bounded(dependencies.referenceIndexes())
    referenceState = result.status
    if (result.status === 'degraded') incompleteModel = result.model
  } catch { referenceState = 'unavailable' }
  const search = await searchReadiness(database, dependencies.searchRequested)
  const workflowChecks: DiagnosticCheck[] = []
  if (dependencies.registeredWorkflows) {
    try {
      const blocked = await bounded(database.transaction(async tx => {
        if (!tx.workflows) throw new Error('Workflow storage unavailable.')
        return tx.workflows.needsAttention()
      }))
      workflowChecks.push(check('workflows', blocked ? 'degraded' : 'healthy', blocked
        ? 'Workflow runs need attention. Inspect action outcomes and compensation progress. Reconcile uncertain invocations before retrying.'
        : 'Workflow storage is readable. Worker availability is reported separately.'))
    } catch { workflowChecks.push(check('workflows','unavailable','Workflow storage is unreadable. Check native migrations.')) }
  }
  const checks = [
    ...workflowChecks,
    ...await progressChecks(database, dependencies.registeredJobs, overdueSeconds, bounded, diagnosticCheck),
    ...(dependencies.moduleChecks ?? []),
    check('modules', 'healthy', `${dependencies.registeredModules ?? 0} application modules were registered and validated.`),
    check('database', reachable === true ? 'healthy' : 'unknown', reachable === true ? 'PostgreSQL accepted a bounded readiness query.' : 'The database adapter does not provide a bounded connectivity probe.'),
    check('schema', schema === 'available' ? 'healthy' : schema === 'incompatible' ? 'misconfigured' : schema === 'unavailable' ? 'unavailable' : 'unknown', schema === 'available' ? 'The application schema is readable.' : schema === 'incompatible' ? 'The application schema is incompatible with the installed models.' : 'Schema health could not be established.', schema === 'incompatible' ? 'Review and apply the generated forward-only migrations.' : undefined),
    check('migrations', migrations.state === 'up-to-date' ? 'healthy' : migrations.state === 'pending' || migrations.state === 'incompatible' ? 'misconfigured' : migrations.state === 'unavailable' ? 'unavailable' : 'unknown', `Migration state: ${migrations.state}.`, migrations.state === 'pending' ? 'Review pending migrations, then run aonida migrate.' : migrations.state === 'incompatible' ? 'Compare the migration journal with the applied history; restore missing history entries or resolve the schema with a reviewed forward-only migration.' : migrations.state === 'unavailable' ? 'Check the migration manifest and database connectivity.' : undefined),
    check('storage', dependencies.storageConfigured ? 'unknown' : 'disabled', dependencies.storageConfigured
      ? `Storage is configured for ${[...(dependencies.storagePurposes ?? [])].sort().join(', ') || 'unnamed'} purpose(s). Configuration alone does not establish reachability.`
      : 'Storage is intentionally not configured.'),
    check('translation', dependencies.translationConfigured ? 'unknown' : 'disabled', dependencies.translationConfigured ? 'Translation is configured; no external provider call was made.' : 'Translation is intentionally not configured.'),
    check('email', dependencies.emailDeliveryAvailable ? 'unknown' : 'disabled', dependencies.emailDeliveryAvailable ? 'A delivering email adapter is configured; recipient delivery is not probed.' : 'No delivering email adapter is configured.'),
    ...optionalProviderChecks(dependencies),
    check('import-export', dependencies.importExportConfigured ? 'unknown' : 'disabled', dependencies.importExportConfigured
      ? 'Import/export is registered; operations require current authorization and database availability.' : 'Import/export is not registered.'),
    check('background-import-export', dependencies.backgroundImportExportConfigured ? 'unknown' : 'disabled', dependencies.backgroundImportExportConfigured
      ? 'Persistent background import/export is configured; worker execution is reported separately.' : 'Background import/export requires persistent Jobs and private, durable storage.'),
    check('authentication', 'unknown', 'Authentication and administrator provisioning are checked by the protected Management diagnostics endpoint.'),
    check('queue', queueState, queueState === 'healthy' ? 'A bounded read against persistent job state succeeded; worker availability is reported separately.' : queueState === 'unavailable' ? 'The configured persistent job store could not be queried.' : queueState === 'disabled' ? 'No persistent job queue capability is configured.' : 'The queue is configured, but this adapter does not provide a bounded queue readiness probe.', queueState === 'unavailable' ? 'Check the Jobs schema and database connectivity, then rerun Doctor.' : undefined),
    search,
    check('references', referenceState, referenceState === 'healthy' ? 'Reference indexes for models that declare references are marked current.' : referenceState === 'degraded' ? `The reference index for ${incompleteModel} is incomplete. Integrity checks fall back to a bounded scan of authoritative records.` : referenceState === 'disabled' ? 'No model declares reference fields.' : referenceState === 'unavailable' ? 'Reference-index readiness could not be read.' : 'Reference-index readiness was not checked.', referenceState === 'degraded' ? `Run bun run aonida references:reindex ${incompleteModel}, then rerun Doctor.` : undefined),
    check('scheduling', database.jobs ? 'unknown' : 'disabled', database.jobs ? 'Persistent schedules are configured; actual worker execution is not proven.' : 'Scheduling is not configured.'),
    check('outbox', outbox.state === 'available' ? 'healthy' : outbox.state === 'degraded' ? 'degraded' : outbox.state === 'unavailable' ? 'unavailable' : 'disabled', outbox.state === 'available' ? 'Transactional Outbox has no overdue or terminal deliveries.' : outbox.state === 'degraded' ? 'Transactional Outbox has overdue or terminal deliveries.' : outbox.state === 'unavailable' ? 'Transactional Outbox state could not be read.' : 'Transactional Outbox is not configured.', outbox.state === 'degraded' ? 'Inspect Outbox failures and retry or resolve the affected deliveries.' : undefined),
    check('worker', worker.state === 'active' ? 'healthy' : worker.state === 'stale' ? 'degraded' : worker.state === 'none' ? 'unknown' : worker.state === 'disabled' ? 'disabled' : worker.state === 'unavailable' ? 'unavailable' : 'unknown',
      worker.state === 'active' ? `${worker.active} persistent Jobs worker(s) have current heartbeats.`
        : worker.state === 'stale' ? `No persistent Jobs worker is active; ${worker.stale} worker heartbeat(s) expired within the last day.`
          : worker.state === 'none' ? 'The job store is available, but no persistent Jobs worker heartbeat is present. A scheduled serverless invocation is not measured by this check.'
            : worker.state === 'disabled' ? 'No persistent Jobs capability is configured.'
              : worker.state === 'unavailable' ? 'The job store is reachable, but worker heartbeat status could not be read.'
                : 'Worker availability is not verifiable from this database adapter.',
      worker.state === 'stale' ? 'Run `aonida jobs:worker` on a persistent host, or verify the configured bounded serverless invocation separately.' : undefined),
  ]
  return { ...base, database: reachable === true ? 'available' : 'unknown', schema, project, migrations, outbox, worker, checks }
}

function optionalProviderChecks(dependencies: HealthDependencies): DiagnosticCheck[] {
  return [
    check('media-processing', dependencies.mediaProcessingConfigured ? 'unknown' : 'disabled', dependencies.mediaProcessingConfigured
      ? 'An explicit server-side media processor is configured; no media was processed.'
      : 'Server-side media processing is disabled; browser processing remains available.'),
    check('upload-transport', dependencies.uploadTransportConfigured ? 'unknown' : 'disabled', dependencies.uploadTransportConfigured
      ? 'An external upload transport is configured; no upload was started.'
      : 'No external upload transport is configured; the native upload path remains available.'),
  ]
}

async function searchReadiness(database: DatabaseAdapter, requested?: boolean): Promise<DiagnosticCheck> {
  const repair = 'Run bun run aonida search:status --json. Follow search.md#provision-and-recover and preserve the rebuild scope.'
  if (requested === undefined) return check('search', 'unknown', 'Search readiness was not checked.')
  if (!database.operations?.searchStatus) return requested
    ? check('search', 'unavailable', 'This adapter cannot inspect the search projection.', repair)
    : check('search', 'disabled', 'Search was not requested.')
  try {
    const state = await bounded(database.operations.searchStatus(requested))
    if (!state) return check('search', 'disabled', 'Search was not requested and no projection is installed.')
    if (!state.prepared) return check('search', 'degraded', 'Search is not prepared for the current schema and environment.', repair)
    const ready = state.ready && state.pending === 0
    const scope = state.model && /^[a-zA-Z][a-zA-Z0-9_-]{0,127}$/.test(state.model) ? ' Model: ' + state.model + '.' : ''
    return check('search', ready ? 'healthy' : 'degraded',
      `Search is prepared. Ready: ${state.ready}. Pending sources: ${state.pending}.${scope}`, ready ? undefined : repair)
  } catch {
    return check('search', 'unavailable', 'Search readiness could not be read.', repair)
  }
}

export function diagnosticCheck(capability: string, status: DiagnosticStatus, message: string, remediation?: string, code?: string): DiagnosticCheck {
  const severity = status === 'unavailable' || status === 'misconfigured' ? 'error' : status === 'degraded' ? 'warning' : 'info'
  return { code: code ?? `${capability.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_${status.toUpperCase()}`, severity, capability, status, message, ...(remediation ? { remediation } : {}) }
}

export function moduleDependencyChecks(modules: readonly { readonly name: string; readonly modules?: { readonly required?: readonly string[]; readonly optional?: readonly string[] } }[]): DiagnosticCheck[] {
  const registered = new Set(modules.map(module => module.name))
  return modules.flatMap(module => [
    ...(module.modules?.required ?? []).map(name => {
      const available = registered.has(name)
      return { ...check('module-dependency', available ? 'healthy' : 'misconfigured',
        available ? `${module.name} requires registered module ${name}.` : `${module.name} requires missing module ${name}.`,
        available ? undefined : `Register ${name} or remove it from ${module.name}'s modules.required declaration.`,
        available ? 'MODULE_DEPENDENCY_AVAILABLE' : 'MISSING_DEPENDENCY'),
        owner: module.name, declarationPath: 'modules.required', dependencyChain: [module.name, name], evidence: 'declared' as const }
    }),
    ...(module.modules?.optional ?? []).map(name => {
      const available = registered.has(name)
      return { ...check('module-dependency', available ? 'healthy' : 'disabled',
        available ? `${module.name} optionally uses registered module ${name}.` : `${module.name} has an optional dependency on absent module ${name}; unrelated work remains available.`,
        available ? undefined : `Register ${name} only if ${module.name} needs that capability.`,
        available ? 'MODULE_OPTIONAL_AVAILABLE' : 'OPTIONAL_DEPENDENCY_ABSENT'),
        owner: module.name, declarationPath: 'modules.optional', dependencyChain: [module.name, name], evidence: 'declared' as const }
    }),
  ])
}

const check = diagnosticCheck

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
