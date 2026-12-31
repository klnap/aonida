import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, symlinkSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { developmentStatus, recordDevelopment } from './application/development-status.js'
import { readQueryCheckInput } from './cli/query-check.js'
import { expect, test } from 'vite-plus/test'

test('generator help and options are handled before opening a project or writing files', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-help-'))
  const invoke = (...args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), ...args], { cwd, encoding: 'utf8' })
  try {
    for (const command of ['migration:create', 'types:generate']) {
      const help = invoke(command, '--help')
      expect(help.status).toBe(0)
      expect(help.stdout).toContain(command)
      const unsupported = invoke(command, '--json')
      expect(unsupported.status).toBe(1)
      expect(unsupported.stderr + unsupported.stdout).toContain('Invalid arguments')
    }
    expect(invoke('migrate', '-h').status).toBe(0)
    expect(readdirSync(cwd)).toEqual([])
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 15000)

test('agents:update matches the starter, preserves owner text and refuses ambiguous markers', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-rules-'))
  const rules = join(cwd, 'AGENTS.md')
  const starter = readFileSync(join(import.meta.dirname, '../../create-aonida/starter/AGENTS.md'), 'utf8')
  const update = () => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'agents:update'], { cwd, encoding: 'utf8' })
  try {
    expect(update().status).toBe(0)
    expect(readFileSync(rules, 'utf8')).toBe(starter)
    const owned = 'Owner\r\n' + starter + 'After\r\n'
    writeFileSync(rules, owned.replace('Version-matched documentation', 'Old version'))
    expect(update().status).toBe(0)
    expect(update().status).toBe(0)
    expect(readFileSync(rules, 'utf8')).toBe(owned)
    const duplicate = owned + starter
    writeFileSync(rules, duplicate)
    const result = update()
    expect(result.status).toBe(1)
    expect(result.stdout + result.stderr).toContain('repair the BEGIN and END markers')
    expect(readFileSync(rules, 'utf8')).toBe(duplicate)
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 15000)

test('agents:update --check inspects only the managed block without importing configuration or writing', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida Łódź '))
  const file = join(cwd,'AGENTS.md')
  const check = () => spawnSync('bun',[join(import.meta.dirname,'cli.ts'),'agents:update','--check'],{cwd,encoding:'utf8'})
  try {
    writeFileSync(join(cwd,'app.config.ts'),"throw new Error('never load')")
    expect(check().status).toBe(1)
    expect(readdirSync(cwd)).toEqual(['app.config.ts'])
    const original = readFileSync(join(import.meta.dirname,'../../create-aonida/starter/AGENTS.md'),'utf8')
    for (const [content, status] of [[original,0],['Owner notes',1],[original+original,1],[original.replace('Version-matched','Old'),1]] as const) {
      writeFileSync(file,content)
      expect(check().status).toBe(status)
      expect(readFileSync(file,'utf8')).toBe(content)
    }
  } finally { rmSync(cwd,{recursive:true,force:true}) }
},15000)

test('read-only JSON inspections withhold import output and exceptions even for migration status', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida 診断 '))
  try {
    writeFileSync(join(cwd, 'app.config.ts'), [
      "console.log('Bearer synthetic-sentinel')",
      "console.error('postgres://synthetic-sentinel@localhost/db')",
      "throw new Error('https://example.invalid/?signature=synthetic-sentinel')",
    ].join('\n'))
    for (const command of ['config:validate', 'app:info', 'doctor', 'migration:status']) {
      const result = spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), command, '--json'], { cwd, encoding: 'utf8' })
      expect(result.status).toBe(1)
      expect(result.stdout + result.stderr).not.toContain('synthetic-sentinel')
      expect(result.stderr).toBe('')
      expect(JSON.parse(result.stdout)).toMatchObject({
        phase: 'configuration',
        diagnostic: { code: 'APPLICATION_ERROR', remediation: expect.any(String) },
      })
    }
    expect(readdirSync(cwd)).toEqual(['app.config.ts'])
    mkdirSync(join(cwd, '.aonida'))
    writeFileSync(join(cwd, '.aonida', 'development.json'), JSON.stringify({
      pid: process.pid, time: Date.now(), phase: 'startup', code: 'MODULE_CYCLE',
      dependencyChain: ['catalog', 'pricing', 'catalog'],
    }), { mode: 0o600 })
    const text = spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'doctor'], { cwd, encoding: 'utf8' })
    expect(text.status).toBe(1)
    expect(text.stdout + text.stderr).not.toContain('synthetic-sentinel')
    expect(text.stdout).toContain('Phase: configuration')
    expect(text.stdout).toContain('MODULE_CYCLE')
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 30000)

