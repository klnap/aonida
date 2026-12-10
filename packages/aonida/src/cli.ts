#!/usr/bin/env bun

import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { updateAgentRules } from './agent-rules.js'

const commands = [
  'dev [--built]       Run the development Dashboard and API.',
  'build               Build the Dashboard and server configuration.',
  'start               Start the built application behind an HTTPS reverse proxy.',
  'migration:create    Generate a migration against the configured database.',
  'migrate             Apply pending migrations.',
  'migration:status    Report migration history and pending changes.',
  'outbox:process      Process one delivery batch from the configured Outbox.',
  'jobs:process [limit] Process one bounded batch of due schedules and jobs.',
  'jobs:worker         Run a persistent PostgreSQL-backed job worker.',
  'types:generate      Generate Content API types (optionally provide an output file).',
  'agents:update       Refresh the managed aonida section in AGENTS.md.',
]

const root = process.cwd()
const source = resolve(root, 'aonida.config.ts')
const state = resolve(root, '.aonida')
const built = resolve(state, 'build')
const argv = process.argv.slice(2)
const watchWorker = argv[0] === '__dev-worker'
const args = watchWorker ? ['dev', ...argv.slice(1)] : argv
const [command, argument, ...extra] = args

async function isFile(path: string): Promise<boolean> {
  const info = await stat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  return info?.isFile() ?? false
}

