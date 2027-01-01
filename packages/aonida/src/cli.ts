#!/usr/bin/env bun

import { authenticationSecret, authenticationSecretCheck } from './application/auth-secret.js'
import { workerBatch } from './application/worker-batch.js'
import { compareArtifact, digest, inspectArtifact } from './application/generated-artifact.js'
import { setTimeout as delay } from 'node:timers/promises'
import { suggestion } from './declaration-checks.js'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { watch, writeFileSync, readFileSync } from 'node:fs'
import { developmentStatus, recordDevelopment } from './application/development-status.js'
import { DevelopmentHost } from './application/development-host.js'
import { developmentChangeRequiresWorkerRestart, invalidateDevelopmentHostAfterFacadeReload } from './application/development-watch.js'
import { describeParser, fieldCatalog, frameworkCommandAliases, frameworkCommandIndex, frameworkCommandMetadata, frameworkCommands, frameworkJsonCommands, installedVersion, inspectOperations, validAppInfoArguments, validateFrameworkArguments } from './application/cli-discovery.js'
import { discoverFeatures, featureDiagnostic, registeredModuleRoots, writeFeatureManifest, writeFeatureManifestTo } from './application/feature-discovery.js'
import { catalogDiagnostic, mergeDashboardDefaults, validateTranslationCatalogs, writeTranslationCatalogs, type DashboardDefaults } from './application/translation-catalogs.js'
import { ConfigurationError, OperationError } from './errors.js'
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ReferenceProjectionError } from './database/postgres/reference-pairs.js'
import { protection } from './encryption.js'
import { declaredStorageChecks, storageInventory, inspectStorage } from './execution/storage-diagnostics.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { agentRulesCurrent, InvalidAgentMarkers, UnsafeAgentFile, updateAgentRules } from './application/agent-rules.js'
import * as p from '@clack/prompts'
import { bounded, collectDiagnostics, diagnosticCheck, diagnosticFromError, moduleDependencyChecks } from './execution/health.js'

const commands = frameworkCommands

const root = process.cwd()
const source = resolve(root, 'app.config.ts')
const state = resolve(root, '.aonida')
const built = resolve(state, 'build')
const argv = process.argv.slice(2)
const aliases = frameworkCommandAliases
for (const [alias, name] of aliases) {
  const tokens = alias.split(' ')
  if (tokens.every((token, index) => token === argv[index])) argv.splice(0, tokens.length, name)
}
const checkingTypes = argv[0] === 'types:generate' && argv.includes('--check')
const resultFile = checkingTypes ? undefined : process.env.AONIDA_CLI_RESULT
delete process.env.AONIDA_CLI_RESULT
const preflight = argv[0] === 'config:validate' && process.env.AONIDA_DEV_PREFLIGHT === '1'
delete process.env.AONIDA_DEV_PREFLIGHT
let phase: 'configuration' | 'startup' | 'dashboard' = 'configuration'
const watchWorker = argv[0] === '__dev-worker'
const reloadFacades = 76
const commandNames = commands.map(line => line.split(' ')[0]!)
const suggestedCommand = argv[0] && !commandNames.includes(argv[0]) ? suggestion(argv[0], commandNames) : undefined
const offlineCommands = ['capabilities', 'components', 'docs', 'examples']
const jsonCommands = frameworkJsonCommands
const jsonOutput = !watchWorker && argv[0] !== 'management' && (checkingTypes || Boolean(suggestedCommand) || jsonCommands.has(argv[0] ?? '')) && argv.includes('--json')
const args = watchWorker ? ['dev', ...argv.slice(1)] : jsonOutput ? argv.filter(argument => argument !== '--json') : argv
const [command, argument, ...extra] = args

// Only messages authored here can be shown verbatim. Keep imported errors on the diagnostic path.
const commandFailures = new WeakSet<Error>()
function commandFailure(message: string) {
  const error = new Error(message)
  commandFailures.add(error)
  return error
}

async function isFile(path: string): Promise<boolean> {
  const info = await stat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  return info?.isFile() ?? false
}