test('offline configuration diagnostics identify missing required and absent optional module peers', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-module-diagnostics-'))
  try {
    writeFileSync(join(cwd, 'app.config.ts'), `export default ${JSON.stringify({
      modules: [{ name: 'orders', modules: { required: ['inventory'], optional: ['mail'] } }],
    })}\n`)
    const invoke = (command: string, ...args: string[]) => spawnSync(
      'bun',
      [join(import.meta.dirname, 'cli.ts'), command, ...args],
      { cwd, encoding: 'utf8' },
    )
    for (const command of ['config:validate', 'app:info']) {
      const result = invoke(command, '--json')
      expect(result.status).toBe(1)
      expect(JSON.parse(result.stdout).diagnostic).toMatchObject({
        code: 'MISSING_DEPENDENCY', severity: 'error', status: 'misconfigured',
        owner: 'orders', declarationPath: 'modules.required', dependencyChain: ['orders', 'inventory'],
        remediation: expect.stringContaining('modules.required'),
      })
    }
    const text = invoke('config:validate')
    expect(text.status).toBe(1)
    const output = text.stdout + text.stderr
    expect(output).toContain('Owner: orders')
    expect(output).toContain('Dependency: orders → inventory')
    expect(output.split('Declaration: modules.required')).toHaveLength(2)

    const secret = 'offline-auth-secret-sentinel-' + 'x'.repeat(32)
    writeFileSync(join(cwd, 'app.config.ts'), `export default {
      authentication: { secret: ${JSON.stringify(secret)} },
      modules: [{ name: 'orders', modules: { optional: ['mail'] } }]
    }`)
    for (const command of ['config:validate', 'app:info']) {
      const result = invoke(command, '--json')
      expect(result.status).toBe(0)
      expect(JSON.parse(result.stdout).checks).toContainEqual(expect.objectContaining({
        code: 'OPTIONAL_DEPENDENCY_ABSENT', severity: 'info', status: 'disabled', evidence: 'declared',
        owner: 'orders', declarationPath: 'modules.optional', dependencyChain: ['orders', 'mail'],
      }))
      expect(result.stdout + result.stderr).not.toContain(secret)
    }
    const authentication = JSON.parse(invoke('config:validate', '--json').stdout).checks
      .find((check: { capability: string }) => check.capability === 'authentication.secret')
    expect(authentication).toMatchObject({ code: 'AUTH_SECRET_EXPLICIT', evidence: 'declared' })
    const human = invoke('config:validate')
    expect(human.status).toBe(0)
    expect(human.stdout).toContain(authentication.code)
    expect(human.stdout + human.stderr).not.toContain(secret)
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 20000)

test('dev surfaces a sanitized registration failure before startup and clears it after repair', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-dev-recovery-'))
  const config = join(cwd, 'app.config.ts')
  const status = join(cwd, '.aonida', 'development.json')
  const waitForStatus = async (matches: (value: Record<string, unknown>) => boolean) => {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      try {
        const value = JSON.parse(readFileSync(status, 'utf8')) as Record<string, unknown>
        if (matches(value)) return value
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('Development status did not reach the expected revision.')
  }
  let child: ReturnType<typeof spawn> | undefined
  let exited: Promise<unknown> | undefined
  try {
    const sentinel = 'registration-secret-sentinel'
    writeFileSync(config, 'export default {\n')
    child = spawn('bun', [join(import.meta.dirname, 'cli.ts'), 'dev'], {
      cwd,
      env: { ...process.env, DATABASE_URL: 'postgres://127.0.0.1:1/aonida_test' },
      stdio: 'ignore',
    })
    exited = new Promise((resolve) => child!.once('exit', resolve))
    const failed = await waitForStatus((value) => value.revision === 1 && value.code === 'SOURCE_SYNTAX_ERROR')
    expect(failed).toMatchObject({
      phase: 'configuration', revision: 1, code: 'SOURCE_SYNTAX_ERROR',
    })
    expect(failed).not.toHaveProperty('activeRevision')

    // One save can emit several file events before validation starts.
    writeFileSync(join(cwd, 'settings.ts'), 'export const enabled = true\n')
    writeFileSync(config, `export default { modules: '${sentinel}' }\n`)
    const cliResult = spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'config:validate', '--json'], {
      cwd, encoding: 'utf8',
    })
    expect(cliResult.status).toBe(1)
    const cliDiagnostic = JSON.parse(cliResult.stdout)
    expect(cliDiagnostic).toMatchObject({
      phase: 'configuration',
      diagnostic: { code: 'INVALID_CONFIG', message: 'The application configuration is invalid.' },
    })
    expect(cliResult.stdout).not.toContain(sentinel)

    const rejectedRegistration = await waitForStatus(
      (value) => value.code === cliDiagnostic.diagnostic.code,
    )
    expect(rejectedRegistration.revision).toBe(2)
    expect(JSON.stringify(rejectedRegistration)).not.toContain(sentinel)
    const failedStatus = await developmentStatus(cwd)
    expect(failedStatus).toMatchObject({
      status: 'failed',
      phase: 'configuration',
      code: cliDiagnostic.diagnostic.code,
      diagnostic: {
        code: cliDiagnostic.diagnostic.code,
        severity: 'error',
        capability: 'application',
        status: 'misconfigured',
      },
    })
    expect(JSON.stringify(failedStatus)).not.toContain(sentinel)
    expect(rejectedRegistration).not.toHaveProperty('activeRevision')

    const replacement = join(cwd, 'app.config.ts.next')
    writeFileSync(replacement, 'export default {}\n')
    renameSync(replacement, config)
    const recovered = await waitForStatus((value) => value.revision === 3 && value.phase !== 'configuration')
    expect(recovered).toMatchObject({ revision: 3 })
    expect(recovered).toMatchObject({ code: 'CONNECTION_UNAVAILABLE' })
    expect(recovered.code).not.toBe(cliDiagnostic.diagnostic.code)
    expect(recovered.phase).toMatch(/startup|dashboard|ready/)
    const resolved = await developmentStatus(cwd)
    expect(resolved).toMatchObject({ status: 'failed', code: 'CONNECTION_UNAVAILABLE' })
    expect(resolved).not.toMatchObject({
      diagnostic: { code: cliDiagnostic.diagnostic.code, message: 'The application configuration is invalid.' },
    })
    expect(JSON.stringify(resolved)).not.toContain(sentinel)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(JSON.parse(readFileSync(status, 'utf8'))).toMatchObject({ revision: 3 })
  } finally {
    if (child && child.exitCode === null) child.kill('SIGTERM')
    await exited
    rmSync(cwd, { force: true, recursive: true })
  }
}, 35000)

test('a late successful revision cannot clear a newer failure while the previous worker remains active', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-dev-revision-fence-'))
  try {
    await recordDevelopment({ phase: 'ready', revision: 1, activeRevision: 1, workerPid: process.pid }, cwd)
    expect(await developmentStatus(cwd)).toMatchObject({
      status: 'current', revision: 1, activeRevision: 1, workerPid: process.pid,
    })

    await recordDevelopment({
      phase: 'configuration', code: 'SOURCE_SYNTAX_ERROR', revision: 2,
      activeRevision: 1, workerPid: process.pid,
    }, cwd)
    expect(await developmentStatus(cwd)).toMatchObject({
      status: 'failed', revision: 2, code: 'SOURCE_SYNTAX_ERROR', activeRevision: 1, workerPid: process.pid,
    })

    await recordDevelopment({ phase: 'ready', revision: 1, activeRevision: 1, workerPid: process.pid }, cwd)
    expect(await developmentStatus(cwd)).toMatchObject({
      status: 'failed', revision: 2, code: 'SOURCE_SYNTAX_ERROR', activeRevision: 1, workerPid: process.pid,
    })
  } finally { rmSync(cwd, { force: true, recursive: true }) }
})

test('operation:create previews and applies a reviewed operation and test through public CLI help', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-operation-cli-'))
  const module = join(cwd, 'modules', 'orders')
  const invoke = (...args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'operation:create', ...args, '--json'], { cwd, encoding: 'utf8' })
  try {
    mkdirSync(module, { recursive: true })
    const index = join(module, 'index.ts')
    writeFileSync(index, "import { Module } from 'aonida'\nexport default Module({ name: 'orders' })\n")
    const preview = invoke('approveOrder', '--module', 'orders', '--permission', 'orders:approveOrder')
    expect(preview.status, preview.stderr).toBe(0)
    const plan = JSON.parse(preview.stdout)
    expect(plan).toMatchObject({ status: 'new', name: 'orders.approveOrder', permission: 'orders:approveOrder' })
    expect(readdirSync(module)).toEqual(['index.ts'])
    const applied = invoke('approveOrder', '--module', 'orders', '--permission', 'orders:approveOrder', '--apply', plan.revision)
    expect(applied.status, applied.stderr).toBe(0)
    expect(JSON.parse(applied.stdout)).toMatchObject({ status: 'created' })
    expect(readdirSync(join(module, 'operations')).sort()).toEqual(['approveOrder.test.ts', 'approveOrder.ts'])
    expect(readFileSync(index, 'utf8')).toContain('operations: [ApproveOrder]')
    expect(invoke('approveOrder', '--permission', 'orders:approveOrder').status).toBe(1)
    expect(invoke('approveOrder', '--module', 'orders', '--module', 'orders', '--permission', 'orders:approveOrder').status).toBe(1)
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 20000)

