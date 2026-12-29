import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../..')
const revision = (() => {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() }
  catch { return 'unknown' }
})()

export function directoryFootprint(directory) {
  let bytes = 0
  let files = 0
  const pending = [directory]
  while (pending.length) {
    for (const entry of readdirSync(pending.pop(), { withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name)
      if (entry.isDirectory()) pending.push(path)
      else if (entry.isFile()) {
        bytes += lstatSync(path).size
        files++
      }
    }
  }
  return { bytes, files }
}

export function consumerModuleName(url, consumer) {
  if (!url.startsWith('file:')) return undefined
  const path = fileURLToPath(url)
  const modules = join(consumer, 'node_modules') + sep
  if (path.startsWith(modules)) {
    const parts = relative(modules, path).split(sep)
    const name = parts[0]?.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
    return name || undefined
  }
  return path.startsWith(consumer + sep) ? 'consumer' : 'external'
}

async function run() {
  const directory = mkdtempSync(join(tmpdir(), 'aonida-packed-readiness-'))
  const consumer = join(directory, 'consumer')
  const archive = join(consumer, 'aonida.tgz')
  const trace = join(directory, 'module-graph.jsonl')
  let phase = 'staging-check'
  const started = performance.now()
  let packageMetrics
  let installationMetrics
  let runtimeMetrics
  const fixture = {
    profile: 'packed-api-host',
    package: 'aonida',
    fixture: 'one-model-and-first-locale-read',
    model: { name: 'recordaaa', fields: ['title'] },
    node: process.version,
    bun: execFileSync('bun', ['--version'], { encoding: 'utf8' }).trim(),
  }
  const fixtureHash = createHash('sha256').update(JSON.stringify(fixture)).digest('hex')
  try {
    mkdirSync(consumer)
    const staged = join(root, 'packages/aonida/dist/packages/aonida/src/index.js')
    assert.ok(lstatSync(staged).isFile(), 'Build the staged framework distribution before measuring a packed consumer.')
    phase = 'package'
    execFileSync('bun', ['pm', 'pack', '--ignore-scripts', '--filename', archive], {
      cwd: join(root, 'packages/aonida'), stdio: 'ignore', timeout: 120_000,
    })
    const archiveBytes = lstatSync(archive).size
    const archiveHash = createHash('sha256').update(readFileSync(archive)).digest('hex')
    const manifest = JSON.parse(execFileSync('tar', ['-xOf', archive, 'package/package.json'], { encoding: 'utf8' }))
    assert.equal(manifest.name, 'aonida')
    packageMetrics = { name: manifest.name, version: manifest.version, compressedArchiveBytes: archiveBytes,
      archiveSha256: archiveHash }

    phase = 'install'
    writeFileSync(join(consumer, 'package.json'), JSON.stringify({
      name: 'aonida-packed-readiness', private: true, type: 'module',
      dependencies: { aonida: 'file:./aonida.tgz' },
    }))
    const home = join(directory, 'home')
    mkdirSync(home)
    const environment = {
      PATH: process.env.PATH,
      HOME: home,
      BUN_INSTALL_CACHE_DIR: join(directory, 'bun-cache'),
      npm_config_audit: 'false',
      npm_config_fund: 'false',
    }
    const installStarted = performance.now()
    execFileSync('bun', ['install', '--ignore-scripts', '--no-progress'], {
      cwd: consumer, env: environment, stdio: 'ignore', timeout: 300_000,
    })
    const installationMs = performance.now() - installStarted
    const installed = directoryFootprint(join(consumer, 'node_modules'))
    const packageInstalled = directoryFootprint(join(consumer, 'node_modules/aonida'))
    packageMetrics = { ...packageMetrics, unpackedBytes: packageInstalled.bytes, installedFiles: packageInstalled.files }
    installationMetrics = { elapsedMs: installationMs, nodeModulesBytes: installed.bytes, fileCount: installed.files }

    const runner = join(consumer, 'runtime.mjs')
    const loader = join(consumer, 'trace-loader.mjs')
    writeFileSync(loader, `import { appendFileSync } from 'node:fs'
export async function resolve(specifier, context, nextResolve) {
  const result = await nextResolve(specifier, context)
  if (result.url.startsWith('file:') && process.env.AONIDA_SCALE_MODULE_TRACE)
    appendFileSync(process.env.AONIDA_SCALE_MODULE_TRACE, JSON.stringify([context.parentURL ?? '', result.url]) + '\\n')
  return result
}
`)
    writeFileSync(runner, `import { performance } from 'node:perf_hooks'
const phasesMs = {}
const memory = { preImport: process.memoryUsage() }
let phase = 'package-import'
let app
const started = performance.now()
try {
  const { Model, Config, createApp } = await import('aonida')
  const { text } = await import('aonida/fields')
  phasesMs.packageImport = performance.now() - started
  memory.postImport = process.memoryUsage()
  const url = process.env.AONIDA_SCALE_DATABASE_URL
  if (!url) {
    process.stdout.write(JSON.stringify({ status: 'unavailable', phase: 'database-configuration', code: 'RUNTIME_DATABASE_UNAVAILABLE', phasesMs, memory, elapsedMs: performance.now() - started }) + '\\n')
  } else {
    phase = 'config-resolution'
    const constructionStarted = performance.now()
    const config = Config({ models: [Model({ name: 'recordaaa', schema: { title: text() } })] })
    phasesMs.configResolution = performance.now() - constructionStarted
    phase = 'application-readiness'
    const readyStarted = performance.now()
    app = await createApp({ ...config, database: { url, migrations: process.env.AONIDA_SCALE_MIGRATIONS }, logger: () => {} }, { production: false })
    if (!await app.ready()) throw new Error('Application readiness returned false.')
    phasesMs.appReadiness = performance.now() - readyStarted
    phase = 'first-useful-response'
    const responseStarted = performance.now()
    const response = await app.run(({ locale }) => locale.get())
    phasesMs.firstUsefulResponse = performance.now() - responseStarted
    if (!response.initialized || !response.locales.length) throw new Error('Invalid locale response.')
    await new Promise(resolve => setTimeout(resolve, 250))
    memory.postReadyIdle = process.memoryUsage()
    process.stdout.write(JSON.stringify({ status: 'ready', phasesMs, memory, peakRssBytes: process.resourceUsage().maxRSS * 1024, response: { initialized: response.initialized, localeCount: response.locales.length }, elapsedMs: performance.now() - started }) + '\\n')
  }
} catch (error) {
  process.stdout.write(JSON.stringify({ status: 'failed', phase, code: error?.code ?? null, phasesMs, memory, elapsedMs: performance.now() - started }) + '\\n')
  process.exitCode = 1
} finally {
  await app?.close()
}
`)
    // Fixture provisioning must never warm the measured host or pollute its import graph.
    async function sample(traced) {
      const adminUrl = process.env.AONIDA_TEST_POSTGRES_ADMIN_URL
      const migrations = join(root, 'apps/playground/migrations')
      phase = 'fixture-setup'
      const setupStarted = performance.now()
      const database = adminUrl && await (await import('aonida/testing')).createTestDatabase({ adminUrl, migrations })
      try {
        if (database) {
          phase = 'model-schema-provision'
          const schema = spawnSync('bun', [join(root, 'tooling/maintainers/model-scale-schema.mjs'), '1', 'minimal'], {
            cwd: root, encoding: 'utf8', timeout: 120_000,
            env: { ...environment, AONIDA_SCALE_DATABASE_URL: database.url },
          })
          if (schema.error || schema.status !== 0 || !schema.stdout.trim().split('\n').some(line => {
            try { return JSON.parse(line).status === 'applied' } catch { return false }
          })) throw Object.assign(new Error('Schema provisioning failed.'), { code: 'MODEL_SCHEMA_PROVISION_FAILED' })
        }
        const fixtureSetupMs = performance.now() - setupStarted
        phase = traced ? 'module-graph' : 'runtime'
        const start = performance.now()
        const result = spawnSync(process.execPath, traced ? ['--experimental-loader', pathToFileURL(loader).href, runner] : [runner], {
          cwd: consumer, encoding: 'utf8', timeout: 180_000, maxBuffer: 8 << 20,
          env: { ...environment, AONIDA_SCALE_MIGRATIONS: migrations,
            ...(database && { AONIDA_SCALE_DATABASE_URL: database.url }),
            ...(traced && { AONIDA_SCALE_MODULE_TRACE: trace }) },
        })
        const wallMs = performance.now() - start
        let metrics
        try { metrics = JSON.parse(result.stdout.trim().split('\n').at(-1)) } catch { /* Report a failed sample below. */ }
        if (result.error || result.status !== 0 || !metrics) {
          if (!traced) runtimeMetrics = metrics
          throw Object.assign(new Error('Packed sample failed.'), { runtimeStatus: metrics?.status })
        }
        return { ...metrics, fixtureSetupMs, wallMs, pid: result.pid }
      } finally { if (database) await database.dispose() }
    }
    runtimeMetrics = await sample(false)
    const graphRuntime = await sample(true)
    if (!graphRuntime || graphRuntime.status !== runtimeMetrics.status)
      throw Object.assign(new Error('Packed import graph probe did not reproduce the runtime status.'), { runtimeStatus: graphRuntime?.status ?? 'module-graph-unavailable' })
    const loadedEdges = readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const edges = new Set(loadedEdges.map(([from, to]) => {
      const parent = consumerModuleName(from, consumer) ?? 'entry'
      const child = consumerModuleName(to, consumer) ?? 'external'
      return parent + ' -> ' + child
    }).filter(edge => edge.split(' -> ')[0] !== edge.split(' -> ')[1]))
    const loadedPackages = new Set([...edges].flatMap(edge => edge.split(' -> ').slice(0, 2)).filter(name => name !== 'entry' && name !== 'consumer' && name !== 'external'))
    const loadedModules = new Set(loadedEdges.map(([, url]) => url))
    process.stdout.write(JSON.stringify({
      revision, profile: fixture.profile, fixtureHash, inputHash: fixtureHash, sample: 1, sampleCount: 1,
      pid: runtimeMetrics.pid, processIdentity: { pid: runtimeMetrics.pid, state: 'cold' }, toolchain: { node: process.version, bun: fixture.bun },
      status: runtimeMetrics.status, package: packageMetrics, installation: installationMetrics,
      runtime: { ...runtimeMetrics, graphProbeWallMs: graphRuntime.wallMs, graphPid: graphRuntime.pid,
        graphProbeProcess: 'separate-fresh-process-with-matching-readiness',
        loadedModuleCount: loadedModules.size, loadedPackages: [...loadedPackages].sort((a, b) => a.localeCompare(b)),
        moduleGraph: [...edges].sort((a, b) => a.localeCompare(b)) },
      elapsedMs: performance.now() - started,
    }) + '\n')
    if (runtimeMetrics.status === 'failed') process.exitCode = 1
  } catch (error) {
    process.stdout.write(JSON.stringify({ revision, profile: fixture.profile, fixtureHash, inputHash: fixtureHash,
      sample: 1, sampleCount: 1, pid: process.pid, processIdentity: { pid: process.pid, state: 'cold' },
      package: packageMetrics, installation: installationMetrics, status: 'failed', failedPhase: phase,
      code: error?.code ?? null, runtimeStatus: error?.runtimeStatus,
      runtimePhase: runtimeMetrics?.phase, runtimeCode: runtimeMetrics?.code,
      errorName: error instanceof Error ? error.name : 'unknown',
      elapsedMs: performance.now() - started }) + '\n')
    process.exitCode = 1
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await run()