async function run(): Promise<number> {
  if (command === 'query:check' && (argv.length !== 2 || argv[1] !== '--json')) {
    throw commandFailure('Use query:check --json with one JSON request on piped stdin.')
  }
  if (!command || command === '--help' || command === '-h' || command === 'help' ||
    (!jsonOutput && commandNames.includes(command) && (argument === '--help' || argument === '-h') && !extra.length)) {
    console.log(`aonida.\n\nUsage: aonida <command>\n\n${commands.join('\n')}\n\nUse aonida management --help for Management API and MCP commands.`)
    return 0
  }
  if (suggestedCommand) throw commandFailure(`Unknown command. Did you mean "${suggestedCommand}"?`)
  if (command === 'commands') {
    if (!jsonOutput || argv.filter(value => value === '--json').length !== 1)
      throw commandFailure('Expected commands [describe|check|management] <arguments> --json.')
    const [version, executable, metadata] = await Promise.all([
      installedVersion(),
      readFile(new URL(import.meta.url)),
      readFile(new URL(import.meta.url.endsWith('.ts') ? './application/cli-discovery.ts' : './application/cli-discovery.js', import.meta.url)),
    ])
    const commandContract = digest(Buffer.concat([executable, metadata])).sha256
    if (argument === undefined) {
      console.log(JSON.stringify({
        schemaVersion: 1,
        namespace: 'framework',
        version, commandContract,
        commands: [...new Set(frameworkCommandIndex())]
          .filter(name => !aliases.has(name))
          .map(name => {
            const detail = frameworkCommandMetadata(name)
            return {
              name,
              aliases: detail.aliases,
              json: detail.json,
              effects: detail.effects.classification,
            }
          }),
      }))
      return 0
    }
    if (argument === 'management') {
      if (extra.length) throw commandFailure('Expected management without arguments.')
      const { managementCommandMetadata } = await import('@aonida/cli')
      const management = managementCommandMetadata()
      console.log(JSON.stringify({
        schemaVersion: 1,
        namespace: 'management',
        version, commandContract: digest(Buffer.from(JSON.stringify(management))).sha256,
        documentation: 'aonida management --help',
        ...management,
      }))
      return 0
    }
    if (argument === 'describe') {
      if (extra.length !== 1) throw commandFailure('Expected describe <command> --json.')
      const requested = extra[0]
      const target = aliases.get(requested!) ?? requested
      if (!target || !commandNames.includes(target)) throw commandFailure('Unknown framework command.')
      console.log(JSON.stringify({
        schemaVersion: 1,
        namespace: 'framework',
        version, commandContract,
        commands: [{
          ...frameworkCommandMetadata(target),
          help: commands.filter(line => line.startsWith(target + ' ')),
        }],
      }))
      return 0
    }
    if (argument === 'check' || argument === 'validate') {
      if (extra.length < 1) throw commandFailure('Expected check <command> [arguments...] --json.')
      const requested = extra[0]!
      const canonical = aliases.get(requested) ?? requested
      if (!commandNames.includes(canonical)) throw commandFailure('Unknown framework command.')
      const variantArgs = extra.slice(1)
      const report = validateFrameworkArguments(requested, variantArgs)
      console.log(JSON.stringify({
        schemaVersion: 1,
        namespace: 'framework',
        version, commandContract,
        command: canonical,
        valid: report.valid,
        issues: report.issues,
        effects: report.effects,
        applicationCodeEffects: frameworkCommandMetadata(canonical).applicationCodeEffects,
        executed: false,
      }))
      return report.valid ? 0 : 2
    }
    throw commandFailure('Expected commands [describe|check|management] <arguments> --json.')
  }
  if (offlineCommands.includes(command)) {
    if (command === 'docs' && argument === 'route') {
      const { applicationRoute, printRoute } = await import('./application/task-route.js')
      const report = await applicationRoute(argv.slice(2), commandNames)
      printRoute(report, jsonOutput)
      return report.status === 'ok' || report.status === 'no_matches' ? 0 : 1
    }
    const { discoverOffline } = await import('./application/offline-search.js')
    const report = await discoverOffline(command, argv.slice(1), await installedVersion())
    if (jsonOutput) present(report, 'Catalogue')
    else if (!report.results.length) console.log(report.status)
    else for (const entry of report.results) {
      const availability = entry.availability
      const status = availability && [
        'Registration: ' + availability.registration,
        'Readiness: ' + availability.readiness,
        availability.reason,
      ].join('\n')
      console.log([entry.title, entry.guidance, entry.summary, status, entry.example].filter(Boolean).join('\n') + '\n')
    }
    return report.status === 'ok' || report.status === 'no_matches' ? 0 : 1
  }
  if (jsonOutput && argv.filter(value => value === '--json').length > 1) throw commandFailure('Specify --json only once.')
  if (command === 'seed') {
    const { inspectSeeds } = await import('./testing/seed-plan.js')
    present(await inspectSeeds(root, args.slice(1), commandFailure), 'Seed scenarios')
    return 0
  }
  if (command === 'model:create' || command === 'module:create') {
    const flags = [...extra]
    const move = flags[0] === '--move' ? (flags.shift(), flags.shift() ?? '') : undefined
    const apply = flags[0] === '--apply' ? (flags.shift(), flags.shift() ?? '') : undefined
    if (!argument || flags.length || move === '' || apply === '') throw commandFailure('Check the declaration name and flags with aonida --help.')
    const { generateDeclaration } = await import('./application/declaration-generator.js')
    const plan = await generateDeclaration(root, command === 'model:create' ? 'model' : 'module', argument, move, apply)
      .catch(() => { throw commandFailure('Cannot generate safely. Check the name, paths and current configuration, then preview again.') })
    present(plan, 'Declaration plan')
    return plan.status === 'conflict' || plan.status === 'manual' ? 1 : 0
  }
  if (command === 'operation:create') {
    if (!argument || argument.startsWith('-')) throw commandFailure('Specify an operation name and its module and permission flags.')
    const flags = new Map<string, string>()
    for (let index = 0; index < extra.length; index += 2) {
      const flag = extra[index]
      const value = extra[index + 1]
      if (!['--module', '--permission', '--apply'].includes(flag ?? '') || !value || value.startsWith('-') || flags.has(flag!))
        throw commandFailure('Use operation:create <name> --module <owner> --permission <owner:action> [--apply revision].')
      flags.set(flag!, value)
    }
    const owner = flags.get('--module')
    const permission = flags.get('--permission')
    const apply = flags.get('--apply')
    if (!owner || !permission) throw commandFailure('Specify both --module and --permission for the operation.')
    const { generateOperation } = await import('./application/operation-generator.js')
    const plan = await generateOperation(root, owner, argument, permission, apply)
      .catch(() => { throw commandFailure('Cannot generate safely. Check the name, paths and current configuration, then preview again.') })
    present(plan, 'Operation plan')
    return plan.status === 'conflict' || plan.status === 'manual' ? 1 : 0
  }
  if (command === 'job:create' || command === 'workflow:create' || command === 'field:create' ||
    command === 'email:create' || command === 'page:create' || command === 'widget:create') {
    if (!argument || argument.startsWith('-')) throw commandFailure('Specify a declaration name and module.')
    const flags = new Map<string, string>()
    for (let index = 0; index < extra.length; index += 2) {
      const flag = extra[index]
      const value = extra[index + 1]
      if (!['--module', '--permission', '--apply'].includes(flag ?? '') || !value || value.startsWith('-') || flags.has(flag!))
        throw commandFailure(`Check ${command} options with aonida --help.`)
      flags.set(flag!, value)
    }
    const owner = flags.get('--module')
    const permission = flags.get('--permission')
    const apply = flags.get('--apply')
    if (!owner || (command === 'workflow:create') !== Boolean(permission))
      throw commandFailure(`Specify the required module and access options for ${command}.`)
    const { generateDashboardMember, generateModuleMember } = await import('./application/extension-generator.js')
    const isDashboard = command === 'page:create' || command === 'widget:create'
    const kind = command === 'job:create' ? 'job' : command === 'workflow:create' ? 'workflow' :
      command === 'field:create' ? 'field' : command === 'email:create' ? 'email' : command === 'page:create' ? 'page' : 'widget'
    const plan = isDashboard
      ? await generateDashboardMember(root, kind as 'page' | 'widget', owner, argument, apply)
      : await generateModuleMember(root, kind as 'job' | 'workflow' | 'field' | 'email', owner, argument, permission, apply)
      .catch(() => { throw commandFailure('Cannot generate safely. Check the name, paths and module declaration, then preview again.') })
    present(plan, 'Declaration plan')
    return plan.status === 'conflict' || plan.status === 'manual' ? 1 : 0
  }
  if (command === 'test:create') {
    if (!argument || argument.startsWith('-') || extra.length > 2 || (extra.length > 0 && extra[0] !== '--apply'))
      throw commandFailure('Use test:create <module> [--apply revision].')
    const { generateModuleTest } = await import('./application/extension-generator.js')
    const plan = await generateModuleTest(root, argument, extra[1])
      .catch(() => { throw commandFailure('Cannot generate safely. Check the module name, test path and current module declaration, then preview again.') })
    present(plan, 'Declaration test plan')
    return plan.status === 'conflict' ? 1 : 0
  }
  if (command === 'provider:create') {
    if (argument !== 'email' && argument !== 'storage') throw commandFailure('Choose provider:create email or provider:create storage.')
    let name = argument
    let apply: string | undefined
    if (extra[0] === '--apply' && extra.length === 2) apply = extra[1]
    else if (extra.length === 1 || extra.length === 3 && extra[1] === '--apply') {
      name = extra[0]!
      if (extra.length === 3) apply = extra[2]
    } else if (extra.length) throw commandFailure('Use provider:create <email|storage> [name] [--apply revision].')
    const { generateProvider } = await import('./application/extension-generator.js')
    const plan = await generateProvider(root, argument, name, apply)
      .catch(() => { throw commandFailure('Cannot generate safely. Check the provider name and target, then preview again.') })
    present(plan, 'Provider plan')
    return plan.status === 'conflict' ? 1 : 0
  }
  if (command === 'agents:update') {
    if (extra.length || (argument !== undefined && argument !== '--check')) throw commandFailure('Use agents:update [--check] from the consumer project root.')
    if (argument === '--check') {
      if (!await agentRulesCurrent(root)) throw commandFailure('Managed guidance missing or outdated. Review AGENTS.md and run aonida agents:update.')
      return 0
    }
    await updateAgentRules(root)
    p.log.success('Updated the managed aonida section in AGENTS.md.')
    return 0
  }
  if (command === 'encryption:key:generate') {
    if (!argument || extra.length || argument.startsWith('-')) throw commandFailure('Specify a new private key file outside the repository.')
    try { writeFileSync(argument, randomBytes(32).toString('base64'), { flag: 'wx', mode: 0o600 }) }
    catch { throw commandFailure('Could not create an exclusive key file. Choose a new path in a private directory.') }
    return 0
  }
  if (command === 'management') return (await import('@aonida/cli')).runManagementCLI(argv.slice(1))
  if (!commands.some(line => line.startsWith(`${command} `))) return (await import('@aonida/cli')).runManagementCLI(argv)

  const localPreview = command === 'dev' && argument === '--built'
  const unnamedReview = command === 'migration:create' && argument === '--baseline' && extra.length === 1 && !!extra[0]
  if (!unnamedReview && (command === 'migration:create' || command === 'types:generate') && argument?.startsWith('-')) throw commandFailure(`Invalid arguments for ${command}. Run aonida --help.`)
  const acceptsArgument = command === 'auth:reset-password' || command === 'references:reindex' || command === 'app:contract' || command === 'migration:create' || command === 'migration:recover' || command === 'types:generate' || command === 'jobs:process' || localPreview
  const searchModel = command === 'search:reindex' && extra.length === 1 && argument === '--model' ? extra[0] : undefined
  const validAppInfo = args.length === 1 || jsonOutput && validAppInfoArguments(args.slice(1))
  if ((command === 'search:status' && (argument || extra.length)) || (command === 'search:reindex' && ((argument !== undefined || extra.length) && !searchModel))) {
    throw commandFailure('Use search:status or search:reindex [--model model-id].')
  }
  const moduleName = command === 'migration:status' && argument === '--module' && extra.length === 1 ? extra[0]
    : command === 'migration:create' && extra.length === 2 && extra[0] === '--module' ? extra[1] : undefined
  const impactFile = unnamedReview ? extra[0] : command === 'migration:create' && argument && extra.length === 2 && extra[0] === '--baseline' ? extra[1] : undefined
  const fieldPath = command === 'models:inspect' && extra.length === 2 && extra[0] === '--field' && !extra[1]?.startsWith('-') ? extra[1] : undefined
  const maintenance = command === 'encryption:rotate' || command === 'encryption:convert' || command === 'encryption:verify'
  if (maintenance ? !argument || (command === 'encryption:convert' ?
      !extra[0] || !['protect','disclose'].includes(extra[1] ?? '') || extra.length > 3 || extra.length === 3 && extra[2] !== '--apply' :
      extra.length > 0 && (command !== 'encryption:rotate' || extra.length !== 1 || extra[0] !== '--apply')) :
      command === 'app:info' ? !validAppInfo :
      command === 'models:inspect' ? !argument || !fieldPath && (extra.length > 1 || extra.length === 1 && !['--storage','--encryption','--indexes','--relationships','--database'].includes(extra[0]!)) :
      command === 'migration:review' ? argument?.startsWith('-') || extra.length > 1 || extra.length === 1 && extra[0] !== '--database' :
      command === 'migration:adopt' ? !argument || extra.length > 1 || extra.length === 1 && !['--dry-run','--baseline'].includes(extra[0]!) :
      checkingTypes ? !argument || extra.length !== 1 || extra[0] !== '--check' :
      moduleName || impactFile ? false :
      command === 'migration:rollback' ? (!argument || extra.length !== 1) :
      command === 'search:reindex' ? false :
      command === 'app:contract' ? !argument || extra.length > 2 || extra.length === 1 || extra.length === 2 && extra[0] !== '--baseline' :
        (extra.length || argument && !acceptsArgument)) throw commandFailure(`Invalid arguments for ${command}. Run aonida --help.`)
  if (command === 'dev' && process.env.NODE_ENV === 'production') throw commandFailure('aonida dev requires a development environment.')
  const sourceRuntime = 'Run bun run aonida <command> from the project root for app.config.ts and its source imports. Use node node_modules/.bin/aonida start after bun run build.'
  if (typeof Bun === 'undefined' && (command === 'build' || (command === 'dev' && !localPreview))) throw commandFailure(sourceRuntime)
  if (command === 'dev' && !localPreview && !watchWorker) return watchDevelopment()
  if (watchWorker) {
    const revision = Number(process.env.AONIDA_DEV_REVISION)
    await recordDevelopment({ phase, ...(Number.isSafeInteger(revision) && revision > 0 ? { revision } : {}) }, root)
  }
  const original = checkingTypes && argument ? await inspectArtifact(resolve(root, argument)) : undefined
  const { Config, migrationOptions, requireProductionLogin } = await import('./application/config.js')
  const [{ compileAppSchema, publicQuerySchema }, { generateContentTypes }, { migrate, postgres }] = await Promise.all([
    import('aonida/internal'),
    import('./typegen/typegen.js'),
    import('aonida/database/postgres'),
  ])
  const useBuild = command === 'start' || localPreview
  const filename = useBuild ? resolve(built, 'app.config.js') : source
  if (!await isFile(filename)) {
    if (command === 'query:check') {
      present({ status: 'unavailable', phase: 'prerequisite', code: 'APPLICATION_CONFIG_MISSING',
        remediation: 'Run query:check from the project root containing app.config.ts.' }, 'Content query check')
      return 2
    }
    throw new ConfigurationError(useBuild ? 'Run aonida build before starting the application.' : 'Run this command from the project directory containing app.config.ts.')
  }
  const generating = command === 'build' || watchWorker
  const manifest = join(root, 'package.json')
  const mapped = !useBuild && await isFile(manifest) &&
    JSON.parse(await readFile(manifest, 'utf8')).imports?.['#aonida/facades'] === './.aonida/facades.js'
  if (mapped && typeof Bun === 'undefined') throw commandFailure(sourceRuntime)
  const bindings = generating || mapped ? await import('./application/generate-facades.js') : undefined
  const imports = mapped ? await (await import('./application/facade-imports.js')).facadeImports(root, filename) : []
  if ((checkingTypes || command === 'app:contract') && imports.length)
    throw commandFailure(`Cannot ${checkingTypes ? 'check types' : 'inspect the public contract'}: configuration requires temporary facade bindings.`)
  const restore = bindings && imports.length ? await bindings.linkFacades(root, imports) : undefined
  let changed = false
  const config = await (async () => {
    let persisted = false
    try {
      const exported = await import(pathToFileURL(filename).href) as { default: import('./application/config.js').AppConfig }
      if (!exported.default || typeof exported.default !== 'object') throw new ConfigurationError('app.config.ts requires a default configuration export.')
      const result = Config(exported.default)
      if (bindings) changed = await bindings.generateFacades(root, result.modules ?? [], imports, generating, exported)
      persisted = generating
      return result
    } finally {
      if (!persisted) await restore?.()
    }
  })()
  // The old generated module could have been imported before a newly added
  // method was known. Re-link captured references before starting any services.
  if (watchWorker && changed && imports.length && !restore) return reloadFacades
  const activeModules = (config.modules ?? []).filter(module => module.enabled !== false)
  if (command === 'query:check') {
    const { readQueryCheckInput, checkContentQuery } = await import('./cli/query-check.js')
    const input = await readQueryCheckInput(process.stdin, Boolean(process.stdin.isTTY))
    if ('report' in input) {
      present(input.report, 'Content query check')
      return input.exitCode
    }
    const result = checkContentQuery(compileAppSchema(config), input.input)
    present(result.report, 'Content query check')
    return result.exitCode
  }
  const discoveryCommand = ['config:validate', 'app:info', 'types:generate', 'build'].includes(command) || watchWorker
  const features = discoveryCommand ? await discoverFeatures({ root, source, config }) : undefined
  const contentTypes = () => generateContentTypes(compileAppSchema(config), { cursorAvailable: Boolean(config.contentAPI?.cursorSecret) })
  if (checkingTypes) {
    if (!original || !argument || !features) throw commandFailure('Cannot inspect the requested types file.')
    await validateTranslationCatalogs(features)
    const report = await compareArtifact(resolve(root, argument), original, contentTypes())
    present({ artifact: argument, source: 'app.config.ts', version: await installedVersion(), ...report,
      ...(report.status === 'missing' ? { repair: ['bun', 'run', 'aonida', 'types:generate', argument] } : {}) }, 'Content types')
    return report.status === 'current' ? 0 : 1
  }
  const { createRegisteredMigrations, migrateRegisteredOwners, moduleOwner, registeredOwners } = await import('./database/postgres/registered-owners.js')
  const { nativeModules } = await import('./application/native-modules.js')
  const diagnosticModules = [...nativeModules, ...activeModules]
  if (command === 'build') compileAppSchema(config)
  // The supervisor discards this directory even if a candidate is killed mid-write.
  // Only a serving worker may publish a development manifest and catalogs.
  const artifactRoot = preflight && resultFile ? dirname(resultFile) : root
  const defaults: DashboardDefaults = features ? await writeTranslationCatalogs(artifactRoot, features) : {}
  if (features && command !== 'build') {
    await writeFeatureManifest(artifactRoot, features.manifest)
  }
  const authChecks = ['config:validate', 'app:info', 'doctor'].includes(command ?? '')
    ? [authenticationSecretCheck(config.authentication?.secret, process.env.NODE_ENV === 'production')] : []
  const invalidSecret = authChecks.find(check => check.severity === 'error')
  if (invalidSecret) {
    present({ diagnostic: invalidSecret, phase: 'configuration', checks: authChecks }, 'Authentication configuration')
    return 1
  }
  if (process.env.NODE_ENV === 'production' && (command === 'config:validate' || command === 'doctor' || command === 'auth:reset-password')) {
    requireProductionLogin(config)
  }
  phase = 'startup'

  if (command === 'auth:reset-password') {
    if (!argument || process.stdin.isTTY || !authenticationSecret(config.authentication?.secret, false)) {
      throw commandFailure('Operator recovery requires an account email, the configured server secret and password input on stdin.')
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of process.stdin) {
      size += chunk.length
      if (size > 512) throw commandFailure('Password input exceeds the supported size.')
      chunks.push(chunk)
    }
    const password = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
    const { createAppResources } = await import('./application/lifecycle.js')
    const resources = await createAppResources(config, { root, startOutboxWorker: false })
    try {
      if (!await resources.ready()) throw commandFailure('Recovery requires a ready application.')
      await resources.authentication.operatorResetPassword(argument, password)
      p.log.success('Password replaced and sessions revoked.')
      return 0
    } finally { await resources.close() }
  }
  if (maintenance && argument) {
    if (!config.encryption) throw commandFailure('Encryption configuration is required.')
    const { maintainEncryption } = await import('./database/postgres/encryption-maintenance.js')
    const report = await maintainEncryption({ url: migrationOptions(config, root).url, schema: compileAppSchema(config),
      encryption: config.encryption, model: argument, rotate: command === 'encryption:rotate', apply: extra.at(-1) === '--apply',
      ...(command === 'encryption:convert' && { convert: { path: extra[0]!, direction: extra[1] as 'protect' | 'disclose' } }),
      progress: rows => { if (!jsonOutput) process.stderr.write('Checked ' + rows + ' records\n') } })
    present(report, 'Encryption')
    return 0
  }
  if (command === 'config:validate') {
    const schema = compileAppSchema(config)
    // Only the supervisor's private candidate may consult the live schema.
    if (preflight && (schema.models.length || schema.owners?.length)) {
      const migration = migrationOptions(config, root)
      if (schema.owners?.length) {
        const database = await postgres({ url: migration.url, maintenance: true, migrations: { folder: migration.folder } })
          .initialize(schema, config.encryption && protection(config.encryption))
        try {
          const status = await database.operations!.migrationStatus()
          if (status.state !== 'up-to-date')
            throw new OperationError('DATABASE_MIGRATION_ERROR', 'Review registered migration owners before reloading.')
        } finally { await database.close() }
      }
      const { compilePostgresSchema } = await import('./database/postgres/schema.js')
      const { modelOwner } = await import('./database/postgres/registered-owners.js')
      const { planSchema } = await import('./database/postgres/migrations.js')
      const physical = compilePostgresSchema(schema, { includeRetainedModels: true })
      const models = physical.models.filter(entry => !modelOwner(schema, entry.model.id))
      if (models.length && (await planSchema({ url: migration.url, schema: { models } }, 'public', physical)).length)
        throw new OperationError('DATABASE_MIGRATION_ERROR', 'Review and apply the pending model migration before reloading.')
    }
    present({ development: await developmentStatus(root), checks: [...authChecks, ...moduleDependencyChecks(diagnosticModules), diagnosticCheck('configuration', 'healthy', `Configuration is valid; ${schema.models.length} models and ${activeModules.length} custom modules compiled.`)] }, 'Configuration')
    return 0
  }

  if (command === 'models' || command === 'models:inspect' || command === 'models:audit') {
    const schema = compileAppSchema(config)
    if (argument && !schema.models.some(item => item.id === argument)) throw commandFailure('Unknown model.')
    const { inspectModels } = await import('./database/postgres/inspect.js')
    const modules = new Map(activeModules.flatMap(module => module.models?.map(model => [model.id, module.name] as const) ?? []))
    const extensions = new Map<string, string>()
    for (const module of activeModules) for (const extension of module.extensions ?? []) {
      for (const field of extension.fields) extensions.set(extension.model + '.' + field.name, module.name)
    }
    const database = command === 'models:audit' || extra[0] === '--database'
    const report = await inspectModels(schema, modules, argument, database ? undefined : command === 'models' ? 'list' : extra[0],
      database ? migrationOptions(config, root) : undefined, extensions, fieldPath)
    const inspected = report.configuration.models[0]
    if (fieldPath && !inspected?.audit?.length) throw commandFailure('Unknown field path.')
    present(report, 'Models')
    return report.database && (report.database.migrations !== 'up-to-date' ||
      report.database.checks.some(item => item.storage !== 'compatible')) ? 1 : 0
  }
  if (command === 'migration:review') {
    const { migrationBaseline, migrationChanges, mergesLocales, impactReport } = await import('./database/postgres/impact-plan.js')
    const schema = compileAppSchema(config)
    const baseline = migrationBaseline(schema)
    const previous = argument ? await priorSchema(argument) : undefined
    if (!previous) {
      present({ status: 'unresolved', reason: 'Supply a trusted prior migration:review JSON report to compare changes.', baseline }, 'Migration impact')
      return 2
    }
    const plan = migrationChanges(previous, baseline)
    const required = plan.changes.filter(change => change.risk === 'required')
    const translations = plan.changes.filter(mergesLocales)
    let counts, conflicts
    if (extra[0] === '--database' && (required.length || translations.length)) {
      const probes = await import('./database/postgres/impact-counts.js')
      const { url } = migrationOptions(config, root)
      counts = await probes.measureRequiredFields(url, schema, required)
      conflicts = await probes.measureTranslationConflicts(url, schema, translations)
    }
    const report = impactReport(plan, counts, conflicts)
    present(jsonOutput ? { ...report, baseline } : report, 'Migration impact')
    return report.status === 'blocked' ? 1 : report.status === 'unresolved' ? 2 : 0
  }
  if (command === 'migration:adopt') {
    if (!argument) throw commandFailure('Specify an active independent module.')
    const schema = compileAppSchema(config)
    const options = migrationOptions(config, root)
    const entry = registeredOwners(schema, options).find(item => item.owner === moduleOwner(schema, argument))
    if (!entry) throw commandFailure('Specify an active independent module.')
    const { adoptOwner } = await import('./database/postgres/adoption.js')
    present(await adoptOwner(schema, entry, options.folder, extra[0] === '--baseline' ? 'baseline' :
      extra[0] === '--dry-run' ? 'dry-run' : 'apply'), 'Migration adoption')
    return 0
  }
  if (command === 'app:info') {
    const modules = activeModules.map(module => module.name).sort()
    if (argument === '--only') {
      compileAppSchema(config)
      const snapshot = { version: await installedVersion(), formatVersion: 1, kind: 'module-registration', modules }
      // Include the line terminator in the offline reader's byte budget. Never truncate names.
      if (Buffer.byteLength(JSON.stringify(snapshot)) + 1 > 1024 * 1024)
        throw commandFailure('Module registration exceeds the 1 MiB snapshot limit.')
      present(snapshot, 'Module registration')
      return 0
    }
    if (argument === '--module' || argument === '--operation') {
      const operation = argument === '--operation' ? extra[0] : undefined
      const module = argument === '--module' ? extra[0] : argument === '--operation' && extra[1] === '--module' ? extra[2] : undefined
      const inspection = inspectOperations(config.modules ?? [], { ...(module ? { module } : {}), ...(operation ? { operation } : {}) })
      const report = { version: await installedVersion(), formatVersion: 1, kind: 'operation-inspection', ...inspection }
      if (Buffer.byteLength(JSON.stringify(report)) + 1 > 1024 * 1024)
        throw commandFailure('Operation inspection exceeds the 1 MiB result limit. Query one operation by name.')
      present(report, 'Operation inspection')
      return inspection.status === 'unknown' || inspection.status === 'ambiguous' ? 2 : 0
    }
    const schema = compileAppSchema(config)
    const email = config.providers?.email
    const emailAdapter = email ? ('send' in email ? email : email.adapter) : undefined
    const storageProviders = storageInventory(config.providers?.storage)
    present({
      version: await installedVersion(),
      commands: commandNames,
      development: await developmentStatus(root),
      models: schema.models.map(model => model.id).sort(),
      features: features?.manifest.entries ?? [],
      schema: schema.models.map(model => ({ id: model.id, singleton: model.singleton, localization: model.localization, fields: fieldCatalog(model.fields) })),
      nativeOwners: (await import('./database/postgres/native-owners.js')).nativeOwnerIds,
      dependencies: activeModules.map(module => ({ name: module.name, required: module.modules?.required ?? [], optional: module.modules?.optional ?? [] })),
      checks: [...authChecks, ...moduleDependencyChecks(diagnosticModules), ...declaredStorageChecks(storageProviders)],
      owners: schema.owners?.map(entry => entry.owner) ?? [],
      modules,
      eventSchemas: activeModules.flatMap(module => (module.events ?? []).map(event => ({
        module: module.name, name: event.name, durable: event.durable === true, payload: describeParser(event.schema, 'input'),
      }))),
      workflows: activeModules.flatMap(module => (module.workflows ?? []).map(workflow => ({
        module: module.name, name: workflow.name, version: workflow.version,
        input: describeParser(workflow.input, 'input'), output: describeParser(workflow.output, 'output'),
        ...(workflow.system?.scheduleInput !== undefined && { startJob: 'workflows.start.' + workflow.name }),
      }))),
      jobSchemas: activeModules.flatMap(module => (module.jobs ?? []).map(job => ({
        module: module.name, name: job.name, input: describeParser(job.input, 'input'), result: describeParser(job.result, 'output'),
      }))),
      events: activeModules.flatMap(module => (module.events ?? []).map(event => event.name)).sort(),
      jobs: activeModules.flatMap(module => (module.jobs ?? []).map(job => job.name)).sort(),
      operations: activeModules.flatMap(module => (module.operations ?? []).map(operation => ({ module: module.name, name: operation.name,
          input: describeParser(operation.input, 'input'), output: describeParser(operation.output, 'output') })))
        .sort((left, right) => left.name.localeCompare(right.name) || left.module.localeCompare(right.module)),
      providers: {
        database: 'postgres',
        storage: storageProviders.map(item => item.purpose),
        storageDetails: storageProviders,
        email: emailAdapter ? (emailAdapter.delivers ? 'configured' : 'non-delivering') : 'console (non-delivering)',
        translation: config.providers?.translation ? 'configured' : 'disabled',
        uploadTransport: config.providers?.upload ? 'configured' : 'disabled',
        serverMediaProcessing: config.media?.serverProcessor ? 'configured' : 'disabled',
        queue: 'PostgreSQL application job store',
        outbox: config.delivery?.outbox ? 'configured' : 'disabled',
      },
    }, 'Application')
    return 0
  }

  if (command === 'app:contract') {
    if (!argument || extra.length > 2 || extra.length === 1 || extra.length === 2 && extra[0] !== '--baseline')
      throw commandFailure('Use app:contract <model> [--baseline file].')
    const schema = compileAppSchema(config)
    const projectManifest = JSON.parse(await readFile(manifest, 'utf8')) as { name?: unknown }
    if (typeof projectManifest.name !== 'string' || !projectManifest.name.trim()) throw commandFailure('Project package.json must declare a name for contract identity.')
    const { createPublicContractBaseline, comparePublicContracts, parsePublicContractBaseline, renderPublicContractReport } =
      await import('./application/public-contract.js')
    const candidate = createPublicContractBaseline({ project: projectManifest.name, frameworkVersion: await installedVersion(), model: argument,
      schema: publicQuerySchema(schema, Boolean(config.contentAPI?.cursorSecret)) })
    if (!extra.length) {
      if (jsonOutput) present(candidate, 'Public contract baseline')
      else console.log(`Public contract baseline for ${candidate.model} (${candidate.capabilities.length} public fields). Save the JSON with --json to compare it later.`)
      return 0
    }
    const baselinePath = extra[1]!
    const baselineInfo = await stat(baselinePath).catch(() => undefined)
    if (!baselineInfo?.isFile() || baselineInfo.size > 128 * 1024) throw commandFailure('Baseline must be a readable JSON file no larger than 128 KiB.')
    const baseline = parsePublicContractBaseline(await readFile(baselinePath, 'utf8'))
    const report = comparePublicContracts(baseline, candidate)
    if (jsonOutput) present(report, 'Public contract comparison')
    else console.log(renderPublicContractReport(report))
    return report.changes.some(change => change.change === 'breaking' || change.change === 'unknown') ? 1 : 0
  }

  if (command === 'references:reindex') {
    if (!argument || !compileAppSchema(config).models.some(model => model.id === argument))
      throw commandFailure('Specify one registered model for reference verification.')
    const { createAppHost } = await import('./application/instance.js')
    const host = await createAppHost(config, { root, startOutboxWorker: false })
    try {
      const result = await host.services.api.reindexReferences({
        model: argument, context: { actor: { type: 'system', id: 'references:reindex' } },
      })
      present(result, 'Verified references')
      return 0
    } finally { await host.close() }
  }
  if (command === 'search:status' || command === 'search:reindex') {
    const schema = compileAppSchema(config)
    if (searchModel && !schema.models.some(model => model.id === searchModel)) {
      throw commandFailure(`Model "${searchModel}" is not registered.`)
    }
    const options = migrationOptions(config, root)
    const { postgresSearchStatus, preparePostgresSearch, backfillPostgresSearch } = await import('./database/postgres/search-provisioning.js')
    if (command === 'search:status') {
      present(await postgresSearchStatus({ url: options.url, schema }), 'Search status')
      return 0
    }
    const current = await postgresSearchStatus({ url: options.url, schema })
    if (!current.prepared || current.ready || current.model !== searchModel) {
      await preparePostgresSearch({ url: options.url, schema }, { rebuild: true, ...(searchModel ? { model: searchModel } : {}) })
    }
    let rows = 0
    for (;;) {
      const progress = await backfillPostgresSearch({ url: options.url, schema }, 500)
      rows += progress.rows
      if (progress.ready) {
        present({ ready: true, rows }, 'Search reindex')
        return 0
      }
      if (!jsonOutput) p.log.info(`${progress.source} · ${rows} rows processed`)
    }
  }
  if (command === 'doctor') {
    const { referenceIndexProbe, searchRequested } = await import('./application/app-services.js')
    const schema = compileAppSchema(config)
    const migration = migrationOptions(config, root)
    const initialization = postgres({ url: migration.url, maintenance: true, migrations: { folder: migration.folder },
      ...(config.delivery?.outbox ? { outbox: { ...config.delivery.outbox, logger: () => undefined } } : {}) }).initialize(schema, config.encryption && protection(config.encryption))
    const database = await bounded(initialization, () => Object.assign(new Error('Database initialization timed out.'), { code: 'ETIMEDOUT' })).catch(async error => {
        const failure = diagnostic(error)
        if (failure.status !== 'unavailable') throw error
        const checks = [...authChecks, ...moduleDependencyChecks(diagnosticModules),
          diagnosticCheck('authentication', 'unknown', 'Live account readiness is unverified.'),
          diagnosticCheck('database', 'unavailable', 'Database initialization failed.', failure.remediation, failure.code),
          ...['schema', 'migrations', 'queue', 'references', 'search', 'scheduling', 'worker', 'outbox'].map(capability => ({
            ...diagnosticCheck(capability, 'unknown', 'Not checked because database initialization failed.'),
            evidence: 'not-probed' as const,
          })),
          ...await inspectStorage(config.providers?.storage)]
        present({ database: 'unavailable', schema: 'unknown', project: 'unknown', diagnostic: failure, checks,
          development: await developmentStatus(root) }, 'Diagnostics')
        return undefined
      })
    if (!database) return 1
    try {
      const email = config.providers?.email
      const emailAdapter = email ? ('send' in email ? email : email.adapter) : undefined
      const storagePurposes = [...new Set(['default', 'media', ...Object.keys(config.providers?.storage ?? {})])].sort()
      const report = await collectDiagnostics({
        database,
        referenceIndexes: referenceIndexProbe(schema, database),
        searchRequested: searchRequested(config),
        storageConfigured: true,
        storagePurposes,
        translationConfigured: config.providers?.translation !== undefined,
        emailDeliveryAvailable: emailAdapter?.delivers ?? false,
        mediaProcessingConfigured: config.media?.serverProcessor !== undefined,
        uploadTransportConfigured: config.providers?.upload !== undefined,
        registeredModules: activeModules.length,
        registeredJobs: [...diagnosticModules.flatMap(module => (module.jobs ?? []).map(job => job.name)),
          'cms.publication.execute', 'cms.content-release.execute'],
        moduleChecks: moduleDependencyChecks(diagnosticModules),
        registeredWorkflows: activeModules.flatMap(module => module.workflows ?? []).length ?? 0,
        importExportConfigured: activeModules.some(module => module.initializeImportExport !== undefined) ?? false,
        backgroundImportExportConfigured: Boolean(activeModules.some(module => module.initializeImportExport !== undefined) && config.providers?.storage?.private?.durable),
      })
      const checks = [...authChecks, ...report.checks, ...await inspectStorage(config.providers?.storage)]
      const diagnostics = { ...report, checks }
      const development = await developmentStatus(root)
      const pending = development.status === 'failed' || development.status === 'starting'
      present({ ...diagnostics, development }, 'Diagnostics')
      return pending || diagnostics.checks.some(item => item.severity === 'error' || item.status === 'degraded') ? 1 : 0
    } finally { await database.close() }
  }

  if (command === 'migrate') {
    const options = migrationOptions(config, root)
    const schema = compileAppSchema(config)
    const result = await migrate({ ...options, hierarchy: schema.models.some(model => model.hierarchy) })
    const owners = await migrateRegisteredOwners(schema, options)
    present({ ...result, ...(owners.length && { owners }) }, 'Migration result')
    return 0
  }
  if (command === 'migration:rollback') {
    const owner = registeredOwners(compileAppSchema(config), migrationOptions(config, root)).find(item => item.owner === argument)
    if (!owner || !extra[0]) throw commandFailure('Specify a registered owner and its exact latest reversible migration.')
    const { rollbackOwnerMigration } = await import('aonida/database/postgres')
    present(await rollbackOwnerMigration({ ...owner, migration: extra[0] }), 'Owner rollback')
    return 0
  }
  if (command === 'migration:recover') {
    if (!argument) throw commandFailure('Provide the exact immutable migration name to recover. Review its SQL on an isolated database first.')
    present(await migrate({ ...migrationOptions(config, root), recoverOutOfOrder: [argument] }), 'Migration recovery')
    return 0
  }
  if (command === 'migration:status' || command === 'migration:create') {
    const migration = migrationOptions(config, root)
    const schema = compileAppSchema(config)
    const previous = impactFile ? await priorSchema(impactFile) : undefined
    if (impactFile && !previous) throw commandFailure('Supply a trusted prior migration:review JSON report.')
    const impactGuards = previous ? (await import('./database/postgres/impact-guards.js')).requiredFieldGuards(schema, previous) : undefined
    const database = await postgres({ url: migration.url, maintenance: true, migrations: { folder: migration.folder } }).initialize(command === 'migration:create' ? { ...schema, owners: [], retainedOwners: [...(schema.owners ?? []), ...(schema.retainedOwners ?? [])] } : schema, config.encryption && protection(config.encryption))
    let status
    try { status = await database.operations!.migrationStatus() }
    finally { await database.close() }
    if (command === 'migration:status') {
      if (moduleName) {
        const owner = status.owners?.find(item => item.owner === moduleOwner(schema, moduleName))
        if (!owner) throw commandFailure('Independent module history unavailable.')
        present(owner, 'Migration status')
        return owner.state === 'incompatible' || owner.state === 'unavailable' ? 1 : 0
      }
      present(status, 'Migration status')
      return status.state === 'incompatible' || status.state === 'unavailable' ? 1 : 0
    }
    if (status.state === 'incompatible' || status.state === 'unavailable' || status.state === 'pending' && (status.applied !== 0 || status.pending !== 1)) {
      throw commandFailure('Apply or resolve existing migrations before generating a new one. Run aonida migration:status.')
    }
    const files = await createRegisteredMigrations(schema, { ...migration, ...(impactGuards && { impactGuards }), ...(moduleName && { module: moduleName }), ...(argument && !unnamedReview ? { name: argument } : {}) })
    for (const file of files) p.log.success(`Created ${file}. Review it before running aonida migrate.`)
    if (!files.length) p.log.info('The compiled schema matches the database. Nothing to generate.')
    return 0
  }
  if (command === 'outbox:process' || command === 'outbox:worker') {
    if (!config.delivery?.outbox) throw commandFailure('Configure delivery.outbox before processing queued deliveries.')
    const { createAppHost } = await import('./application/instance.js')
    const controller = new AbortController()
    const stop = () => controller.abort()
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    try {
      const runtime = await createAppHost(config, { root, startOutboxWorker: false })
      try {
        do {
          const batch = await runtime.app.processOutbox({ signal: controller.signal })
          if (command === 'outbox:process') present(batch, 'Outbox batch')
          if (command === 'outbox:process' || controller.signal.aborted) break
          if (Object.values(batch).every(count => count === 0)) await new Promise(done => setTimeout(done, 1000))
        } while (!controller.signal.aborted)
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
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw commandFailure('Job batch limit must be between 1 and 100.')
    const { createAppHost } = await import('./application/instance.js')
    const controller = new AbortController()
    const stop = () => controller.abort()
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    try {
      const host = await createAppHost(config, { root })
      const application = host.app
      const processBatch = workerBatch(application.processJobs, limit, controller.signal)
      let heartbeat: ReturnType<typeof setInterval> | undefined
      let heartbeatWork: Promise<void> | undefined
      const workerId = randomUUID()
      let workerRegistered = false
      let transport: { close(): Promise<void> } | undefined
      try {
        const jobs = host.services.database?.jobs
        if (!jobs) throw commandFailure('The configured database does not provide persistent Jobs storage.')
        if (command === 'jobs:worker') {
          await jobs.registerWorker({ id: workerId, leaseMs: 30_000 })
          workerRegistered = true
          heartbeat = setInterval(() => {
            if (heartbeatWork || controller.signal.aborted) return
            heartbeatWork = jobs.registerWorker({ id: workerId, leaseMs: 30_000 }).catch(() => {
              host.services.logger({ level: 'error', component: 'jobs', event: 'worker.heartbeat_failed' })
            }).finally(() => { heartbeatWork = undefined })
          }, 10_000)
          heartbeat.unref?.()
          if (config.providers?.queue) {
            transport = await config.providers.queue.start({ processBatch })
          }
        }
        do {
          const batch = await processBatch()
          if (command === 'jobs:process') { present(batch, 'Job batch'); break }
          if (controller.signal.aborted) break
          if (batch.claimed === 0 && batch.schedules === 0) {
            await delay(transport ? 5000 : 1000, undefined, { signal: controller.signal }).catch(error => {
              if (!controller.signal.aborted) throw error
            })
          }
        } while (!controller.signal.aborted)
      } finally {
        await transport?.close().catch(() => {
          host.services.logger({ level: 'error', component: 'jobs', event: 'worker.transport_close_failed' })
        })
        if (heartbeat) clearInterval(heartbeat)
        await heartbeatWork
        if (workerRegistered) await host.services.database?.jobs?.unregisterWorker(workerId).catch(() => undefined)
        await application.close()
      }
    } finally {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }
    return 0
  }
  if (command === 'types:generate') {
    const types = contentTypes()
    if (argument) {
      const output = resolve(root, argument)
      await mkdir(dirname(output), { recursive: true })
      const current = await inspectArtifact(output)
      if (current.state === 'unmanaged' || current.state === 'unavailable') throw commandFailure('Cannot safely write the requested types file.')
      if (current.state === 'missing' || current.sha256 !== digest(Buffer.from(types)).sha256) await writeFile(output, types)
    }
    else process.stdout.write(types)
    return 0
  }
  if (command === 'build') {
    const { buildDashboard } = await import('./application/dashboard-build.js')
    await mkdir(state, { recursive: true })
    const staging = await mkdtemp(join(state, 'build-'))
    try {
      const result = await Bun.build({
        entrypoints: [source], outdir: staging, target: 'node', packages: 'external',
        plugins: [{
          name: 'application-facades',
          setup(builder) {
            builder.onResolve({ filter: /^#aonida\/facades$/ }, () => ({ path: join(state, 'facades.js') }))
          },
        }],
      })
      if (!result.success) throw commandFailure('Could not compile app.config.ts and its server modules.')
      await writeFeatureManifestTo(join(staging, 'features.json'), features!.manifest)
      if (Object.keys(defaults).length) await writeFile(join(staging, 'dashboard-translations.json'), JSON.stringify(defaults))
      await buildDashboard(config, root, join(staging, 'dashboard'), features)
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
    p.log.success('Built .aonida/build.')
    return 0
  }

  const port = Number(process.env.PORT ?? 4173)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw commandFailure('PORT must be a valid TCP port.')
  const { startApp } = await import('./application/index.js')
  const production = command === 'start'
  const assets = resolve(built, 'dashboard')
  if (useBuild && !await isFile(resolve(assets, 'index.html'))) throw commandFailure('Dashboard assets are missing. Run aonida build.')
  const resourceFile = join(built, 'dashboard-translations.json')
  const resources: DashboardDefaults = useBuild && await isFile(resourceFile)
    ? JSON.parse(await readFile(resourceFile, 'utf8')) : defaults
  const modules = config.modules?.map(module => {
    if (!Object.hasOwn(resources, module.name)) return module
    return { ...module, dashboardTranslations: mergeDashboardDefaults(resources[module.name]!, module.dashboardTranslations) }
  })
  const application = await startApp(modules ? { ...config, modules } : config, { root, port, production, ...(useBuild ? { assets } : { developmentProxy: true }) })
  let dashboard: { close(): Promise<void> } | undefined
  try {
    if (!useBuild) {
      phase = 'dashboard'
      const { developDashboard } = await import('./application/dashboard-build.js')
      dashboard = await developDashboard(config, root, port, application.url, features)
    }
    if (watchWorker) {
      const revision = Number(process.env.AONIDA_DEV_REVISION)
      await recordDevelopment({ phase: 'ready', ...(Number.isSafeInteger(revision) && revision > 0
        ? { revision, activeRevision: revision, workerPid: process.pid } : {}) }, root)
    }
    p.log.info(`aonida. listening on http://127.0.0.1:${port}${config.dashboard.path}`)
    await new Promise<void>(done => {
      process.once('SIGINT', done)
      process.once('SIGTERM', done)
    })
  } finally { await Promise.all([dashboard?.close(), application.close()]) }
  return 0
}

async function priorSchema(argument: string) {
  const { readBaseline } = await import('./database/postgres/impact-plan.js')
  try {
    const file = resolve(root, argument)
    const info = await stat(file)
    if (info.isFile() && info.size <= 16 * 1024 * 1024)
      return readBaseline(JSON.parse(await readFile(file, 'utf8'))?.baseline)
  } catch { /* Missing or malformed evidence cannot establish safety. */ }
  return undefined
}

function present(value: unknown, title: string): void {
  if (jsonOutput && resultFile) writeFileSync(resultFile, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  else if (jsonOutput) console.log(JSON.stringify(value))
  else p.note(JSON.stringify(value, null, 2), title)
}

function diagnostic(error: unknown): ReturnType<typeof diagnosticFromError> {
  const check = diagnosticFromError(error, root, phase)
  if (check.subject === 'remoteMcp') return {
    ...check, message: 'Remote MCP is unsupported. Local MCP over stdio is independent.',
    remediation: 'Remove remoteMcp from the configuration and use local stdio.',
  }
  const catalog = catalogDiagnostic(error)
  if (catalog) return { ...check, code: 'INVALID_CONFIG', message: catalog, remediation: 'Compare the locale file with its English catalog.' }
  const feature = featureDiagnostic(error)
  if (feature) return { ...check, code: 'INVALID_CONFIG', message: feature, remediation: 'Check the registered feature entries and their Dashboard imports.' }
  if (phase === 'configuration' && typeof Bun === 'undefined' && check.code === 'IMPORT_FAILED' && command !== 'start' && !(command === 'dev' && argument === '--built'))
    return { ...check, remediation: 'Check app.config.ts imports and package exports. Run bun run aonida <command> to resolve .js imports of TypeScript sources.' }
  if ((command === 'search:status' || command === 'search:reindex') && !(error instanceof Error && commandFailures.has(error))) {
    return { ...check, remediation: 'Verify PostgreSQL 18+, UTF8, pg_trgm and unaccent with the provisioning role. Apply content migrations and check schema ownership. Resume an interrupted reindex with the same scope or run a full reindex after configuration changes.' }
  }
  if (error instanceof UnsafeAgentFile) return {
    ...check, code: 'COMMAND_FAILED', message: 'Cannot safely update AGENTS.md.',
    remediation: 'Use an owner-writable regular UTF-8 file without links and check for concurrent edits.',
  }
  if (error instanceof InvalidAgentMarkers) return {
    ...check, message: 'AGENTS.md has malformed or duplicate aonida managed-section markers.',
    remediation: 'Preserve your instructions and repair the BEGIN and END markers before rerunning agents:update.',
  }
  if (error instanceof ReferenceProjectionError) return {
    ...check, code: 'COMMAND_FAILED', message: 'Migration generation stopped because a reference projection changed or is incomplete.',
    remediation: 'Compare the model and its backing records, views and pair tables on an isolated copy. Review a forward migration before proceeding. Never edit applied migrations.',
  }
  return error instanceof Error && commandFailures.has(error)
    ? { ...check, code: 'COMMAND_FAILED', message: error.message, remediation: 'Check the command prerequisites and aonida --help.' }
    : check
}

async function watchDevelopment(): Promise<number> {
  type Worker = { exited: Promise<number>; pid: number; revision: number; close(): Promise<void> }
  let worker: Worker | undefined
  let revision = 0
  const host = new DevelopmentHost<Worker>(async () => {
    if (!revision) revision = 1
    const process = Bun.spawn([globalThis.process.execPath, import.meta.path, '__dev-worker'], {
      cwd: root, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit',
      env: { ...globalThis.process.env, AONIDA_DEV_SUPERVISOR: String(globalThis.process.pid), AONIDA_DEV_REVISION: String(revision) },
    })
    let running = true
    const exited = process.exited.finally(() => { running = false })
    let closing: Promise<void> | undefined
    return {
      exited,
      pid: process.pid, revision,
      close() {
        if (!closing) {
          if (running) process.kill('SIGTERM')
          closing = exited.then(() => undefined)
        }
        return closing
      },
    }
  })
  let changed = false
  let candidate = 0
  let candidateTimer: ReturnType<typeof setTimeout> | undefined
  let cancelCandidate: (() => void) | undefined
  let resumeChange: (() => void) | undefined
  let watchers: ReturnType<typeof watch>[] = []
  const candidateWork = new Set<Promise<void>>()
  const stop = new AbortController()
  const shutdown = () => {
    stop.abort()
    if (candidateTimer) clearTimeout(candidateTimer)
    cancelCandidate?.()
    resumeChange?.()
    void host.active?.resource.close()
  }
  const validateCandidate = async (requested: number, requestedRevision: number) => {
    let directory: string | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    try {
      directory = await mkdtemp(join(tmpdir(), 'aonida-dev-candidate-'))
      const resultFile = join(directory, 'result.json')
      if (stop.signal.aborted || requested !== candidate) return
      const environment: NodeJS.ProcessEnv = { ...process.env, AONIDA_CLI_RESULT: resultFile, AONIDA_DEV_PREFLIGHT: '1' }
      delete environment.AONIDA_DEV_SUPERVISOR
      const validation = Bun.spawn([process.execPath, fileURLToPath(import.meta.url), 'config:validate', '--json'], {
        cwd: root, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', env: environment,
      })
      cancelCandidate = () => validation.kill('SIGKILL')
      timeout = setTimeout(() => {
        timedOut = true
        validation.kill('SIGKILL')
      }, 45_000)
      const exit = await validation.exited
      clearTimeout(timeout)
      if (stop.signal.aborted || requested !== candidate) return
      cancelCandidate = undefined
      let diagnostic: ReturnType<typeof diagnosticFromError> | undefined
      let valid = false
      try {
        const result = JSON.parse(readFileSync(resultFile, 'utf8'))
        diagnostic = result.diagnostic
        valid = result.checks?.some((check: { capability: string; status: string }) =>
          check.capability === 'configuration' && check.status === 'healthy') === true
      } catch { /* Missing or malformed output cannot authorize a restart. */ }
      if (exit !== 0 || !valid || timedOut) {
        const previous = await developmentStatus(root)
        if (stop.signal.aborted || requested !== candidate) return
        const serving = worker && 'activeRevision' in previous &&
          previous.activeRevision === worker.revision && previous.workerPid === worker.pid
        await recordDevelopment({
          phase: 'configuration',
          code: timedOut ? 'CONFIGURATION_VALIDATION_TIMEOUT' : diagnostic?.code ?? 'CONFIGURATION_INVALID',
          ...(!timedOut && diagnostic ? { diagnostic } : {}),
          revision: requestedRevision,
          ...(serving && worker ? { activeRevision: worker.revision, workerPid: worker.pid } : {}),
        }, root)
        return
      }
      if (changed) return
      await recordDevelopment({ phase: 'configuration', revision: requestedRevision }, root)
      if (stop.signal.aborted || requested !== candidate || changed) return
      changed = true
      host.invalidate()
      resumeChange?.()
      void host.active?.resource.close()
    } catch {
      if (!stop.signal.aborted && requested === candidate) {
        void recordDevelopment({ phase: 'configuration', code: 'CONFIGURATION_VALIDATION_FAILED', revision: requestedRevision }, root)
      }
    } finally {
      if (timeout) clearTimeout(timeout)
      if (requested === candidate) cancelCandidate = undefined
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  const refreshWatchers = async () => {
    for (const watcher of watchers) watcher.close()
    const moduleRoots = await registeredModuleRoots(source)
    const paths = [...new Set([root, ...moduleRoots])]
    watchers = paths.map(path => watch(path, { recursive: true, signal: stop.signal }, (_, file: string | Buffer | null) => {
      const changedPath = file?.toString().replaceAll('\\', '/')
      if (changedPath && /(?:^|\/)(?:\.git|\.aonida|\.tbd|node_modules)(?:\/|$)/.test(changedPath)) return
      if (changedPath && !(/\.([cm]?[jt]sx?|json)$|(?:^|\/)\.env(?:\.|$)/.test(changedPath))) return
      if (changed) return
      if (worker && changedPath && !developmentChangeRequiresWorkerRestart(changedPath)) return
      candidate++
      cancelCandidate?.()
      if (candidateTimer) clearTimeout(candidateTimer)
      const requested = candidate
      candidateTimer = setTimeout(() => {
        candidateTimer = undefined
        // Invalidate stale work immediately, but assign one revision per validation attempt.
        revision++
        const work = validateCandidate(requested, revision)
        candidateWork.add(work)
        void work.then(() => candidateWork.delete(work), () => candidateWork.delete(work))
      }, 100)
    }))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  try {
    while (!stop.signal.aborted) {
      changed = false
      await refreshWatchers()
      if (stop.signal.aborted) return 0
      let generation: Awaited<ReturnType<typeof host.acquire>>
      try { generation = await host.acquire(stop.signal) }
      catch (error) {
        if (stop.signal.aborted) return 0
        throw error
      }
      if (!generation) continue
      worker = generation.resource
      const exit = await worker.exited
      worker = undefined
      if (stop.signal.aborted) return 0
      if (changed) continue
      if (invalidateDevelopmentHostAfterFacadeReload(exit, reloadFacades, () => host.invalidate())) {
        revision++
        void recordDevelopment({ phase: 'configuration', revision }, root)
        continue
      }
      if (exit !== 75) return exit
      // An unsuccessful import may never enter Bun's module graph. Wait for a project edit
      // before relaunching, rather than continuously retrying invalid code or startup.
      if (!changed && !stop.signal.aborted) await new Promise<void>(done => { resumeChange = done })
      resumeChange = undefined
    }
    return 0
  } finally {
    for (const watcher of watchers) watcher.close()
    shutdown()
    await Promise.allSettled(candidateWork)
    await host.close()
    process.off('SIGINT', shutdown)
    process.off('SIGTERM', shutdown)
  }
}

function showModels(report: Awaited<ReturnType<typeof import('./database/postgres/inspect.js').inspectModels>>) {
  const inspected = report.configuration.models[0]
  if (!inspected) return present(report, 'Models')
  const { audit, fields: _fields, encryption, ...summary } = inspected
  const rows = audit ?? encryption?.fields
  if (!rows) return present(report, 'Models')
  if (encryption) p.log.info('Model encryption default: ' + (encryption.default ? 'enabled' : 'disabled'))
  else present(summary, 'Compiled model')
  console.table(rows.map(({ path, type, localized, required, unique, encrypted, sensitive, origin, lookup, supported }) =>
    ({ path, type, localized, required, unique, encrypted, sensitive, origin, lookup, supported })))
  if (extra[0] === '--field') present(rows[0], 'Field')
}

function showDoctor(checks: ReturnType<typeof diagnosticCheck>[], development?: Awaited<ReturnType<typeof developmentStatus>>) {
  if (development?.status === 'failed' || development?.status === 'starting') p.log.warn(`Development ${development.status}: ${development.phase}`)
  const startup = development?.status === 'failed' && development.diagnostic
  const diagnostics = startup ? [startup, ...checks] : checks
  if (!diagnostics.length) return
  p.note(diagnostics.map(item => [
    `${item.status.padEnd(14)} ${item.severity.toUpperCase().padEnd(7)} ${item.code} ${item.capability}: ${item.message}`,
    item.phase && `Phase: ${item.phase}`,
    item.owner && `Owner: ${item.owner}`,
    item.declarationPath && `Declaration: ${item.declarationPath}`,
    item.dependencyChain && `Dependency: ${item.dependencyChain.join(' → ')}`,
    item.evidence && `Evidence: ${item.evidence}`,
    item.location && `At: ${item.location.file}:${item.location.line}:${item.location.column}`,
    item.remediation && `Next: ${item.remediation}`,
    item.correlationId && `Correlation: ${item.correlationId}`,
  ].filter(Boolean).join('\n  ')).join('\n'), 'Application diagnostics')
}

// Keep consumer import side effects and runtime logs out of inspection output, including native writes.
async function isolatedInspection() {
  const directory = await mkdtemp(join(tmpdir(), 'aonida-inspect-'))
  const file = join(directory, 'result.json')
  try {
    let queryInput: Buffer | undefined
    if (command === 'query:check') {
      const { readQueryCheckInput } = await import('./cli/query-check.js')
      const read = await readQueryCheckInput(process.stdin, Boolean(process.stdin.isTTY))
      if ('report' in read) {
        present(read.report, 'Content query check')
        return read.exitCode
      }
      queryInput = read.input
    }
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...argv, ...(jsonOutput ? [] : ['--json'])], {
      env: { ...process.env, AONIDA_CLI_RESULT: file },
      ...(queryInput === undefined ? { stdio: 'ignore' as const } : { input: queryInput, stdio: ['pipe', 'ignore', 'ignore'] as const }),
      timeout: 45_000, killSignal: 'SIGKILL',
    })
    if (child.status !== 0 && child.status !== 1 && !(child.status === 2 && ['app:info', 'migration:review', 'query:check'].includes(command ?? '')))
      throw commandFailure('Inspection failed.')
    const result = JSON.parse(readFileSync(file, 'utf8'))
    if (jsonOutput) console.log(JSON.stringify(result))
    else if (command === 'query:check') present(result, 'Content query check')
    else if (command === 'doctor') {
      if (!result.checks) {
        p.log.message(`Phase: ${result.phase}`)
        showFailure(result.diagnostic)
      }
      showDoctor(result.checks ?? [], result.development)
    }
    else if (result.diagnostic) present(result.diagnostic, 'Diagnostics')
    else showModels(result)
    return child.status
  } finally { await rm(directory, { recursive: true, force: true }) }
}

try {
  const modelInspection = command === 'models:inspect' || command === 'models' || command === 'models:audit'
  const help = argument === '--help' || argument === '-h'
  const isolated = (modelInspection || command === 'doctor') && (jsonOutput || !help) ||
    jsonOutput && ['config:validate', 'app:info', 'app:contract', 'migration:status', 'migration:adopt', 'migration:review'].includes(command ?? '') ||
    jsonOutput && command === 'query:check' && argv.length === 2 && argv[1] === '--json'
  const exitCode = isolated && !resultFile ? await isolatedInspection() : await run()
  // Bun's watch loop and a stalled database driver can retain handles after the result is written.
  if (watchWorker || (resultFile && command === 'doctor')) process.exit(exitCode)
  process.exitCode = exitCode
} catch (error) {
  const result = diagnostic(error)
  if (watchWorker) {
    const revision = Number(process.env.AONIDA_DEV_REVISION)
    await recordDevelopment({ phase, code: result.code, diagnostic: result,
      ...(Number.isSafeInteger(revision) && revision > 0 ? { revision } : {}) }, root)
  }
  if (checkingTypes && jsonOutput) present({ artifact: argument, source: 'app.config.ts', version: await installedVersion(), status: 'unavailable', diagnostic: result, phase }, 'Diagnostics')
  else if (jsonOutput) present({ diagnostic: result, phase, development: await developmentStatus(root) }, 'Diagnostics')
  else showFailure(result)
  if (watchWorker) process.exit(75)
  process.exitCode = 1
}

function showFailure(result: ReturnType<typeof diagnosticFromError>) {
  p.log.error(`${result.code}: ${result.message}`)
  if (result.subject && result.subject !== result.declarationPath) p.log.message(`Declaration: ${result.subject}`)
  if (result.owner) p.log.message(`Owner: ${result.owner}`)
  if (result.declarationPath) p.log.message(`Declaration: ${result.declarationPath}`)
  if (result.dependencyChain) p.log.message(`Dependency: ${result.dependencyChain.join(' → ')}`)
  if (result.suggestion) p.log.message(`Did you mean "${result.suggestion}"?`)
  if (result.causeCode) p.log.message(`Cause: ${result.causeCode}`)
  if (result.location) {
    const { file, line, column } = result.location
    p.log.message(`${file}:${line}:${column}`)
    // A position-only frame preserves the compiler offset without printing project secrets.
    if (result.code === 'SOURCE_SYNTAX_ERROR' && column <= 120) p.log.message(`${line} | ${' '.repeat(column - 1)}^`)
  }
  for (const frame of result.frames?.slice(1) ?? []) p.log.message(`  at ${frame.file}:${frame.line}:${frame.column}`)
  p.log.message(`Recovery: ${result.remediation}`)
}