test('test:create previews and applies a standalone module test through public CLI help', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-module-test-cli-'))
  const module = join(cwd, 'modules', 'orders')
  const invoke = (...args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'test:create', ...args, '--json'], { cwd, encoding: 'utf8' })
  try {
    mkdirSync(module, { recursive: true })
    const source = "import { Module } from 'aonida'\nexport default Module({ name: 'orders' })\n"
    writeFileSync(join(module, 'index.ts'), source)
    const preview = invoke('orders')
    expect(preview.status, preview.stderr).toBe(0)
    const plan = JSON.parse(preview.stdout)
    expect(plan).toMatchObject({ status: 'new', owner: 'orders' })
    expect(readdirSync(module)).toEqual(['index.ts'])
    const applied = invoke('orders', '--apply', plan.revision)
    expect(applied.status, applied.stderr).toBe(0)
    expect(JSON.parse(applied.stdout)).toMatchObject({ status: 'created' })
    expect(readdirSync(module).sort()).toEqual(['index.test.ts', 'index.ts'])
    expect(readFileSync(join(module, 'index.ts'), 'utf8')).toBe(source)
    expect(JSON.parse(invoke('orders').stdout)).toMatchObject({ status: 'unchanged' })
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 20000)

test('page:create previews and applies a browser module page', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-page-cli-'))
  const module = join(cwd, 'modules', 'orders')
  const invoke = (...args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'page:create', ...args, '--json'], { cwd, encoding: 'utf8' })
  try {
    mkdirSync(module, { recursive: true })
    writeFileSync(join(module, 'index.ts'), "import { Module } from 'aonida'\nexport default Module({ name: 'orders' })\n")
    const preview = invoke('inventory', '--module', 'orders')
    expect(preview.status, preview.stderr).toBe(0)
    const plan = JSON.parse(preview.stdout)
    expect(plan).toMatchObject({ status: 'new', name: 'orders.inventory' })
    const applied = invoke('inventory', '--module', 'orders', '--apply', plan.revision)
    expect(applied.status, applied.stderr).toBe(0)
    expect(JSON.parse(applied.stdout)).toMatchObject({ status: 'created' })
    expect(readFileSync(join(module, 'dashboard/index.tsx'), 'utf8')).toContain('pages: [Inventory]')
    expect(invoke('inventory', '--module', 'orders').status).toBe(0)
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 20000)

test('email:create previews and applies a typed notification in the module registration', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-email-cli-'))
  const module = join(cwd, 'modules', 'orders')
  const invoke = (...args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'email:create', ...args, '--json'], { cwd, encoding: 'utf8' })
  try {
    mkdirSync(module, { recursive: true })
    writeFileSync(join(module, 'index.ts'), "import { Module } from 'aonida'\nexport default Module({ name: 'orders' })\n")
    const preview = invoke('orderConfirmation', '--module', 'orders')
    expect(preview.status, preview.stderr).toBe(0)
    const plan = JSON.parse(preview.stdout)
    expect(plan).toMatchObject({ status: 'new', name: 'orders.orderConfirmation' })
    const applied = invoke('orderConfirmation', '--module', 'orders', '--apply', plan.revision)
    expect(applied.status, applied.stderr).toBe(0)
    expect(JSON.parse(applied.stdout)).toMatchObject({ status: 'created' })
    expect(readFileSync(join(module, 'index.ts'), 'utf8')).toContain('notifications: [OrderConfirmation]')
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 20000)

test('provider:create previews a typed inactive adapter and applies only its reviewed file', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-provider-cli-'))
  const invoke = (...args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'provider:create', ...args, '--json'], { cwd, encoding: 'utf8' })
  try {
    const preview = invoke('email', 'mailbox')
    expect(preview.status, preview.stderr).toBe(0)
    const plan = JSON.parse(preview.stdout)
    expect(plan).toMatchObject({ status: 'new', kind: 'email', registration: { status: 'manual' } })
    expect(readdirSync(cwd)).toEqual([])
    const applied = invoke('email', 'mailbox', '--apply', plan.revision)
    expect(applied.status, applied.stderr).toBe(0)
    expect(JSON.parse(applied.stdout)).toMatchObject({ status: 'created' })
    expect(readFileSync(join(cwd, 'providers/mailbox.ts'), 'utf8')).toContain('delivers: false')
    expect(invoke('email', 'mailbox').status).toBe(0)
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 20000)

test.each(['rejects', 'stalls'])('doctor reports unattempted probes when database initialization %s', mode => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-doctor-init-'))
  try {
    writeFileSync(join(cwd, 'bunfig.toml'), 'preload = ["./reject.ts"]\n')
    writeFileSync(join(cwd, 'reject.ts'), `
      import { mock } from 'bun:test'
      mock.module(${JSON.stringify(join(import.meta.dirname, 'database/postgres/index.ts'))}, () => ({
        postgres: () => ({ initialize: async () => {
          if (${mode === 'stalls'}) {
            setInterval(() => {}, 60000)
            return new Promise(() => {})
          }
          throw Object.assign(new Error('init-secret-sentinel'), { code: 'ECONNREFUSED' })
        } }),
      }))
    `)
    writeFileSync(join(cwd, 'app.config.ts'), "export default { database: { url: 'postgres://127.0.0.1:1/aonida_test' } }")
    const result = spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'doctor', '--json'], { cwd, encoding: 'utf8', timeout: 15000 })
    expect(result.status).toBe(1)
    expect(result.stdout + result.stderr).not.toContain('init-secret-sentinel')
    const { checks, diagnostic } = JSON.parse(result.stdout)
    expect(diagnostic.code).toBe('CONNECTION_UNAVAILABLE')
    const text = spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'doctor'], { cwd, encoding: 'utf8', timeout: 15000 })
    expect(text.status).toBe(1)
    expect(text.stdout + text.stderr).not.toContain('init-secret-sentinel')
    expect(text.stdout).toContain('CONNECTION_UNAVAILABLE')
    expect(text.stdout).toContain('Evidence: not-probed')
    for (const capability of ['schema', 'migrations', 'queue', 'references', 'search', 'scheduling', 'worker', 'outbox']) {
      expect(checks).toContainEqual(expect.objectContaining({
        capability, status: 'unknown', severity: 'info', evidence: 'not-probed',
      }))
    }
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 20000)

