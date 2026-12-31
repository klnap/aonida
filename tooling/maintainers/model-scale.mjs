import { acceptedCompilerSample } from './model-scale-result.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { resolve } from 'node:path'
import ts from 'typescript'

const defaultSizes = [10, 100, 300, 500, 1000]
const revision = (() => {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() }
  catch { return 'unknown' }
})()

const legacySize = /^\d+$/.test(process.argv[2] ?? '')
if (legacySize) {
  const mode = process.argv.includes('--inferred-export') ? 'inferred' : 'bounded'
  const child = spawnSync(process.execPath, [process.argv[1], '--sample', process.argv[2], process.argv[3], mode, '1'], {
    encoding: 'utf8',
  })
  if (child.stdout) process.stdout.write(child.stdout)
  process.exitCode = child.status ?? 1
  if (!child.stdout) process.exitCode = 1
} else if (process.argv[2] !== '--sample' && process.argv[2] !== '--runtime') {
  const args = process.argv.slice(2)
  const value = (name, fallback) => {
    const index = args.indexOf(name)
    return index < 0 ? fallback : args[index + 1]
  }
  const sizes = (value('--sizes', defaultSizes.join(',')) ?? '').split(',').map(Number)
  const runs = Number(value('--runs', '2'))
  const kinds = (value('--kinds', 'minimal,nested') ?? '').split(',')
  const runtimeSizes = (value('--runtime-sizes', '') ?? '').split(',').filter(Boolean).map(Number)
  const runtimeRuns = Number(value('--runtime-runs', '1'))
  const runtimeKinds = (value('--runtime-kinds', 'minimal,nested') ?? '').split(',')
  assert.ok(sizes.length && sizes.every(size => Number.isSafeInteger(size) && size > 0), 'sizes must be positive integers')
  assert.ok(Number.isSafeInteger(runs) && runs >= 1, 'runs must be a positive integer')
  assert.ok(kinds.length && kinds.every(kind => ['minimal', 'nested'].includes(kind)), 'kinds must be minimal and/or nested')
  assert.ok(runtimeSizes.every(size => Number.isSafeInteger(size) && size > 0), 'runtime-sizes must be positive integers')
  assert.ok(Number.isSafeInteger(runtimeRuns) && runtimeRuns >= 1, 'runtime-runs must be a positive integer')
  assert.ok(runtimeKinds.length && runtimeKinds.every(kind => ['minimal', 'nested'].includes(kind)), 'runtime-kinds must be minimal and/or nested')

  let matrixFailed = false
  for (const kind of kinds) {
    for (const size of sizes) {
      for (let run = 1; run <= runs; run++) {
        for (const mode of ['bounded', 'inferred']) {
          const child = spawnSync(process.execPath, [process.argv[1], '--sample', String(size), kind, mode, String(run)], {
            encoding: 'utf8',
            maxBuffer: 8 << 20,
          })
          const row = child.stdout?.trim().split('\n').map(line => {
            try { return JSON.parse(line) } catch { return undefined }
          }).findLast(value => value && value.schemaHash)
          const result = row ?? {
            revision,
            kind,
            size,
            run,
            sample: run,
            processIdentity: { pid: child.pid ?? null, state: 'cold' },
            export: mode,
            schemaHash: 'unavailable',
            fixtureHash: 'unavailable',
            inputHash: 'unavailable',
            toolchain: { node: process.version, typescript: ts.version },
            sampleCount: 0,
            elapsedMs: null,
            moduleImportMs: null,
            modelConstructionMs: null,
            phasesMs: {},
            memory: { rssBytes: null, heapUsedBytes: null, peakRssBytes: null },
            artifactBytes: null,
            compressedArtifactBytes: null,
            compilerStatus: 'failed',
            failedSamples: [{
              phase: 'child-process',
              status: child.error ? `spawn-error-${child.error.code ?? 'unknown'}` : `exit-${child.status ?? child.signal ?? 'unknown'}`,
              diagnostics: [],
            }],
          }
          process.stdout.write(JSON.stringify(result) + '\n')
          if (child.error || child.status !== 0 || !row) matrixFailed = true
          if (!acceptedCompilerSample(mode, result)) matrixFailed = true
        }
      }
    }
  }
  for (const kind of runtimeKinds) {
    for (const size of runtimeSizes) {
      for (let run = 1; run <= runtimeRuns; run++) {
        const child = spawnSync(process.execPath, [process.argv[1], '--runtime', String(size), kind, String(run)], {
          encoding: 'utf8',
          maxBuffer: 8 << 20,
        })
        const row = child.stdout?.trim().split('\n').map(line => {
          try { return JSON.parse(line) } catch { return undefined }
        }).findLast(value => value && value.status)
        const result = row ?? {
          revision, profile: 'api-host', kind, size, run, sample: run, sampleCount: 0,
          processIdentity: { pid: child.pid ?? null, state: 'cold' },
          fixtureHash: 'unavailable', inputHash: 'unavailable',
          memory: { rssBytes: null, heapUsedBytes: null, peakRssBytes: null },
          status: 'failed', failedPhase: 'child-process',
          error: child.error ? `spawn-error-${child.error.code ?? 'unknown'}` : `exit-${child.status ?? child.signal ?? 'unknown'}`,
        }
        result.profile = 'api-host'
        process.stdout.write(JSON.stringify(result) + '\n')
        if (child.error || child.status !== 0 || result.status !== 'ready') matrixFailed = true
      }
    }
  }
  process.exitCode = matrixFailed ? 1 : 0
} else if (process.argv[2] === '--runtime') {
  const [, , , rawSize, kind, rawRun] = process.argv
  const size = Number(rawSize)
  const run = Number(rawRun)
  const started = performance.now()
  let app
  let fixture
  let phase = 'database-configuration'
  const phasesMs = {}
  let fixtureSetupMs = null
  let fixtureSchemaSetupMs = null
  let fixtureSchemaFailure
  let preInitMemory
  let postReadyReadIdleMemory
  let fixtureHash = null
  const idleSettleMs = 250
  try {
    assert.ok(Number.isSafeInteger(size) && size > 0)
    assert.ok(['minimal', 'nested'].includes(kind))
    const nested = kind === 'nested'
    const modelNames = Array.from({ length: size }, (_, i) =>
      'record' + String.fromCharCode(97 + Math.floor(i / 676), 97 + (Math.floor(i / 26) % 26), 97 + (i % 26)))
    fixtureHash = createHash('sha256').update(JSON.stringify({
      profile: 'api-host', kind, size,
      models: modelNames.map(name => ({ name, fields: nested ? ['title', 'details.code', 'tier'] : ['title'] })),
      migrations: 'apps/playground/migrations',
      request: 'locale.get',
    })).digest('hex')
    const adminUrl = process.env.AONIDA_TEST_POSTGRES_ADMIN_URL
    if (!adminUrl) throw Object.assign(new Error('Set AONIDA_TEST_POSTGRES_ADMIN_URL to a disposable loopback PostgreSQL cluster.'), { code: 'RUNTIME_DATABASE_UNAVAILABLE' })
    phase = 'module-import'
    const importStarted = performance.now()
    const { Model, Config, createApp } = await import('aonida')
    const { text, group, select } = await import('aonida/fields')
    const { createTestDatabase } = await import('aonida/testing')
    phasesMs.moduleImport = performance.now() - importStarted
    const fixtureStarted = performance.now()
    fixture = await createTestDatabase({ adminUrl, migrations: resolve('apps/playground/migrations') })
    fixtureSetupMs = performance.now() - fixtureStarted
    preInitMemory = process.memoryUsage()
    phase = 'model-schema-provision'
    const schemaStarted = performance.now()
    const schemaProcess = spawnSync('bun', [resolve('tooling/maintainers/model-scale-schema.mjs'), String(size), kind], {
      encoding: 'utf8',
      maxBuffer: 8 << 20,
      env: { ...process.env, AONIDA_SCALE_DATABASE_URL: fixture.url },
    })
    fixtureSchemaSetupMs = performance.now() - schemaStarted
    const schemaRow = schemaProcess.stdout?.trim().split('\n').map(line => {
      try { return JSON.parse(line) } catch { return undefined }
    }).findLast(value => value && value.status)
    if (schemaProcess.error || schemaProcess.status !== 0 || schemaRow?.status !== 'applied') {
      fixtureSchemaFailure = schemaProcess.stderr?.trim().split('\n').map(line => {
        try { return JSON.parse(line) } catch { return undefined }
      }).findLast(value => value && value.status === 'failed')
      throw Object.assign(new Error('Could not provision the generated models in the disposable database.'), {
        code: 'MODEL_SCHEMA_PROVISION_FAILED',
      })
    }
    phase = 'model-construction'
    const constructionStarted = performance.now()
    const models = modelNames.map(name => Model({
      name,
      schema: {
        title: text(),
        ...(nested && {
          details: group({ fields: { code: text().optional() } }),
          tier: select({ options: ['low', 'high'] }),
        }),
      },
    }))
    phasesMs.modelConstruction = performance.now() - constructionStarted
    phase = 'config-resolution'
    const configStarted = performance.now()
    const config = Config({ models })
    phasesMs.configResolution = performance.now() - configStarted
    phase = 'app-readiness'
    const appStarted = performance.now()
    app = await createApp({ ...config, database: { url: fixture.url, migrations: resolve('apps/playground/migrations') }, logger: () => {} }, { production: false })
    const ready = await app.ready()
    phasesMs.appReadiness = performance.now() - appStarted
    let response = null
    if (ready) {
      phase = 'first-useful-response'
      const requestStarted = performance.now()
      response = await app.run(({ locale }) => locale.get())
      phasesMs.firstUsefulResponse = performance.now() - requestStarted
      assert.equal(typeof response?.initialized, 'boolean', 'locale response omitted project initialization state')
      response = { initialized: response.initialized, localeCount: response.locales.length }
      await new Promise(resolve => setTimeout(resolve, idleSettleMs))
      postReadyReadIdleMemory = process.memoryUsage()
    }
    process.stdout.write(JSON.stringify({
      revision, profile: 'api-host', kind, size, run, sample: run, sampleCount: 1,
      fixtureHash, inputHash: fixtureHash, pid: process.pid, processIdentity: { pid: process.pid, state: 'cold' }, processState: 'cold',
      status: ready ? 'ready' : 'not-ready', fixtureSetupMs, fixtureSchemaSetupMs, phasesMs,
      elapsedMs: performance.now() - started,
      memory: {
        preInitRssBytes: preInitMemory?.rss ?? null, preInitHeapUsedBytes: preInitMemory?.heapUsed ?? null,
        postReadyReadIdleRssBytes: postReadyReadIdleMemory?.rss ?? null,
        postReadyReadIdleHeapUsedBytes: postReadyReadIdleMemory?.heapUsed ?? null,
        idleSettleMs: postReadyReadIdleMemory ? idleSettleMs : null,
        rssBytes: process.memoryUsage().rss, heapUsedBytes: process.memoryUsage().heapUsed,
        peakRssBytes: process.resourceUsage().maxRSS * 1024,
      },
      response,
    }) + '\n')
  } catch (error) {
    process.exitCode = error?.code === 'RUNTIME_DATABASE_UNAVAILABLE' ? 0 : 1
    process.stdout.write(JSON.stringify({
      revision, profile: 'api-host', kind, size, run, sample: run, sampleCount: 1,
      fixtureHash, inputHash: fixtureHash, pid: process.pid, processIdentity: { pid: process.pid, state: 'cold' }, processState: 'cold',
      status: error?.code === 'RUNTIME_DATABASE_UNAVAILABLE' ? 'unavailable' : 'failed', failedPhase: phase,
      fixtureSetupMs, fixtureSchemaSetupMs, fixtureSchemaFailure,
      code: error?.code ?? null,
      phasesMs, elapsedMs: performance.now() - started,
      memory: {
        preInitRssBytes: preInitMemory?.rss ?? null, preInitHeapUsedBytes: preInitMemory?.heapUsed ?? null,
        postReadyReadIdleRssBytes: postReadyReadIdleMemory?.rss ?? null,
        postReadyReadIdleHeapUsedBytes: postReadyReadIdleMemory?.heapUsed ?? null,
        idleSettleMs: postReadyReadIdleMemory ? idleSettleMs : null,
        rssBytes: process.memoryUsage().rss, heapUsedBytes: process.memoryUsage().heapUsed,
        peakRssBytes: process.resourceUsage().maxRSS * 1024,
      },
      errorName: error instanceof Error ? error.name : 'unknown',
    }) + '\n')
  } finally {
    try { await app?.close() }
    finally { await fixture?.dispose() }
  }
} else {
  const [, , , rawSize, kind, exportMode, rawRun] = process.argv
  const size = Number(rawSize)
  const run = Number(rawRun)
  const start = performance.now()
  const failedSamples = []
  let publicDiagnostics = []
  let schemaHash = 'unavailable'
  let fixtureHash = 'unavailable'
  const phasesMs = {}
  let artifactBytes = null
  let compressedArtifactBytes = null
  let service
  try {
    assert.ok(Number.isSafeInteger(size) && size > 0)
    assert.ok(['minimal', 'nested'].includes(kind), 'kind must be minimal or nested')
    assert.ok(['bounded', 'inferred'].includes(exportMode), 'exportMode must be bounded or inferred')
    const importStarted = performance.now()
    const { Model, Config } = await import('aonida')
    const { text, group, select } = await import('aonida/fields')
    const importMs = performance.now() - importStarted
    const nested = kind === 'nested'
    const constructionStarted = performance.now()
    const shapes = Array.from({ length: size }, (_, i) =>
      Model({
        name: 'record' + String.fromCharCode(
          97 + Math.floor(i / 676),
          97 + (Math.floor(i / 26) % 26),
          97 + (i % 26),
        ),
        schema: {
          title: text(),
          ...(nested && {
            details: group({ fields: { code: text().optional() } }),
            tier: select({ options: ['low', 'high'] }),
          }),
        },
      }),
    )
    const modelConstructionMs = performance.now() - constructionStarted
    const configStarted = performance.now()
    const config = Config({ models: shapes })
    const configMs = performance.now() - configStarted
    const file = resolve('packages/aonida/consumer-test/scale.mts')
    const schema = nested
      ? "title: text(), details: group({ fields: { code: text().optional() } }), tier: select({ options: ['low','high'] })"
      : 'title: text()'
    const inferred = exportMode === 'inferred'
    const source = `
import { Config, Model, createApp, type AppConfig } from 'aonida'
import { text, group, select } from 'aonida/fields'
${shapes.map(({ name }) => 'export const ' + name + " = Model({ name: '" + name + "', schema: { " + schema + ' } })').join('\n')}
const config = Config({ models: [${shapes.map(({ name }) => name).join(', ')}] })
const runtimeConfig${inferred ? '' : ': AppConfig'} = config
export default runtimeConfig
const app = await createApp(config)
const row = await app.api.create({ model: 'recordaaa', data: { title: 'X'${nested ? ", details: {}, tier: 'low'" : ''} } })
row.title
// @ts-expect-error a generated consumer must reject undeclared fields
row.notADeclaredField
`
    const options = {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      declaration: true,
      emitDeclarationOnly: true,
      strict: true,
      skipLibCheck: true,
      types: ['node'],
    }
    schemaHash = createHash('sha256')
      .update(JSON.stringify({ kind, size, names: shapes.map(shape => shape.name), schema }))
      .update(JSON.stringify(options))
      .update(ts.version)
      .digest('hex')
    fixtureHash = createHash('sha256')
      .update(JSON.stringify({ kind, size, names: shapes.map(shape => shape.name), schema }))
      .digest('hex')
    service = ts.createLanguageService({
      ...ts.sys,
      getCompilationSettings: () => options,
      getScriptFileNames: () => [file],
      getScriptVersion: () => '1',
      getScriptSnapshot(path) {
        const content = path === file ? source : ts.sys.readFile(path)
        return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
      },
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    })
    const compileStarted = performance.now()
    const diagnostics = [
      ...service.getSyntacticDiagnostics(file),
      ...service.getSemanticDiagnostics(file),
    ]
    const typecheckMs = performance.now() - compileStarted
    phasesMs.typecheck = typecheckMs
    publicDiagnostics = diagnostics.map(error => ({
      code: error.code,
      message: ts.flattenDiagnosticMessageText(error.messageText, '\n'),
    }))
    if (diagnostics.length) {
      failedSamples.push({ phase: 'typecheck', status: 'failed', diagnostics: publicDiagnostics })
    }

    const emitStarted = performance.now()
    const emit = service.getEmitOutput(file, true)
    const emitMs = performance.now() - emitStarted
    phasesMs.declarationEmit = emitMs
    artifactBytes = emit.outputFiles.reduce((sum, output) => sum + Buffer.byteLength(output.text), 0)
    compressedArtifactBytes = emit.outputFiles.reduce((sum, output) => sum + gzipSync(output.text).byteLength, 0)
    if (emit.emitSkipped) {
      const program = service.getProgram()
      const declarationDiagnostics = program.getDeclarationDiagnostics(program.getSourceFile(file)).map(error => ({
        code: error.code,
        message: ts.flattenDiagnosticMessageText(error.messageText, '\n'),
      }))
      failedSamples.push({
        phase: 'declaration-emit',
        status: 'failed',
        diagnostics: declarationDiagnostics.length
          ? declarationDiagnostics
          : [{ code: null, message: 'TypeScript skipped declaration output without a diagnostic.' }],
      })
    }
    let fieldMs = null
    let modelMs = null
    let instantiations = null
    if (!inferred && !emit.emitSkipped && !diagnostics.length) {
      const complete = (needle, offset) => {
        const before = performance.now()
        const result = service.getCompletionsAtPosition(file, source.lastIndexOf(needle) + offset, {})
        return { ms: performance.now() - before, names: new Set(result?.entries.map(item => item.name)) }
      }
      const fields = complete('row.title', 4)
      assert.ok(fields.names.has('title'), 'local field completion is missing')
      const names = complete("'recordaaa'", 1)
      assert.equal(names.names.size, size, 'model completion count differs from the fixture size')
      fieldMs = fields.ms
      modelMs = names.ms
      instantiations = service.getProgram().getInstantiationCount()
      if (!emit.outputFiles.some(output => output.text.includes('runtimeConfig: AppConfig')))
        throw new Error('Bounded consumer declaration omitted runtimeConfig: AppConfig')
    }
    phasesMs.config = configMs
    const memoryUsage = process.memoryUsage()
    const result = {
      revision,
      kind,
      size,
      run,
      sample: run,
      processIdentity: { pid: process.pid, state: 'cold' },
      export: exportMode,
      schemaHash,
      fixtureHash,
      inputHash: schemaHash,
      toolchain: { node: process.version, typescript: ts.version },
      sampleCount: 1,
      elapsedMs: performance.now() - start,
      phasesMs: { ...phasesMs, localFieldCompletion: fieldMs, modelCompletion: modelMs },
      moduleImportMs: importMs,
      modelConstructionMs,
      memory: {
        rssBytes: memoryUsage.rss,
        heapUsedBytes: memoryUsage.heapUsed,
        peakRssBytes: process.resourceUsage().maxRSS * 1024,
      },
      artifactBytes,
      compressedArtifactBytes,
      compilerStatus: failedSamples.length ? 'failed' : 'passed',
      runtime: { status: 'not-requested' },
      diagnostics: publicDiagnostics,
      instantiations,
      failedSamples,
    }
    assert.equal(config.models.length, size)
    if (failedSamples.length && !acceptedCompilerSample(exportMode, { compilerStatus: 'failed', failedSamples })) process.exitCode = 1
    process.stdout.write(JSON.stringify(result) + '\n')
  } catch (error) {
    process.exitCode = 1
    failedSamples.push({
      phase: 'harness',
      status: 'failed',
      diagnostics: [{ code: error?.code ?? null, message: error instanceof Error ? error.message : String(error) }],
    })
    process.stdout.write(JSON.stringify({
      revision,
      kind,
      size,
      run,
      sample: run,
      processIdentity: { pid: process.pid, state: 'cold' },
      export: exportMode,
      schemaHash,
      fixtureHash,
      inputHash: schemaHash,
      toolchain: { node: process.version, typescript: ts.version },
      sampleCount: 1,
      elapsedMs: performance.now() - start,
      moduleImportMs: null,
      modelConstructionMs: null,
      phasesMs,
      memory: { ...process.memoryUsage(), peakRssBytes: process.resourceUsage().maxRSS * 1024 },
      artifactBytes: null,
      compressedArtifactBytes: null,
      compilerStatus: 'failed',
      runtime: { status: 'not-requested' },
      diagnostics: publicDiagnostics,
      failedSamples,
    }) + '\n')
  } finally {
    service?.dispose()
  }
}
