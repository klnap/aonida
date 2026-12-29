import { describe, expect, test } from 'vite-plus/test'
import { OperationError } from '../errors.js'
import { collectDiagnostics, diagnosticFromError, moduleDependencyChecks } from './health.js'

describe('shared runtime diagnostics', () => {
  test('only explains exact workflow declaration failures in local inspection', () => {
    const message = 'Declare a positive workflow version and explicit durable access.'
    const error = new TypeError(message)
    expect(diagnosticFromError(error, process.cwd())).toMatchObject({
      code: 'APPLICATION_ERROR', message, remediation: expect.stringContaining('Workflow'),
    })
    expect(diagnosticFromError(error).message).not.toContain(message)
    expect(JSON.stringify(diagnosticFromError(new TypeError(message + ' submitted-value'), process.cwd()))).not.toContain('submitted-value')
  })

  test('identifies mixed localization during migration generation without exposing arbitrary details', () => {
    const error = new OperationError('UNSUPPORTED_FIELD_STORAGE', 'PostgreSQL cannot persist mixed localization inside array field "story.parts"; child "parts.title" must use the same localization setting.')
    expect(diagnosticFromError(error, process.cwd())).toMatchObject({
      subject: 'story.parts', remediation: expect.stringContaining('same localization'),
    })
    expect(diagnosticFromError(error).subject).toBeUndefined()
    const other = new OperationError('UNSUPPORTED_FIELD_STORAGE', 'submitted-value')
    expect(JSON.stringify(diagnosticFromError(other, process.cwd()))).not.toContain('submitted-value')
  })

  test('identifies invalid select options without returning their values', () => {
    const error = new OperationError('INVALID_FIELD', 'Select options at "article.kind" need non-empty labels and unique non-empty values.')
    expect(diagnosticFromError(error, process.cwd())).toMatchObject({
      code: 'INVALID_FIELD', subject: 'article.kind', remediation: expect.stringContaining('option objects'),
    })
    expect(diagnosticFromError(error).subject).toBeUndefined()
  })

  test('attaches required and absent optional module dependencies to their declaring owner', () => {
    expect(moduleDependencyChecks([
      { name: 'orders', modules: { required: ['inventory'], optional: ['mail'] } },
      { name: 'inventory' },
    ])).toMatchObject([
      { code: 'MODULE_DEPENDENCY_AVAILABLE', owner: 'orders', declarationPath: 'modules.required', dependencyChain: ['orders', 'inventory'], status: 'healthy' },
      { code: 'OPTIONAL_DEPENDENCY_ABSENT', owner: 'orders', declarationPath: 'modules.optional', dependencyChain: ['orders', 'mail'], status: 'disabled' },
    ])
  })

  test('extracts only controlled missing-module chains from startup failures', () => {
    const error = new OperationError('MISSING_DEPENDENCY', 'Missing module dependency: orders -> inventory.')
    expect(diagnosticFromError(error, '/project', 'configuration')).toMatchObject({
      code: 'MISSING_DEPENDENCY', phase: 'configuration', owner: 'orders', declarationPath: 'modules.required',
      dependencyChain: ['orders', 'inventory'], remediation: expect.stringContaining('modules.required'),
    })
    const trailing = new OperationError('MISSING_DEPENDENCY', 'Missing module dependency: orders -> inventory. secret-sentinel')
    expect(JSON.stringify(diagnosticFromError(trailing, '/project'))).not.toContain('secret-sentinel')
    expect(diagnosticFromError(error)).not.toHaveProperty('dependencyChain')
    const unsafe = new OperationError('MISSING_DEPENDENCY', 'Missing module dependency: orders -> token-secret.')
    expect(JSON.stringify(diagnosticFromError(unsafe, '/project'))).not.toContain('token-secret')
  })

  test('distinguishes intentionally disabled features from unavailable infrastructure', async () => {
    const report = await collectDiagnostics({ database: undefined, storageConfigured: false, translationConfigured: false })
    expect(report.checks.find(item => item.capability === 'database')?.status).toBe('unavailable')
    expect(report.checks.find(item => item.capability === 'storage')?.status).toBe('disabled')
    expect(report.checks.find(item => item.capability === 'translation')?.status).toBe('disabled')
    expect(report.checks.find(item => item.capability === 'import-export')?.status).toBe('disabled')
    expect(report.checks.find(item => item.capability === 'background-import-export')?.status).toBe('disabled')
  })

  test('does not infer worker health from a healthy PostgreSQL connection', async () => {
    const database = {
      operations: {
        ping: async () => undefined,
        migrationStatus: async () => ({ state: 'up-to-date' as const, applied: 1, pending: 0 }),
      },
      localization: { read: async () => ({ initialized: true, defaultLocale: 'en' }) },
      outbox: { status: async () => ({ pending: { count: 0, capped: false }, claimed: { count: 0, capped: false }, accepted: { count: 0, capped: false }, skipped: { count: 0, capped: false }, rejected: { count: 0, capped: false }, exhausted: { count: 0, capped: false }, oldestDueSeconds: null }) },
    } as never
    const report = await collectDiagnostics({ database, storageConfigured: true, storagePurposes: ['media', 'private'], translationConfigured: false, registeredModules: 3, importExportConfigured: true })
    expect(report.checks.find(item => item.capability === 'database')?.status).toBe('healthy')
    expect(report.checks.find(item => item.capability === 'modules')?.message).toContain('3 application modules')
    expect(report.checks.find(item => item.capability === 'worker')?.status).toBe('disabled')
    expect(report.checks.find(item => item.capability === 'storage')?.status).toBe('unknown')
    expect(report.checks.find(item => item.capability === 'storage')?.message).toContain('media, private')
    expect(report.checks.find(item => item.capability === 'import-export')?.status).toBe('unknown')
  })

  test('keeps provider declarations independent of database reachability', async () => {
    const providers = {
      storageConfigured: true, translationConfigured: true, emailDeliveryAvailable: true,
      mediaProcessingConfigured: true, uploadTransportConfigured: false,
    }
    const offline = await collectDiagnostics({ ...providers, database: undefined })
    const unavailable = await collectDiagnostics({
      ...providers,
      database: { operations: { ping: async () => { throw Error('private-error') } } } as never,
    })
    for (const report of [offline, unavailable]) {
      expect(report.translation).toBe('configured')
      for (const capability of ['storage', 'translation', 'email', 'media-processing']) {
        expect(report.checks.filter(item => item.capability === capability)).toMatchObject([
          { status: 'unknown', evidence: 'not-probed' },
        ])
      }
      expect(report.checks.find(item => item.capability === 'upload-transport'))
        .toMatchObject({ status: 'disabled', evidence: 'declared' })
      expect(JSON.stringify(report)).not.toContain('private-error')
    }
  })

  test('reports optional processing and upload providers without probing them', async () => {
    const report = await collectDiagnostics({ database: undefined, storageConfigured: false, translationConfigured: false,
      mediaProcessingConfigured: true, uploadTransportConfigured: false })
    expect(report.checks.find(item => item.capability === 'media-processing')).toMatchObject({ status: 'unknown', message: expect.stringContaining('no media was processed') })
    expect(report.checks.find(item => item.capability === 'upload-transport')).toMatchObject({ status: 'disabled', message: expect.stringContaining('native upload path') })
  })

  test('does not claim database or queue readiness without bounded evidence and a current schema', async () => {
    const database = {
      operations: { migrationStatus: async () => ({ state: 'pending' as const, applied: 2, pending: 1 }) },
      localization: { read: async () => ({ initialized: true, defaultLocale: 'en' }) },
      jobs: {},
    } as never
    const report = await collectDiagnostics({ database, storageConfigured: false, translationConfigured: false })
    expect(report.database).toBe('unknown')
    expect(report.checks.find(item => item.capability === 'database')?.status).toBe('unknown')
    expect(report.checks.find(item => item.capability === 'queue')?.status).toBe('unknown')
  })

  test('probes persistent queue state independently from a worker heartbeat', async () => {
    const database = {
      operations: { ping: async () => undefined, migrationStatus: async () => ({ state: 'up-to-date' as const }) },
      localization: { read: async () => ({ initialized: true, defaultLocale: 'en' }) },
      jobs: { list: async () => [], workerStatus: async () => ({ active: 0, stale: 0 }) },
    } as never
    const report = await collectDiagnostics({ database, storageConfigured: false, translationConfigured: false })
    expect(report.checks.find(item => item.capability === 'queue')?.status).toBe('healthy')
    expect(report.checks.find(item => item.capability === 'worker')?.status).toBe('unknown')
  })

  test('keeps bounded probe timeouts isolated from database and unrelated checks', async () => {
    const database = {
      operations: {
        ping: async () => undefined,
        migrationStatus: async () => ({ state: 'up-to-date' as const }),
      },
      localization: { read: async () => ({ initialized: true, defaultLocale: 'en' }) },
    } as never
    const report = await collectDiagnostics({
      database,
      referenceIndexes: () => new Promise(() => {}),
      storageConfigured: false,
      translationConfigured: false,
    })
    expect(report.database).toBe('available')
    expect(report.checks.find((item) => item.capability === 'references')).toMatchObject({
      status: 'unavailable',
      severity: 'error',
    })
    expect(report.checks.find((item) => item.capability === 'schema')?.status).toBe('healthy')
    expect(report.checks.find((item) => item.capability === 'storage')?.status).toBe('disabled')
  }, 10_000)

  test('does not report prepared search as healthy while sources remain pending', async () => {
    const database = {
      operations: {
        ping: async () => undefined,
        searchStatus: async () => ({ prepared: true, ready: true, pending: 2 }),
      },
    } as never
    const report = await collectDiagnostics({
      database,
      searchRequested: true,
      storageConfigured: false,
      translationConfigured: false,
    })
    expect(report.checks.find((item) => item.capability === 'search')).toMatchObject({
      status: 'degraded',
      severity: 'warning',
      message: expect.stringContaining('Pending sources: 2'),
    })
  })

  test('an active worker and recent success cannot mask overdue work or incomplete evidence', async () => {
    const database = {
      operations: { ping: async () => undefined, migrationStatus: async () => ({ state: 'up-to-date' }) },
      localization: { read: async () => ({ initialized: true, defaultLocale: 'en' }) },
      jobs: {
        list: async () => [], workerStatus: async () => ({ active: 1, stale: 0 }),
        queueProgress: async () => ({ oldestDueSeconds: 3600, overdueCount: 1, capped: false, lastSuccess: new Date().toISOString() }),
      },
      publicationSchedules: { progress: async () => ({ oldestDueSeconds: 700, overdueCount: 1, capped: false, failed: 0, conflicts: 0 }) },
    }
    const report = () => collectDiagnostics({ database: database as never, registeredJobs: ['private-task'], storageConfigured: false, translationConfigured: false })
    const active = await report()
    expect(active.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ capability: 'worker', status: 'healthy' }),
      expect.objectContaining({ capability: 'queue', status: 'healthy' }),
      expect.objectContaining({ code: 'JOBS_OVERDUE', status: 'degraded', message: expect.stringContaining('3600 s') }),
      expect.objectContaining({ code: 'PUBLICATION_OVERDUE', status: 'degraded' }),
    ]))
    database.jobs.queueProgress = async () => { throw new Error('private-task') }
    database.publicationSchedules.progress = async () => ({} as never)
    const failed = await report()
    expect(failed.checks.filter(item => item.capability.endsWith('.progress')).map(item => item.status)).toEqual(['unavailable', 'unavailable'])
    expect(JSON.stringify(failed)).not.toContain('private-task')
  })

  test('reports active, stale, and unreadable worker heartbeat evidence independently', async () => {
    const jobs = { list: async () => [], workerStatus: async () => ({ active: 2, stale: 0 }) }
    const database = {
      operations: { ping: async () => undefined, migrationStatus: async () => ({ state: 'up-to-date' as const }) },
      localization: { read: async () => ({ initialized: true, defaultLocale: 'en' }) },
      jobs,
    } as never
    const active = await collectDiagnostics({ database, storageConfigured: false, translationConfigured: false })
    expect(active.worker).toEqual({ state: 'active', active: 2, stale: 0 })
    expect(active.checks.find(item => item.capability === 'worker')?.status).toBe('healthy')

    jobs.workerStatus = async () => ({ active: 0, stale: 1 })
    const stale = await collectDiagnostics({ database, storageConfigured: false, translationConfigured: false })
    expect(stale.checks.find(item => item.capability === 'worker')?.status).toBe('degraded')

    jobs.workerStatus = async () => { throw new Error('probe failed') }
    const unavailable = await collectDiagnostics({ database, storageConfigured: false, translationConfigured: false })
    expect(unavailable.checks.find(item => item.capability === 'worker')?.status).toBe('unavailable')
  })

  test('normalizes failed startup into safe, actionable structured diagnostics', () => {
    const error = Object.assign(new Error('Cannot connect to postgres://user:password@db.example/app; token=secret-value'), { code: 'DATABASE_OPERATION_ERROR' })
    const diagnostic = diagnosticFromError(error, '/project')
    expect(diagnostic).toMatchObject({ code: 'DATABASE_OPERATION_ERROR', severity: 'error', capability: 'application', status: 'unavailable' })
    expect(diagnostic.message).toContain('Connection details withheld')
    expect(diagnostic.message).not.toContain('secret-value')
    expect(diagnostic.remediation).toContain('database connectivity')
  })

  test('redacts environment-style and JSON secret assignments from diagnostic messages', () => {
    const error = new Error('Failure AONIDA_AUTH_SECRET=super-secret, {"AONIDA_API_KEY":"private-key"}')
    const message = diagnosticFromError(error).message
    expect(message).not.toContain('super-secret')
    expect(message).not.toContain('private-key')
    expect(message).toContain('Exception details withheld')
  })

  test('keeps actionable project source locations and omits framework dependency paths', () => {
    const error = new Error('Invalid model declaration')
    error.stack = 'Error: Invalid model declaration\n    at Config (/project/app.config.ts:12:9)\n    at load (/project/node_modules/aonida/dist/config.js:2:1)'
    expect(diagnosticFromError(error, '/project').location).toEqual({ file: 'app.config.ts', line: 12, column: 9 })
  })
})