test('doctor reports a sanitized provider failure and recovers after an explicit CLI repair', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-doctor-provider-repair-'))
  const sentinel = 'provider-probe-secret-sentinel'
  const adapter = (id: string, probe: string) => [
    '{',
    `id: '${id}', capabilities: { rangeReads: false, directUpload: false, imageTransformations: false, videoTransformations: false, signedDelivery: false },`,
    `probe: ${probe}, put: async () => { throw Error('unused') }, get: async () => null, stat: async () => null, delete: async () => {},`,
    '}',
  ].join('\n')
  const writeConfig = (archiveProbe: string, slowProbe: string) => writeFileSync(join(cwd, 'app.config.ts'), [
    "import { appendFileSync } from 'node:fs'",
    `console.error('${sentinel}')`,
    "export default { database: { url: 'postgres://127.0.0.1:1/aonida_test' },",
    "modules: [{ name: 'catalog', modules: { optional: ['reviews'] } }],",
    'providers: { storage: {',
    `default: ${adapter('assets', "async () => { appendFileSync('probes', 'd') }")},`,
    `archive: ${adapter('archive', archiveProbe)},`,
    `slow: ${adapter('slow', slowProbe)},`,
    '} } }',
  ].join('\n'))
  const doctor = (json = true) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'doctor', ...(json ? ['--json'] : [])], {
    cwd, encoding: 'utf8', timeout: 15000,
  })
  try {
    writeConfig(
      `async () => { throw new AggregateError([new Error('${sentinel}')], 'provider wrapper') }`,
      "signal => new Promise(resolve => signal.addEventListener('abort', () => { appendFileSync('probe-aborted', 'x'); resolve() }, { once: true }))",
    )
    mkdirSync(join(cwd, '.aonida'))
    writeFileSync(join(cwd, '.aonida', 'development.json'), JSON.stringify({
      pid: process.pid, time: Date.now(), phase: 'startup', code: 'MODULE_CYCLE',
      dependencyChain: ['catalog', 'pricing', 'catalog'],
    }), { mode: 0o600 })
    const failed = doctor()
    expect(failed.status).toBe(1)
    expect(failed.stderr).toBe('')
    expect(failed.stdout).not.toContain(sentinel)
    const unavailable = JSON.parse(failed.stdout)
    const startup = unavailable.development.diagnostic
    expect(startup).toMatchObject({ code: 'MODULE_CYCLE', dependencyChain: ['catalog', 'pricing', 'catalog'] })
    for (const [capability, status] of [
      ['storage.default', 'healthy'], ['storage.media', 'healthy'],
      ['storage.archive', 'unavailable'], ['storage.slow', 'unavailable'],
    ]) expect(unavailable.checks).toContainEqual(expect.objectContaining({
      capability, status, evidence: 'probed',
    }))
    expect(unavailable.checks).toContainEqual(expect.objectContaining({
      capability: 'database', status: 'unavailable',
    }))
    expect(readFileSync(join(cwd, 'probes'), 'utf8')).toBe('d')
    expect(readFileSync(join(cwd, 'probe-aborted'), 'utf8')).toBe('x')

    const text = doctor(false)
    expect(text.status).toBe(1)
    expect(text.stdout + text.stderr).not.toContain(sentinel)
    expect(text.stdout).not.toContain(cwd)
    const output = text.stdout.replace(/[│\s]+/gu, ' ')
    for (const detail of [startup.code, startup.message, startup.remediation, startup.dependencyChain.join(' → '),
      'REFERENCES_UNKNOWN', 'SEARCH_UNKNOWN', 'Evidence: not-probed', 'Evidence: probed',
      'Owner: catalog', 'Declaration: modules.optional', 'Dependency: catalog → reviews', 'Next: Check provider credentials']) {
      expect(output).toContain(detail)
    }
    expect(readFileSync(join(cwd, 'probes'), 'utf8')).toBe('dd')

    writeConfig('async () => {}', 'async () => {}')
    const repaired = doctor()
    expect(repaired.status).toBe(1)
    expect(repaired.stderr).toBe('')
    expect(repaired.stdout).not.toContain(sentinel)
    for (const capability of ['storage.default', 'storage.media', 'storage.archive', 'storage.slow']) {
      expect(JSON.parse(repaired.stdout).checks).toContainEqual(expect.objectContaining({
        capability, status: 'healthy', evidence: 'probed',
      }))
    }
    expect(readFileSync(join(cwd, 'probes'), 'utf8')).toBe('ddd')
    expect(readFileSync(join(cwd, 'probe-aborted'), 'utf8')).toBe('xx')
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 35000)

test('static discovery mirrors help and normalizes aliases without importing a project', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-commands-'))
  const invoke = (...args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), ...args], { cwd, encoding: 'utf8' })
  try {
    const index = invoke('commands', '--json')
    expect(index.status).toBe(0)
    const report = JSON.parse(index.stdout)
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'))
    expect(report).toMatchObject({ schemaVersion: 1, namespace: 'framework', version: manifest.version })
    const names = report.commands.flatMap((entry: { name: string, aliases: string[] }) => [entry.name, ...entry.aliases])
    const help = invoke('--help').stdout.split('\n\n')[2]!
    expect(new Set(names.filter((name: string) => !name.includes(' ')))).toEqual(new Set(help.split('\n').map(line => line.split(' ')[0])))
    writeFileSync(join(cwd, 'app.config.ts'), 'throw new Error("unexpected import")')
    expect(invoke('commands', '--json').stdout).toBe(index.stdout)
    const describe = (name: string) => JSON.parse(invoke('commands', 'describe', name, '--json').stdout).commands[0]
    expect(describe('models:list')).toMatchObject({
      name: 'models', json: 'supported', effects: { classification: 'read-only' },
    })
    expect(describe('search status').name).toBe('search:status')
    expect(describe('agents:update').json).toBe('unsupported')
    expect(describe('types:generate').json).toBe('check-only')
    expect(describe('docs').help).toHaveLength(2)
    for (const args of [['describe'], ['describe', 'private-input'], ['--json']]) {
      const bad = invoke('commands', ...args, '--json')
      expect(bad.status).toBe(1)
      expect(bad.stdout + bad.stderr).not.toContain('private-input')
    }
    expect(readdirSync(cwd)).toEqual(['app.config.ts'])
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 15000)