async function run(): Promise<number> {
  if (!command || command === '--help' || command === 'help') {
    console.log(`aonida.\n\nUsage: aonida <command>\n\n${commands.join('\n')}\n\nUse aonida management --help for Management API and MCP commands.`)
    return 0
  }
  if (command === 'agents:update') {
    if (argument || extra.length) throw new Error('agents:update takes no arguments. Run it from the consumer project root.')
    await updateAgentRules(root)
    console.log('Updated the aonida managed section in AGENTS.md.')
    return 0
  }
  if (command === 'management') return (await import('@aonida/cli')).runManagementCLI(args.slice(1))
  if (!commands.some(line => line.startsWith(`${command} `))) return (await import('@aonida/cli')).runManagementCLI(args)

  const localPreview = command === 'dev' && argument === '--built'
  const acceptsArgument = command === 'migration:create' || command === 'types:generate' || command === 'jobs:process' || localPreview
  if (extra.length || argument && !acceptsArgument) throw new Error(`Invalid arguments for ${command}. Run aonida --help.`)
  if (command === 'dev' && process.env.NODE_ENV === 'production') throw new Error('aonida dev requires a development environment.')
  const { defineConfig, migrationOptions } = await import('./managed/config.js')
  const [{ compileApplicationSchema }, { generateContentTypes }, { compilePostgresSchema, createMigration, migrate, postgres }] = await Promise.all([
    import('@aonida/runtime'),
    import('@aonida/runtime/sdk/typegen'),
    import('@aonida/runtime/postgres'),
  ])
  const useBuild = command === 'start' || localPreview
  const filename = useBuild ? resolve(built, 'aonida.config.js') : source
  if (!await isFile(filename)) {
    throw new Error(useBuild ? 'Run aonida build before starting the application.' : 'Run this command from the project directory containing aonida.config.ts.')
  }
  if (command === 'dev' && !localPreview && !watchWorker) return watchDevelopment()
  const exported = await import(pathToFileURL(filename).href) as { default: Parameters<typeof defineConfig>[0] }
  const config = defineConfig(exported.default)

  if (command === 'migrate') {
    console.log(JSON.stringify(await migrate(migrationOptions(config, root))))
    return 0
  }
  if (command === 'migration:status' || command === 'migration:create') {
    const migration = migrationOptions(config, root)
    const schema = compileApplicationSchema(config)
    const database = await postgres({ url: migration.url, migrations: { folder: migration.folder } }).initialize(schema)
    let status
    try { status = await database.operations!.migrationStatus() }
    finally { await database.close() }
    if (command === 'migration:status') {
      console.log(JSON.stringify(status))
      return status.state === 'incompatible' || status.state === 'unavailable' ? 1 : 0
    }
    if (status.state === 'incompatible' || status.state === 'unavailable' || status.state === 'pending' && (status.applied !== 0 || status.pending !== 1)) {
      throw new Error('Apply or resolve existing migrations before generating a new one. Run aonida migration:status.')
    }
    const file = await createMigration({ ...migration, schema: compilePostgresSchema(schema), publicEntrypoint: true, ...(argument ? { name: argument } : {}) })
    console.log(file ? `Created ${file}. Review it before running aonida migrate.` : 'The compiled schema matches the database. Nothing to generate.')
    return 0
  }
  if (command === 'outbox:process') {
    if (!config.delivery?.outbox) throw new Error('Configure delivery.outbox before processing queued deliveries.')
    const { createApplicationRuntime } = await import('./managed/runtime.js')
    const controller = new AbortController()
    const stop = () => controller.abort()
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    try {
      const runtime = await createApplicationRuntime(config, { root })
      try {
        const batch = await runtime.execution.run({ context: { source: 'system', actor: { type: 'system' } } },
          () => runtime.database!.outbox!.process({ signal: controller.signal }))
        console.log(JSON.stringify(batch))
      }
      finally { await runtime.close() }
    } finally {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }
    return 0
  }
  if (command === 'jobs:process' || command === 'jobs:worker') {
    const limit = argument === undefined ? 10 : Number(argument)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Job batch limit must be between 1 and 100.')
    const { createManagedApplication } = await import('./managed/application-instance.js')
    const controller = new AbortController()
    const stop = () => controller.abort()
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    try {
      const application = await createManagedApplication(config, { root })
      try {
        do {
          const batch = await application.processJobs({ limit, signal: controller.signal })
          if (command === 'jobs:process') { console.log(JSON.stringify(batch)); break }
          if (controller.signal.aborted) break
          if (batch.claimed === 0 && batch.schedules === 0) await new Promise(done => setTimeout(done, 1000))
        } while (!controller.signal.aborted)
      } finally { await application.close() }
    } finally {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }
    return 0
  }
  if (command === 'types:generate') {
    const types = generateContentTypes(compileApplicationSchema(config), { cursorAvailable: Boolean(config.contentAPI?.cursorSecret) })
    if (argument) await writeFile(resolve(root, argument), types)
    else process.stdout.write(types)
    return 0
  }
  if (command === 'build') {
    compileApplicationSchema(config)
    const { buildDashboard } = await import('./dashboard-build.js')
    await mkdir(state, { recursive: true })
    const staging = await mkdtemp(join(state, 'build-'))
    try {
      const result = await Bun.build({ entrypoints: [source], outdir: staging, target: 'node', packages: 'external' })
      if (!result.success) throw new Error('Could not compile aonida.config.ts and its server modules.')
      await buildDashboard(config, root, join(staging, 'dashboard'))
      const previous = `${staging}-previous`
      const hadBuild = await rename(built, previous).then(() => true, error => {
        if (error.code !== 'ENOENT') throw error
        return false
      })
      try { await rename(staging, built) }
      catch (error) {
        if (hadBuild) await rename(previous, built)
        throw error
      }
      if (hadBuild) await rm(previous, { recursive: true, force: true })
    } finally { await rm(staging, { recursive: true, force: true }) }
    console.log('Built .aonida/build.')
    return 0
  }

  const port = Number(process.env.PORT ?? 4173)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.')
  const { startApplication } = await import('./application.js')
  const production = command === 'start'
  const assets = resolve(built, 'dashboard')
  if (useBuild && !await isFile(resolve(assets, 'index.html'))) throw new Error('Dashboard assets are missing. Run aonida build.')
  const application = await startApplication(config, { root, port, production, ...(useBuild ? { assets } : { developmentProxy: true }) })
  let dashboard: { close(): Promise<void> } | undefined
  try {
    if (!useBuild) {
      const { developDashboard } = await import('./dashboard-build.js')
      dashboard = await developDashboard(config, root, port, application.url)
    }
    console.log(`aonida. listening on http://127.0.0.1:${port}/dashboard`)
    await new Promise<void>(done => {
      process.once('SIGINT', done)
      process.once('SIGTERM', done)
    })
  } finally { await Promise.all([dashboard?.close(), application.close()]) }
  return 0
}

async function watchDevelopment(): Promise<number> {
  const worker = Bun.spawn([process.execPath, '--watch', import.meta.path, '__dev-worker'], {
    cwd: root,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const stop = () => { worker.kill('SIGTERM') }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try { return await worker.exited }
  finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

try {
  const exitCode = await run()
  // Bun's watch loop remains active after the application has closed its resources.
  if (watchWorker) process.exit(exitCode)
  process.exitCode = exitCode
} catch (error) {
  const message = error instanceof Error ? error.message : 'The command failed.'
  console.error(message.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[database URL]').replace(/\b(password|secret|token)=\S+/gi, '$1=[redacted]'))
  if (watchWorker) process.exit(1)
  process.exitCode = 1
}