test('limits hostile causes and retains a nested connectivity diagnosis without provider text', () => {
  const nested = Object.assign(new Error('private SQL'), { code: 'ECONNREFUSED' })
  const error = new Error('confidential', { cause: nested })
  nested.cause = error
  const result = diagnosticFromError(error)
  expect(result).toMatchObject({ code: 'CONNECTION_UNAVAILABLE', causeCode: 'ECONNREFUSED', status: 'unavailable' })
  expect(JSON.stringify(result)).not.toMatch(/private|confidential/)
  for (const thrown of [null, 'secret', { get cause() { throw new Error('secret') } }]) {
    expect(diagnosticFromError(thrown).code).toBe('APPLICATION_ERROR')
  }
})

test('local startup diagnostics identify production prerequisites without reflecting configuration values', () => {
  for (const message of [
    'Production requires authentication.baseURL or AUTH_BASE_URL with the public HTTPS origin.',
    'The authentication base URL must be an absolute HTTP(S) origin.',
    'The authentication base URL must be an HTTP(S) origin without credentials or a path; production requires HTTPS.',
    'Production LocalStorage requires an explicitly configured durable filesystem provider.',
    'Production authentication requires AONIDA_AUTH_SECRET (at least 32 random characters).',
    'AONIDA_AUTH_SECRET must contain at least 32 characters.',
  ]) {
    const error = new OperationError('INVALID_CONFIG', message)
    expect(diagnosticFromError(error, process.cwd())).toMatchObject({ code: 'INVALID_CONFIG', message })
    expect(diagnosticFromError(error).message).not.toContain(message)
    const unsafe = new OperationError('INVALID_CONFIG', message + ' private-value')
    expect(JSON.stringify(diagnosticFromError(unsafe, process.cwd()))).not.toContain('private-value')
  }
})