test('argument checks describe representative variants without importing or executing an application', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-command-check-'))
  const invoke = (...args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'commands', 'check', ...args, '--json'], { cwd, encoding: 'utf8' })
  const check = (...args: string[]) => {
    const result = invoke(...args)
    return { status: result.status, report: JSON.parse(result.stdout) }
  }
  try {
    writeFileSync(join(cwd, 'app.config.ts'), 'throw new Error("must not import app config")')
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'))
    expect(check('app:info').report).toMatchObject({ version: manifest.version, applicationCodeEffects: 'unknown' })
    expect(check('models:list')).toMatchObject({ status: 0, report: { command: 'models', valid: true, executed: false } })
    expect(check('docs', 'search', 'no-match')).toMatchObject({ status: 0, report: { valid: true, executed: false } })
    expect(check('docs', 'search')).toMatchObject({ status: 2, report: { valid: false, executed: false } })
    expect(check('app:info')).toMatchObject({ status: 0, report: { effects: { applicationConfig: 'loads', database: 'none' } } })
    expect(check('agents:update', '--check')).toMatchObject({ status: 0, report: { effects: { localWrites: [], classification: 'read-only' } } })
    expect(check('agents:update')).toMatchObject({ status: 0, report: {
      effects: { localWrites: ['AGENTS.md only without --check'], classification: 'write' },
    } })
    expect(check('types:generate')).toMatchObject({ status: 0, report: { effects: { localWrites: [], classification: 'read-only' } } })
    expect(check('types:generate', 'private-path.ts')).toMatchObject({ status: 0, report: {
      effects: { localWrites: ['destination file only in generate mode'], classification: 'write' },
    } })
    expect(check('types:generate', 'private-path.ts', '--check')).toMatchObject({ status: 0, report: { effects: { localWrites: [], classification: 'read-only' } } })
    expect(check('model:create')).toMatchObject({ status: 2, report: { valid: false } })
    const badRevision = check('model:create', 'article', '--apply', 'private-value')
    expect(badRevision).toMatchObject({ status: 2, report: { valid: false, executed: false } })
    expect(JSON.stringify(badRevision)).not.toContain('private-value')
    expect(check('model:create', 'article')).toMatchObject({ status: 0, report: { effects: { localWrites: [], classification: 'read-only' } } })
    expect(check('model:create', 'article', '--apply', 'a'.repeat(64))).toMatchObject({ status: 0, report: {
      effects: { localWrites: ['model source file', 'app.config.ts with --apply'], classification: 'write' },
    } })
    expect(check('model:create', 'article', '--apply')).toMatchObject({ status: 2, report: { valid: false } })
    expect(check('model:create', 'article', '--apply', 'a'.repeat(64), '--apply', 'r2')).toMatchObject({ status: 2, report: { valid: false } })
    expect(check('migration:review')).toMatchObject({ status: 0, report: { effects: { database: 'none' } } })
    expect(check('migration:review', 'baseline.json', '--database')).toMatchObject({ status: 0, report: { executed: false, effects: { database: 'reads' } } })
    expect(check('migration:review', '--database')).toMatchObject({ status: 2, report: { valid: false } })
    expect(check('migration:adopt', 'catalog')).toMatchObject({ status: 0, report: { effects: { database: 'reads-writes', classification: 'write' } } })
    expect(check('migration:adopt', 'catalog', '--dry-run')).toMatchObject({ status: 0, report: { effects: { database: 'reads', localWrites: [] } } })
    expect(check('migration:adopt', 'catalog', '--baseline')).toMatchObject({ status: 0, report: { effects: { database: 'reads', localWrites: [] } } })
    const privateFolder = check('migration:adopt', '../private')
    expect(privateFolder).toMatchObject({ status: 0, report: { valid: true, executed: false } })
    expect(JSON.stringify(privateFolder)).not.toContain('../private')
    expect(check('migration:adopt', 'catalog', '--dry-run', '--baseline')).toMatchObject({ status: 2, report: { valid: false } })
    expect(readdirSync(cwd)).toEqual(['app.config.ts'])
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 30000)

test('static task routing never imports application configuration without a staged index', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-route-'))
  try {
    writeFileSync(join(cwd, 'app.config.ts'), `import { writeFileSync } from 'node:fs'; writeFileSync('sentinel', 'loaded')`)
    const result = spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'docs', 'route', 'add a model', '--json'], { cwd, encoding: 'utf8' })
    expect(readdirSync(cwd)).toEqual(['app.config.ts'])
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 'index_unavailable', role: 'application', trustedChecks: [] })
    expect(result.stdout).not.toContain('bun run')
  } finally { rmSync(cwd, { force: true, recursive: true }) }
})

test('offline discovery distinguishes missing results, bad flags and incompatible snapshots without importing the project', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-offline-'))
  try {
    writeFileSync(join(cwd, 'app.config.ts'), 'throw Error("project must not load")')
    const lookup = (args: string[], input = '') => {
      const result = spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), ...args, '--json'], { cwd, input, encoding: 'utf8' })
      expect(result.stdout).not.toContain(cwd)
      expect(result.stdout).not.toContain('private-snapshot')
      return { exit: result.status, ...JSON.parse(result.stdout) }
    }
    expect(lookup(['docs', 'search', 'no-such-term-12345'])).toMatchObject({ exit: 0, status: 'no_matches', results: [] })
    expect(lookup(['components', 'list', '--private'])).toMatchObject({ exit: 1, status: 'invalid_arguments' })
    expect(lookup(['capabilities', '--app-info'], '{"modules":["private-snapshot"],"version":"0.0.0-invalid"}'))
      .toMatchObject({ exit: 1, status: 'version_mismatch' })
    const components = lookup(['components', 'list'])
    for (const symbol of ['ListView', 'DetailView']) {
      const match = lookup(['examples', 'search', symbol.toLowerCase()])
      expect(match.results).toHaveLength(1)
      expect(match.results[0]).toMatchObject({
        importPath: 'aonida/dashboard', environment: 'browser', guidance: 'dist/docs/views.md',
        example: expect.stringContaining('import { ' + symbol + " } from 'aonida/dashboard'"),
      })
      expect(components.results).toContainEqual(match.results[0])
    }
    for (const registered of [false, true]) {
      const snapshot = JSON.stringify({ version: components.packageVersion, modules: registered ? ['review'] : [] })
      const match = lookup(['examples', 'search', 'review.notice', '--app-info'], snapshot)
      expect(match.results).toMatchObject([{ id: 'review.notice', availability: {
        installed: true, registration: registered ? 'registered' : 'disabled', readiness: 'unknown',
      } }])
    }
    expect(lookup(['examples', 'search', 'approval'])).toMatchObject({ exit: 0, status: 'ok', formatVersion: 1 })
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 15000)

test('readable examples distinguish module registration from runtime readiness', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-offline-readable-'))
  try {
    const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'))
    const args = [join(import.meta.dirname, 'cli.ts'), 'examples', 'search', 'review.notice', '--app-info']
    for (const registered of [false, true]) {
      const input = JSON.stringify({ version, modules: registered ? ['review'] : [] })
      const readable = spawnSync('bun', args, { cwd, input, encoding: 'utf8' })
      expect(readable.status).toBe(0)
      expect(readable.stdout).toContain('Registration: ' + (registered ? 'registered' : 'disabled'))
      expect(readable.stdout).toContain('Readiness: unknown')
      expect(readable.stdout.includes('Enable required modules: review')).toBe(!registered)
    }
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 15000)

test('seed lists local scenarios without importing them and plans only the requested dependency graph', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-seed-'))
  const invoke = (args: string[], mode = 'test') => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'seed', ...args, '--json'],
    { cwd, encoding: 'utf8', env: { ...process.env, NODE_ENV: mode } })
  try {
    expect(JSON.parse(invoke([]).stdout)).toEqual({ scenarios: [] })
    const seeds = join(cwd, 'seeds')
    mkdirSync(seeds)
    writeFileSync(join(cwd, 'app.config.ts'), "throw Error('must not load configuration')")
    writeFileSync(join(seeds, 'unrelated.ts'), "throw Error('must not load another scenario')")
    symlinkSync(join(seeds, 'unrelated.ts'), join(seeds, 'linked.ts'))
    writeFileSync(join(seeds, 'blog.ts'), `
      import { Model, text, reference } from ${JSON.stringify(join(import.meta.dirname, 'models/declarations.ts'))}
      export default run => {
        const author = Model({ name: 'author', schema: { name: text() } })
        const post = Model({ name: 'post', schema: { owner: reference('author') } })
        const writer = run.define(author, () => ({ name: 'fixture-private' })).build()
        const article = run.define(post, () => ({ owner: writer.key })).build()
        return [article, writer]
      }`)
    expect(JSON.parse(invoke(['--list']).stdout)).toEqual({ scenarios: ['blog', 'unrelated'] })
    const planned = invoke(['blog', '--plan', '--seed', '42'])
    expect(planned.status, planned.stderr + planned.stdout).toBe(0)
    expect(JSON.parse(planned.stdout)).toEqual({ scenario: 'blog', seed: 42, records: [
      { key: 'author:1', model: 'author', dependencies: [], status: 'planned' },
      { key: 'post:1', model: 'post', dependencies: ['author:1'], status: 'planned' },
    ] })
    for (const args of [['blog'], ['../blog', '--plan'], ['linked', '--plan'], ['blog', '--plan', '--seed', '1.5']])
      expect(invoke(args).status).toBe(1)
    expect(invoke(['blog', '--plan'], 'production').status).toBe(1)
    expect(readdirSync(cwd).sort()).toEqual(['app.config.ts', 'seeds'])
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 30000)

test('static discovery mirrors help and normalizes aliases without importing a project', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-commands-'))
  const invoke = (...args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), ...args], { cwd, encoding: 'utf8' })
  try {
    const index = invoke('commands', '--json')
    expect(index.status).toBe(0)
    const report = JSON.parse(index.stdout)
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'))
    expect(report).toMatchObject({ schemaVersion: 1, namespace: 'framework', version: manifest.version })
    const names = report.commands.flatMap((entry: { name: string, aliases: string[] }) => [entry.name, ...entry.aliases])
    const help = invoke('--help').stdout.split('\n\n')[2]!
    expect(new Set(names.filter((name: string) => !name.includes(' ')))).toEqual(new Set(help.split('\n').map(line => line.split(' ')[0])))
    writeFileSync(join(cwd, 'app.config.ts'), 'throw new Error("unexpected import")')
    expect(invoke('commands', '--json').stdout).toBe(index.stdout)
    const describe = (name: string) => JSON.parse(invoke('commands', 'describe', name, '--json').stdout).commands[0]
    expect(describe('models:list')).toMatchObject({
      name: 'models', json: 'supported', effects: { classification: 'read-only', applicationConfig: 'loads' },
    })
    expect(describe('search status').name).toBe('search:status')
    expect(describe('agents:update').json).toBe('unsupported')
    expect(describe('types:generate').json).toBe('check-only')
    expect(describe('docs').help).toHaveLength(2)
    expect(describe('app:contract')).toMatchObject({
      name: 'app:contract', json: 'supported', outputFormat: 'aonida.public-contract v2',
      effects: { classification: 'read-only', applicationConfig: 'loads' },
    })
    expect(describe('model:create')).toMatchObject({
      name: 'model:create',
      outputFormat: 'framework.declaration-plan.v1',
      mutuallyExclusive: [],
    })
    expect(describe('job:create')).toMatchObject({ name: 'job:create', outputFormat: 'framework.declaration-plan.v1' })
    expect(describe('workflow:create')).toMatchObject({ name: 'workflow:create', outputFormat: 'framework.declaration-plan.v1' })
    expect(describe('field:create')).toMatchObject({ name: 'field:create', outputFormat: 'framework.declaration-plan.v1' })
    expect(describe('email:create')).toMatchObject({ name: 'email:create', outputFormat: 'framework.declaration-plan.v1' })
    expect(describe('page:create')).toMatchObject({ name: 'page:create', outputFormat: 'framework.declaration-plan.v1' })
    expect(describe('widget:create')).toMatchObject({ name: 'widget:create', outputFormat: 'framework.declaration-plan.v1' })
    expect(describe('provider:create')).toMatchObject({ name: 'provider:create', outputFormat: 'framework.declaration-plan.v1' })
    expect(describe('test:create')).toMatchObject({ name: 'test:create', outputFormat: 'framework.declaration-plan.v1' })
    expect(describe('jobs:worker')).toMatchObject({
      effects: { backgroundWork: 'unknown', longRunning: 'unknown' },
    })
    expect(describe('migration:adopt')).toMatchObject({
      name: 'migration:adopt',
      mutuallyExclusive: [['--dry-run', '--baseline']],
    })
    const check = (name: string, ...args: string[]) =>
      JSON.parse(invoke('commands', 'check', name, ...args, '--json').stdout)
    expect(check('app:contract', 'articles')).toMatchObject({ valid: true, executed: false })
    expect(check('app:contract', 'articles', '--baseline', 'baseline.json')).toMatchObject({ valid: true })
    expect(check('app:contract')).toMatchObject({ valid: false })
    expect(check('app:contract', 'articles', '--baseline')).toMatchObject({ valid: false })
    expect(check('models:list')).toMatchObject({ command: 'models', valid: true, executed: false })
    expect(check('docs', 'search', 'one', 'two')).toMatchObject({ valid: false })
    expect(check('migration:adopt', 'catalog')).toMatchObject({ effects: { database: 'reads-writes', classification: 'write' } })
    expect(check('migration:adopt', 'catalog', '--dry-run')).toMatchObject({ effects: { database: 'reads', localWrites: [] } })
    expect(check('model:create', 'post', '--apply', 'a'.repeat(64))).toMatchObject({ effects: { classification: 'write' } })
    expect(check('model:create', 'post', '--apply', 'a'.repeat(64))).toMatchObject({
      effects: { localWrites: ['model source file', 'app.config.ts with --apply'] },
    })
    expect(check('model:create', 'post', '--move', 'existing')).toMatchObject({ valid: false })
    expect(check('model:create', 'post')).toMatchObject({ effects: { localWrites: [], classification: 'read-only' } })
    expect(check('job:create', 'refreshIndex', '--module', 'orders')).toMatchObject({ valid: true, effects: { localWrites: [], classification: 'read-only' } })
    expect(check('workflow:create', 'fulfillOrder', '--module', 'orders', '--permission', 'orders:fulfillOrder')).toMatchObject({ valid: true })
    expect(check('workflow:create', 'fulfillOrder', '--module', 'orders')).toMatchObject({ valid: false })
    expect(check('field:create', 'barcodeLabel', '--module', 'orders')).toMatchObject({ valid: true })
    expect(check('email:create', 'orderConfirmation', '--module', 'orders')).toMatchObject({ valid: true })
    expect(check('page:create', 'inventory', '--module', 'orders')).toMatchObject({ valid: true })
    expect(check('widget:create', 'summary', '--module', 'orders')).toMatchObject({ valid: true })
    expect(check('provider:create', 'email')).toMatchObject({ valid: true, effects: { localWrites: [], classification: 'read-only' } })
    expect(check('provider:create', 'storage', 'media', '--apply', 'a'.repeat(64))).toMatchObject({ valid: true, effects: { classification: 'write' } })
    expect(check('test:create', 'orders')).toMatchObject({ valid: true, effects: { localWrites: [], classification: 'read-only' } })
    expect(check('test:create', 'orders', '--apply', 'a'.repeat(64))).toMatchObject({ valid: true, effects: { classification: 'write' } })
    expect(check('operation:create', 'approveOrder', '--module', 'orders', '--permission', 'orders:approveOrder')).toMatchObject({ valid: true, effects: { localWrites: [], classification: 'read-only' } })
    expect(check('operation:create', 'approveOrder', '--module', 'orders', '--permission', 'other:approveOrder')).toMatchObject({ valid: false })
    expect(check('operation:create', 'approveOrder', '--module', 'orders', '--permission', 'orders:approveOrder', '--apply', 'a'.repeat(64))).toMatchObject({ effects: { classification: 'write' } })
    expect(check('docs', 'search')).toMatchObject({ valid: false })
    expect(check('docs', 'search', 'offline')).toMatchObject({ valid: true, executed: false })
    expect(check('agents:update', '--check')).toMatchObject({ valid: true })
    expect(check('agents:update', '--check', '--check')).toMatchObject({ valid: false })
    expect(check('types:generate', 'content.ts', '--check')).toMatchObject({ valid: true })
    expect(check('types:generate')).toMatchObject({ valid: true })
    expect(check('model:create', 'post')).toMatchObject({ valid: true })
    expect(check('model:create', 'Post')).toMatchObject({ valid: false })
    expect(check('module:create', 'editorial', '--move', 'Post')).toMatchObject({ valid: false })
    expect(check('module:create', 'editorial', '--move', 'post')).toMatchObject({ valid: true })
    expect(check('app:info', '--only', 'modules')).toMatchObject({ valid: true, executed: false })
    expect(check('app:info', '--operation', 'review.read', '--module', 'review')).toMatchObject({ valid: true })
    expect(check('app:info', '--module', '--operation')).toMatchObject({ valid: false })
    expect(check('app:info', '--only', 'unknown')).toMatchObject({ valid: false })
    expect(check('model:create')).toMatchObject({ valid: false })
    expect(check('migration:adopt', 'catalog', '--dry-run', '--baseline')).toMatchObject({ valid: false })
    expect(check('migration:review', '--database')).toMatchObject({ valid: false })
    expect(check('migration:review', 'baseline.json', '--database')).toMatchObject({ valid: true })
    expect(check('types:generate', '--check', 'content.ts')).toMatchObject({ valid: false })
    expect(check('model:create', 'Post', '--apply')).toMatchObject({ valid: false })
    expect(check('models', 'unexpected')).toMatchObject({ valid: false })
    expect(check('models', '--only', 'modules')).toMatchObject({ valid: false })
    expect(check('dev')).toMatchObject({ valid: false, executed: false })
    const management = JSON.parse(invoke('commands', 'management', '--json').stdout)
    expect(management.namespace).toBe('management')
    expect(management.commands.length).toBeGreaterThan(0)
    for (const args of [['describe'], ['describe', 'private-input'], ['--json']]) {
      const bad = invoke('commands', ...args, '--json')
      expect(bad.status).toBe(1)
      expect(bad.stdout + bad.stderr).not.toContain('private-input')
    }
    expect(readdirSync(cwd)).toEqual(['app.config.ts'])
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 30000)
test('compact app info pipes complete registration evidence without implying project freshness', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-registration-'))
  const invoke = (args: string[], input = '') => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), ...args, '--json'], {
    cwd, input, encoding: 'utf8',
  })
  try {
    const source = join(cwd, 'app.config.ts')
    writeFileSync(source, `
      console.log('private-sentinel')
      export default { models: [], modules: [{ name: 'review' }, { name: 'disabled', enabled: false }] }
    `)
    const compact = invoke(['app:info', '--only', 'modules'])
    expect(compact.status, compact.stdout).toBe(0)
    const snapshot = JSON.parse(compact.stdout)
    const full = JSON.parse(invoke(['app:info']).stdout)
    expect(full.modules).toEqual(['review'])
    expect(snapshot).toEqual({ version: full.version, kind: 'module-registration', formatVersion: 1, modules: full.modules })
    expect(compact.stdout + compact.stderr).not.toContain('private-sentinel')
    writeFileSync(source, `
      import { Model, text } from ${JSON.stringify(join(import.meta.dirname, 'models/declarations.ts'))}
      const models = Array.from({ length: 1000 }, (_, i) => Model({
        name: 'record' + String.fromCharCode(97 + Math.floor(i / 676), 97 + Math.floor(i / 26) % 26, 97 + i % 26),
        schema: Object.fromEntries(Array.from({ length: 16 }, (_, j) => ['field' + j, text()])),
      }))
      export default { models, modules: [{ name: 'review' }] }
    `)
    const large = invoke(['app:info', '--only', 'modules'])
    expect(large.status, large.stdout).toBe(0)
    expect(large.stdout).toBe(compact.stdout)
    expect(invoke(['app:info', '--only', 'unknown']).status).toBe(1)
    writeFileSync(source, 'throw Error("offline reader executed the app")')
    const lookup = (input: string) => JSON.parse(invoke(['examples', 'search', 'review.notice', '--app-info'], input).stdout)
    expect(lookup(compact.stdout).results[0].availability).toMatchObject({
      registration: 'registered', readiness: 'unknown', contribution: 'unknown', evidence: 'unverified_snapshot',
    })
    expect(lookup(JSON.stringify({ ...snapshot, formatVersion: 2 })).status).toBe('invalid_app_info')
    expect(lookup(JSON.stringify({ ...snapshot, truncated: true })).status).toBe('invalid_app_info')
    const limit = compact.stdout.padEnd(1024 * 1024)
    expect(lookup(limit).status).toBe('ok')
    expect(lookup(limit + ' ').status).toBe('invalid_app_info')
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 30000)

test('query:check validates one public Content query offline with bounded, sanitized JSON results', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-query-check-'))
  const missingCwd = mkdtempSync(join(tmpdir(), 'aonida-query-check-missing-'))
  const invoke = (input: string, args = ['query:check', '--json'], directory = cwd) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), ...args], {
    cwd: directory, input, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, DATABASE_URL: 'postgres://127.0.0.1:1/aonida_test' },
  })
  try {
    symlinkSync(join(import.meta.dirname, '../../../node_modules'), join(cwd, 'node_modules'), 'dir')
    writeFileSync(join(cwd, 'app.config.ts'), `
      import { Model, text } from ${JSON.stringify(join(import.meta.dirname, 'models/declarations.ts'))}
      export default { database: { url: 'postgres://127.0.0.1:1/aonida_test' }, models: [Model({
        name: 'articles', content: { public: true }, schema: {
          title: text({ content: { public: true, filter: ['equals'], sort: true } }),
          privateNote: text(),
        },
      })] }
    `)

    const request = JSON.stringify({ name: 'agent_query', query: {
      model: 'articles', select: { title: true }, sort: 'title:nulls-last', pagination: { page: 1, limit: 5 },
    } })
    const valid = invoke(request)
    expect(valid.status, valid.stderr + valid.stdout).toBe(0)
    expect(valid.stderr).toBe('')
    expect(JSON.parse(valid.stdout)).toEqual({
      status: 'valid', phase: 'validation', code: 'QUERY_VALID', name: 'agent_query', runtimeAuthorization: 'not_checked',
    })
    expect(invoke(request).stdout).toBe(valid.stdout)

    for (const sort of [
      'title:nulls-first', 'title:nulls-last', '-title:nulls-first', '-title:nulls-last',
    ]) {
      const checkedSort = invoke(JSON.stringify({ model: 'articles', sort }))
      expect(checkedSort.status, checkedSort.stderr + checkedSort.stdout).toBe(0)
      expect(JSON.parse(checkedSort.stdout)).toMatchObject({ status: 'valid', code: 'QUERY_VALID' })
    }
    for (const sort of ['title:nulls-middle', 'title:nulls-first:nulls-last']) {
      const rejectedSort = invoke(JSON.stringify({ model: 'articles', sort }))
      expect(rejectedSort.status).toBe(1)
      expect(JSON.parse(rejectedSort.stdout)).toMatchObject({ status: 'invalid', code: 'INVALID_SORT' })
    }

    for (const args of [
      ['query:check', '--json', 'extra'],
      ['query:check', '--json', '--extra'],
      ['query:check', '--json', '--json'],
    ]) {
      const invalidArgs = invoke(request, args)
      expect(invalidArgs.status).toBe(1)
      expect(JSON.parse(invalidArgs.stdout)).toMatchObject({ diagnostic: { code: 'COMMAND_FAILED' } })
      expect(Buffer.byteLength(invalidArgs.stdout)).toBeLessThan(2048)
    }

    const invalidField = invoke(JSON.stringify({ model: 'articles', select: { privateNote: true } }))
    expect(invalidField.status).toBe(1)
    expect(JSON.parse(invalidField.stdout)).toMatchObject({ status: 'invalid', code: 'INVALID_SELECTION', path: 'select.privateNote' })

    const invalidOperator = invoke(JSON.stringify({ model: 'articles', where: { title: { regex: 'private-input-sentinel' } } }))
    expect(invalidOperator.status).toBe(1)
    expect(JSON.parse(invalidOperator.stdout)).toMatchObject({ status: 'invalid', code: 'INVALID_FILTER', path: 'where.title.regex' })
    expect(invalidOperator.stdout).not.toContain('private-input-sentinel')

    const invalidPagination = invoke(JSON.stringify({ model: 'articles', pagination: { page: 0 } }))
    expect(invalidPagination.status).toBe(1)
    expect(JSON.parse(invalidPagination.stdout)).toMatchObject({ status: 'invalid', code: 'INVALID_PAGINATION', path: 'pagination' })

    const unsupported = invoke(JSON.stringify({ operation: 'search', model: 'articles', search: 'private-input-sentinel' }))
    expect(unsupported.status).toBe(1)
    expect(JSON.parse(unsupported.stdout)).toMatchObject({ status: 'unsupported', code: 'UNSUPPORTED_QUERY_KIND', path: 'operation' })
    expect(unsupported.stdout).not.toContain('private-input-sentinel')

    const invalidJson = invoke('{')
    expect(invalidJson.status).toBe(2)
    expect(JSON.parse(invalidJson.stdout)).toMatchObject({ status: 'invalid', phase: 'input', code: 'INVALID_QUERY_JSON', path: 'input' })

    const tooLarge = invoke(JSON.stringify({ model: 'articles', padding: 'x'.repeat(65 * 1024) }))
    expect(tooLarge.status).toBe(2)
    expect(JSON.parse(tooLarge.stdout)).toMatchObject({ status: 'invalid', phase: 'input', code: 'QUERY_INPUT_TOO_LARGE' })
    expect(Buffer.byteLength(tooLarge.stdout)).toBeLessThan(2048)

    const missing = invoke(request, ['query:check', '--json'], missingCwd)
    expect(missing.status).toBe(2)
    expect(JSON.parse(missing.stdout)).toMatchObject({ status: 'unavailable', phase: 'prerequisite', code: 'APPLICATION_CONFIG_MISSING' })
    expect(missing.stdout).not.toBe(invalidJson.stdout)
  } finally {
    rmSync(cwd, { force: true, recursive: true })
    rmSync(missingCwd, { force: true, recursive: true })
  }
}, 60000)

test('query:check cancels an oversized input stream without waiting for more data', async () => {
  let reads = 0
  let cancellations = 0
  const stream: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]() {
      return {
        next: async () => {
          reads++
          if (reads === 1) return { done: false, value: new Uint8Array(64 * 1024 + 1) }
          return new Promise<IteratorResult<Uint8Array>>(() => {})
        },
        return: async () => {
          cancellations++
          return { done: true, value: undefined }
        },
      }
    },
  }
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      readQueryCheckInput(stream, false),
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Input reader waited for pipe completion.')), 250) }),
    ])
    expect(result).toMatchObject({ report: { code: 'QUERY_INPUT_TOO_LARGE' }, exitCode: 2 })
    expect(reads).toBe(1)
    expect(cancellations).toBe(1)
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}, 5000)

test('app info returns focused module and operation evidence without claiming missing peers are registered', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'aonida-operation-info-'))
  const invoke = (args: string[]) => spawnSync('bun', [join(import.meta.dirname, 'cli.ts'), 'app:info', ...args, '--json'], { cwd, encoding: 'utf8' })
  try {
    writeFileSync(join(cwd, 'app.config.ts'), `
      import { Operation } from ${JSON.stringify(join(import.meta.dirname, 'application/instance.ts'))}
      import { z } from ${JSON.stringify(join(import.meta.dirname, '../node_modules/zod'))}
      const operation = name => Operation.query({ name, input: z.object({ id: z.string() }), output: z.object({ id: z.string() }), access: { permission: 'documents:read' }, run: () => ({ id: 'fixture' }) })
      export default { models: [], modules: [
        { name: 'review', modules: { required: ['search'], optional: ['identity'] }, operations: [operation('review.list'), operation('review.read')] },
        { name: 'search', operations: [operation('search.find')] },
        { name: 'disabled', enabled: false, operations: [operation('disabled.read')] },
      ] }
    `)
    const moduleResult = invoke(['--module', 'review'])
    expect(moduleResult.status, moduleResult.stdout + moduleResult.stderr).toBe(0)
    const moduleReport = JSON.parse(moduleResult.stdout)
    expect(moduleReport).toMatchObject({ kind: 'operation-inspection', status: 'registered', module: 'review', total: 2 })
    expect(moduleReport.operations).toHaveLength(2)
    expect(moduleReport.operations[0]).toMatchObject({ module: 'review', name: 'review.list', status: 'found', dependencies: {
      required: ['search'], optional: ['identity'], missing: [], missingOptional: ['identity'], activeOptional: [],
    } })
    const specific = invoke(['--operation', 'review.read', '--module', 'review'])
    expect(specific.status).toBe(0)
    expect(JSON.parse(specific.stdout)).toMatchObject({ status: 'found', operations: [{ name: 'review.read', module: 'review' }] })
    const unscoped = invoke(['--operation', 'review.list'])
    expect(unscoped.status).toBe(0)
    expect(JSON.parse(unscoped.stdout)).toMatchObject({ status: 'found', operations: [{ module: 'review', name: 'review.list' }] })
    expect(JSON.parse(invoke(['--module', 'disabled']).stdout)).toMatchObject({ status: 'disabled', operations: [] })
    const unknown = invoke(['--operation', 'missing.read'])
    expect(unknown.status).toBe(2)
    expect(JSON.parse(unknown.stdout)).toMatchObject({ status: 'unknown', operation: 'missing.read' })
    expect(invoke(['--module', 'review']).stdout).not.toContain('run')
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}, 30000)
