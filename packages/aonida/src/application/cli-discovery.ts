import type { CompiledField } from '../models/schema.js'
import type { Module } from '../models/types.js'
import { declarationName } from './declaration-name.js'
import { taskIntent } from './task-route.js'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const frameworkCommandAliases = new Map([
  ['models:list', 'models'],
  ['search status', 'search:status'],
  ['search reindex', 'search:reindex'],
])

export const frameworkCommands = [
  'encryption:key:generate <new-file>  Write a new random key to an exclusive private file.',
  'encryption:verify <model>  Authenticate stored values and check exact indexes.',
  'encryption:rotate <model> [--apply]  Check or rewrap retained key versions.',
  'encryption:convert <model> <path> <protect|disclose> [--apply]  Convert staged storage.',
  'dev [--built]       Run the development Dashboard and API.',
  'build               Build the Dashboard and server configuration.',
  'start               Start the built application behind an HTTPS reverse proxy.',
  'config:validate    Validate app.config.ts without connecting to PostgreSQL.',
  'auth:reset-password <email>  Recover a credential locally using password input on stdin.',
  'commands [describe <command>|check <command> ...|management] --json  Inspect installed framework help without loading a project.',
  'capabilities        List installed capabilities and examples.',
  'components list     List reusable controls.',
  'docs search <term>  Search installed guidance.',
  'docs route "<task>" [paths...] [--expand=id]  Route application work offline.',
  'examples search <term>  Search public examples.',
  'query:check --json  Validate one public Content query from bounded JSON stdin without a database.',
  'app:info            Inspect declarations and providers. Use --only modules, --module <id> or --operation <name> with --json.',
  'app:contract <model> [--baseline file]  Snapshot or compare public query capabilities offline.',
  'model:create <name> [--apply revision]  Preview or create a model.',
  'module:create <name> [--move model] [--apply revision]  Preview or create a module.',
  'operation:create <name> --module <owner> --permission <owner:action> [--apply revision]  Preview or create an operation and test.',
  'job:create <name> --module <owner> [--apply revision]  Preview or create a registered job.',
  'workflow:create <name> --module <owner> --permission <owner:action> [--apply revision]  Preview or create a registered workflow.',
  'field:create <name> --module <owner> [--apply revision]  Preview or create a registered field type.',
  'email:create <name> --module <owner> [--apply revision]  Preview or register a typed notification email template.',
  'page:create <name> --module <owner> [--apply revision]  Preview or register a typed Dashboard page.',
  'widget:create <name> --module <owner> [--apply revision]  Preview or register a typed Dashboard widget.',
  'provider:create <email|storage> [name] [--apply revision]  Preview or create a typed, inactive provider adapter.',
  'test:create <module> [--apply revision]  Preview or create a focused test for a module declaration.',
  'seed [--list] | seed <name> --plan [--seed integer]  List or preview local fixture scenarios without writing.',
  'models              List compiled models.',
  'models:list         Alias for models.',
  'models:inspect <model> [--field path|--storage|--indexes|--relationships|--encryption|--database]  Inspect compiled storage.',
  'models:audit        Check all configured models against PostgreSQL.',
  'migration:adopt <module> [--dry-run|--baseline]  Transfer reviewed application storage.',
  'migration:review [baseline.json] [--database]  Compare schema impact without applying migrations.',
  'migration:create [name] [--module id | --baseline report.json]  Generate a migration against the configured database.',
  'migrate             Apply pending migrations.',
  'migration:status [--module id]  Report migration history and pending changes.',
  'migration:rollback <owner> <name>  Reverse the latest reviewed owner migration.',
  'migration:recover <name>  Apply one reviewed out-of-order migration by exact immutable name.',
  'references:reindex <model>  Verify live targets and rebuild the dependency index atomically.',
  'search:status       Report PostgreSQL search projection readiness.',
  'search:reindex [--model id]  Prepare or resume bounded PostgreSQL search indexing.',
  'doctor              Check configured application and runtime readiness (--json supported).',
  'outbox:process      Process one delivery batch from the configured Outbox.',
  'outbox:worker       Run a persistent PostgreSQL-backed Outbox worker.',
  'jobs:process [limit] Process one bounded batch of due schedules and jobs.',
  'jobs:worker         Run a persistent PostgreSQL-backed job worker.',
  'types:generate [output-file]  Generate Content API types. Add --check [--json] with a file to compare without writing.',
  'agents:update [--check]  Refresh or check the managed aonida section in AGENTS.md.',
] as const

export const frameworkJsonCommands = new Set([
  'capabilities', 'components', 'docs', 'examples', 'commands', 'seed', 'model:create', 'module:create', 'operation:create',
  'job:create', 'workflow:create', 'field:create', 'email:create', 'page:create', 'widget:create', 'provider:create', 'test:create',
  'encryption:verify', 'encryption:rotate', 'encryption:convert', 'models', 'models:inspect', 'models:audit',
  'migration:review', 'migration:adopt', 'config:validate', 'query:check', 'app:info', 'app:contract', 'references:reindex', 'search:status',
  'search:reindex', 'doctor', 'migrate', 'migration:status', 'migration:rollback', 'migration:recover',
  'outbox:process', 'jobs:process',
])

type CommandEffects = {
  applicationConfig: 'none' | 'loads' | 'unknown'
  localReads: readonly string[]
  localWrites: readonly string[]
  temporaryLocalWrites: readonly string[]
  database: 'none' | 'reads' | 'writes' | 'reads-writes' | 'unknown'
  externalCalls: 'none' | 'provider' | 'database' | 'server' | 'unknown'
  backgroundWork: boolean | 'unknown'
  longRunning: boolean | 'unknown'
  classification: 'read-only' | 'write' | 'mixed' | 'unclassified'
}

const effects = (value: Partial<CommandEffects>): CommandEffects => ({
  applicationConfig: value.applicationConfig ?? 'unknown',
  localReads: value.localReads ?? [],
  localWrites: value.localWrites ?? [],
  temporaryLocalWrites: value.temporaryLocalWrites ?? (value.applicationConfig === 'loads' ? ['facade bindings when required by app.config.ts'] : []),
  database: value.database ?? 'unknown',
  externalCalls: value.externalCalls ?? 'unknown',
  backgroundWork: value.backgroundWork ?? 'unknown',
  longRunning: value.longRunning ?? 'unknown',
  classification: value.classification ?? 'unclassified',
})

const commandDetails: Record<string, {
  arguments: readonly { name: string, type: 'string' | 'integer' | 'boolean', required: boolean, value?: string }[]
  mutuallyExclusive: readonly (readonly string[])[]
  input: 'arguments' | 'arguments-and-stdin' | 'none' | 'unknown'
  outputFormat: string
  exits: readonly { code: number, meaning: string }[]
  prerequisites: readonly string[]
  documentation: string
  effects: CommandEffects
}> = {
  'models': {
    arguments: [], mutuallyExclusive: [], input: 'none', outputFormat: 'framework.models.v1',
    exits: [{ code: 0, meaning: 'models listed' }, { code: 1, meaning: 'configuration or model diagnostic' }],
    prerequisites: ['app.config.ts'], documentation: 'docs/aonida/cli-and-diagnostics.md',
    effects: effects({ applicationConfig: 'loads', localReads: ['app.config.ts', 'registered module sources'], database: 'none', externalCalls: 'none', classification: 'read-only' }),
  },
  'docs': {
    arguments: [{ name: 'subcommand', type: 'string', required: true, value: 'search|route' }, { name: 'term', type: 'string', required: true }],
    mutuallyExclusive: [], input: 'arguments', outputFormat: 'offline.documentation.v1',
    exits: [{ code: 0, meaning: 'match or no matches for a valid search' }, { code: 1, meaning: 'invalid route or diagnostic' }],
    prerequisites: ['installed package'], documentation: 'docs/aonida/cli-and-diagnostics.md',
    effects: effects({ applicationConfig: 'none', localReads: ['installed documentation and examples'], database: 'none', externalCalls: 'none', classification: 'read-only' }),
  },
  'app:info': {
    arguments: ['--only', '--module', '--operation'].map(name => ({ name, type: 'string', required: false })),
    mutuallyExclusive: [['--only', '--module'], ['--only', '--operation']], input: 'arguments', outputFormat: 'framework.application-info.v1',
    exits: [{ code: 0, meaning: 'application report produced' }, { code: 2, meaning: 'unknown or ambiguous selection' }, { code: 1, meaning: 'configuration diagnostic' }],
    prerequisites: ['app.config.ts'], documentation: 'docs/aonida/cli-and-diagnostics.md',
    effects: effects({ applicationConfig: 'loads', localReads: ['app.config.ts', 'registered module sources'], database: 'none', externalCalls: 'none', classification: 'read-only' }),
  },
  'query:check': {
    arguments: [{ name: 'json', type: 'boolean', required: true, value: '--json' }],
    mutuallyExclusive: [], input: 'arguments-and-stdin', outputFormat: 'Content query check JSON',
    exits: [{ code: 0, meaning: 'query validated' }, { code: 1, meaning: 'query rejected' }, { code: 2, meaning: 'invalid input or configuration unavailable' }],
    prerequisites: ['app.config.ts', 'bounded JSON request on stdin'], documentation: 'docs/aonida/agent-experience.md',
    effects: effects({ applicationConfig: 'loads', localReads: ['app.config.ts', 'registered module sources'], database: 'none', externalCalls: 'none', classification: 'read-only' }),
  },
  'app:contract': {
    arguments: [{ name: 'model', type: 'string', required: true }, { name: 'baseline', type: 'string', required: false, value: '--baseline file' }],
    mutuallyExclusive: [], input: 'arguments', outputFormat: 'aonida.public-contract v2',
    exits: [{ code: 0, meaning: 'baseline produced or no breaking changes found' }, { code: 1, meaning: 'breaking change or public contract diagnostic' }],
    prerequisites: ['app.config.ts', 'public Content model'], documentation: 'docs/aonida/agent-experience.md',
    effects: effects({ applicationConfig: 'loads', localReads: ['app.config.ts', 'optional baseline file'], temporaryLocalWrites: [], database: 'none', externalCalls: 'none', classification: 'read-only' }),
  },
  'agents:update': {
    arguments: [{ name: 'check', type: 'boolean', required: false, value: '--check' }],
    mutuallyExclusive: [], input: 'arguments', outputFormat: 'text',
    exits: [{ code: 0, meaning: 'guidance matched or updated' }, { code: 1, meaning: 'guidance missing, outdated or markers invalid' }],
    prerequisites: ['consumer project root'], documentation: 'docs/aonida/cli-and-diagnostics.md',
    effects: effects({ applicationConfig: 'none', localReads: ['AGENTS.md'], localWrites: ['AGENTS.md only without --check'], database: 'none', externalCalls: 'none', classification: 'mixed' }),
  },
  'types:generate': {
    arguments: [{ name: 'output', type: 'string', required: false }, { name: 'check', type: 'boolean', required: false, value: '--check' }],
    mutuallyExclusive: [['--check', 'stdout-only']],
    input: 'arguments', outputFormat: 'typescript | framework.content-types-check.v1',
    exits: [{ code: 0, meaning: 'types emitted, written or current' }, { code: 1, meaning: 'check mismatch or unsafe output' }],
    prerequisites: ['app.config.ts'], documentation: 'docs/aonida/cli-and-diagnostics.md',
    effects: effects({ applicationConfig: 'loads', localReads: ['app.config.ts', 'registered module sources', 'destination file when --check'], localWrites: ['destination file only in generate mode'], database: 'none', externalCalls: 'none', classification: 'mixed' }),
  },
  'model:create': {
    arguments: [{ name: 'name', type: 'string', required: true }, { name: 'apply', type: 'string', required: false, value: '--apply revision' }],
    mutuallyExclusive: [], input: 'arguments', outputFormat: 'framework.declaration-plan.v1',
    exits: [{ code: 0, meaning: 'preview or apply accepted' }, { code: 1, meaning: 'conflict, manual review or generation failure' }],
    prerequisites: ['app.config.ts'], documentation: 'docs/aonida/cli-and-diagnostics.md',
    effects: effects({ applicationConfig: 'none', localReads: ['app.config.ts'], localWrites: ['model source file', 'app.config.ts with --apply'], database: 'none', externalCalls: 'none', classification: 'mixed' }),
  },
  'module:create': {
    arguments: [{ name: 'name', type: 'string', required: true }, { name: 'move', type: 'string', required: false, value: '--move model' }, { name: 'apply', type: 'string', required: false, value: '--apply revision' }],
    mutuallyExclusive: [], input: 'arguments', outputFormat: 'framework.declaration-plan.v1',
    exits: [{ code: 0, meaning: 'preview or apply accepted' }, { code: 1, meaning: 'conflict, manual review or generation failure' }],
    prerequisites: ['app.config.ts'], documentation: 'docs/aonida/cli-and-diagnostics.md',
    effects: effects({ applicationConfig: 'none', localReads: ['app.config.ts', 'existing model source when --move is supplied'], localWrites: ['module source file', 'app.config.ts with --apply'], database: 'none', externalCalls: 'none', classification: 'mixed' }),
  },
  'operation:create': {
    arguments: [
      { name: 'name', type: 'string', required: true },
      { name: 'module', type: 'string', required: true, value: '--module owner' },
      { name: 'permission', type: 'string', required: true, value: '--permission owner:action' },
      { name: 'apply', type: 'string', required: false, value: '--apply revision' },
    ],
    mutuallyExclusive: [], input: 'arguments', outputFormat: 'framework.declaration-plan.v1',
    exits: [{ code: 0, meaning: 'preview or apply accepted' }, { code: 1, meaning: 'conflict, manual review or generation failure' }],
    prerequisites: ['registered static module declaration'], documentation: 'docs/aonida/models-modules-providers.md',
    effects: effects({ applicationConfig: 'none', localReads: ['owning module source and operation targets'], localWrites: ['operation source, test and module registration with --apply'], database: 'none', externalCalls: 'none', classification: 'mixed' }),
  },
  ...Object.fromEntries((['job:create', 'workflow:create', 'field:create', 'email:create', 'page:create', 'widget:create'] as const).map((name) => [name, {
    arguments: [
      { name: 'name', type: 'string', required: true },
      { name: 'module', type: 'string', required: true, value: '--module owner' },
      ...(name === 'workflow:create' ? [{ name: 'permission', type: 'string', required: true, value: '--permission owner:action' }] : []),
      { name: 'apply', type: 'string', required: false, value: '--apply revision' },
    ],
    mutuallyExclusive: [], input: 'arguments', outputFormat: 'framework.declaration-plan.v1',
    exits: [{ code: 0, meaning: 'preview or apply accepted' }, { code: 1, meaning: 'conflict, manual review or generation failure' }],
    prerequisites: ['registered static module declaration'], documentation: 'docs/aonida/models-modules-providers.md',
    effects: effects({ applicationConfig: 'none', localReads: ['owning module and declaration targets'], localWrites: ['declaration source and registration with --apply'], database: 'none', externalCalls: 'none', classification: 'mixed' }),
  }])),
  'test:create': {
    arguments: [
      { name: 'module', type: 'string', required: true },
      { name: 'apply', type: 'string', required: false, value: '--apply revision' },
    ],
    mutuallyExclusive: [], input: 'arguments', outputFormat: 'framework.declaration-plan.v1',
    exits: [{ code: 0, meaning: 'preview or apply accepted' }, { code: 1, meaning: 'conflict or generation failure' }],
    prerequisites: ['registered static module declaration'], documentation: 'docs/aonida/models-modules-providers.md',
    effects: effects({ applicationConfig: 'none', localReads: ['owning module source and test target'], localWrites: ['module test with --apply'], database: 'none', externalCalls: 'none', classification: 'mixed' }),
  },
  'provider:create': {
    arguments: [
      { name: 'kind', type: 'string', required: true, value: 'email|storage' },
      { name: 'name', type: 'string', required: false },
      { name: 'apply', type: 'string', required: false, value: '--apply revision' },
    ],
    mutuallyExclusive: [], input: 'arguments', outputFormat: 'framework.declaration-plan.v1',
    exits: [{ code: 0, meaning: 'preview or apply accepted' }, { code: 1, meaning: 'conflict or generation failure' }],
    prerequisites: ['installed provider contract'], documentation: 'docs/aonida/models-modules-providers.md',
    effects: effects({ applicationConfig: 'none', localReads: ['provider source target'], localWrites: ['provider source with --apply'], database: 'none', externalCalls: 'none', classification: 'mixed' }),
  },
  'migration:review': {
    arguments: [{ name: 'baseline', type: 'string', required: false }, { name: 'database', type: 'boolean', required: false, value: '--database' }],
    mutuallyExclusive: [],
    input: 'arguments', outputFormat: 'framework.migration-review.v1',
    exits: [{ code: 0, meaning: 'review succeeded' }, { code: 1, meaning: 'review failed' }, { code: 2, meaning: 'migration review unresolved or invalid arguments' }],
    prerequisites: ['app.config.ts', 'database may be required'], documentation: 'docs/aonida/cli-and-diagnostics.md',
    effects: effects({ applicationConfig: 'loads', localReads: ['app.config.ts', 'optional baseline report'], database: 'reads', externalCalls: 'database', classification: 'mixed' }),
  },
  'migration:adopt': {
    arguments: [{ name: 'module', type: 'string', required: true }, { name: 'dry-run', type: 'boolean', required: false, value: '--dry-run' }, { name: 'baseline', type: 'boolean', required: false, value: '--baseline' }],
    mutuallyExclusive: [['--dry-run', '--baseline']],
    input: 'arguments', outputFormat: 'framework.migration-adoption.v1',
    exits: [{ code: 0, meaning: 'adoption review or application succeeded' }, { code: 1, meaning: 'adoption failed or configuration error' }],
    prerequisites: ['app.config.ts', 'reviewed migration state', 'database'], documentation: 'docs/aonida/cli-and-diagnostics.md',
    effects: effects({ applicationConfig: 'loads', localReads: ['app.config.ts', 'migration state'], localWrites: ['migration state by default apply mode'], database: 'reads-writes', externalCalls: 'database', classification: 'mixed' }),
  },
}

export function frameworkCommandIndex() {
  return frameworkCommands.map(line => line.split(' ')[0]!)
}

export function frameworkCommandMetadata(name: string) {
  const canonical = frameworkCommandAliases.get(name) ?? name
  const detail = commandDetails[canonical]
  const aliases = [...frameworkCommandAliases].filter(([, target]) => target === canonical).map(([alias]) => alias)
  return {
    name: canonical,
    aliases,
    json: canonical === 'types:generate' ? 'check-only' : frameworkJsonCommands.has(canonical) ? 'supported' : 'unsupported',
    effects: effects(detail?.effects ?? {}),
    applicationCodeEffects: detail?.effects.applicationConfig === 'none' ? 'none' : 'unknown',
    arguments: detail?.arguments ?? [],
    mutuallyExclusive: detail?.mutuallyExclusive ?? [],
    input: detail?.input ?? 'unknown',
    outputFormat: detail?.outputFormat ?? 'unknown',
    exits: detail?.exits ?? [{ code: 0, meaning: 'success semantics unknown' }, { code: 1, meaning: 'failure semantics unknown' }],
    prerequisites: detail?.prerequisites ?? ['unknown; use framework help and package documentation'],
    documentation: detail?.documentation ?? 'docs/aonida/cli-and-diagnostics.md',
  }
}

export function validateFrameworkArguments(name: string, argv: readonly string[]) {
  const canonical = frameworkCommandAliases.get(name) ?? name
  const issues: { code: string, meaning: string }[] = []
  const [first, second] = argv
  function invalid() {
    issues.push({ code: 'INVALID_ARGUMENTS', meaning: 'Check the command usage and argument order.' })
  }
  switch (canonical) {
    case 'query:check':
    case 'models':
      if (argv.length) invalid()
      break
    case 'app:info':
      if (!validAppInfoArguments(argv)) invalid()
      break
    case 'docs':
      if (first === 'route') {
        if (!taskIntent(argv.slice(1))) invalid()
      } else if (first !== 'search' || !second?.trim() || second.startsWith('-') ||
        second.trim().length > 128 || argv.length !== 2) invalid()
      break
    case 'app:contract':
      if (!first || first.startsWith('-') || argv.length > 3 ||
        (argv.length > 1 && (second !== '--baseline' || !argv[2]))) invalid()
      break
    case 'agents:update':
      if (argv.length && (first !== '--check' || argv.length !== 1)) invalid()
      break
    case 'types:generate':
      if (first?.startsWith('-') || argv.length > 2 || (argv.length === 2 && second !== '--check')) invalid()
      break
    case 'model:create':
    case 'module:create': {
      const flags = argv.slice(1)
      if (canonical === 'module:create' && flags[0] === '--move' && declarationName.test(flags[1] ?? '')) flags.splice(0, 2)
      if (flags[0] === '--apply' && /^[a-f0-9]{64}$/.test(flags[1] ?? '')) flags.splice(0, 2)
      if (!declarationName.test(first ?? '') || flags.length) invalid()
      break
    }
    case 'operation:create': {
      const flags = argv.slice(1)
      const values = new Map<string, string>()
      let invalidFlag = argv.length < 5 || flags.length % 2 !== 0
      for (let index = 0; index < flags.length; index += 2) {
        const flag = flags[index]
        const value = flags[index + 1]
        if (!['--module', '--permission', '--apply'].includes(flag ?? '') || !value || values.has(flag!)) invalidFlag = true
        else values.set(flag!, value)
      }
      const owner = values.get('--module')
      const permission = values.get('--permission')
      const apply = values.get('--apply')
      if (!declarationName.test(first ?? '') || !owner || !declarationName.test(owner) || !permission ||
        !new RegExp(`^${owner}:[a-z][A-Za-z0-9]*$`).test(permission) ||
        (apply !== undefined && !/^[a-f0-9]{64}$/.test(apply)) || invalidFlag) invalid()
      break
    }
    case 'job:create':
    case 'workflow:create':
    case 'field:create':
    case 'email:create':
    case 'page:create':
    case 'widget:create': {
      const flags = argv.slice(1)
      const values = new Map<string, string>()
      let malformed = flags.length % 2 !== 0
      for (let index = 0; index < flags.length; index += 2) {
        const flag = flags[index]
        const value = flags[index + 1]
        if (!['--module', '--permission', '--apply'].includes(flag ?? '') || !value || values.has(flag!)) malformed = true
        else values.set(flag!, value)
      }
      const owner = values.get('--module')
      const permission = values.get('--permission')
      const apply = values.get('--apply')
      const requiresPermission = canonical === 'workflow:create'
      if (!declarationName.test(first ?? '') || !owner || !declarationName.test(owner) ||
        (requiresPermission !== Boolean(permission)) ||
        (permission !== undefined && !new RegExp(`^${owner}:[a-z][A-Za-z0-9]*$`).test(permission)) ||
        (apply !== undefined && !/^[a-f0-9]{64}$/.test(apply)) || malformed) invalid()
      break
    }
    case 'test:create': {
      const apply = second === '--apply'
      if (!declarationName.test(first ?? '') ||
        (second !== undefined && (!apply || argv.length !== 3 || !/^[a-f0-9]{64}$/.test(argv[2]!)))) invalid()
      break
    }
    case 'provider:create': {
      const kind = first
      const hasName = second !== undefined && second !== '--apply'
      const apply = argv.includes('--apply')
      const name = hasName ? second : kind
      if ((kind !== 'email' && kind !== 'storage') || !declarationName.test(name ?? '') ||
        (apply && (argv.length !== (hasName ? 4 : 3) || argv[hasName ? 2 : 1] !== '--apply' || !/^[a-f0-9]{64}$/.test(argv.at(-1) ?? ''))) ||
        (!apply && argv.length > (hasName ? 2 : 1))) invalid()
      break
    }
    case 'migration:review':
      if (first?.startsWith('-') || argv.length > 2 || (argv.length === 2 && second !== '--database')) invalid()
      break
    case 'migration:adopt':
      if (!first || first.startsWith('-') || argv.length > 2 ||
        (argv.length === 2 && second !== '--dry-run' && second !== '--baseline')) invalid()
      break
    default:
      issues.push({ code: 'UNSUPPORTED_COMMAND', meaning: 'Offline argument validation is unavailable for this command.' })
  }
  const variant = frameworkCommandMetadata(canonical).effects
  if (issues.length) return { valid: false, issues, effects: effects({}) }
  if (canonical === 'migration:review' && second !== '--database') {
    variant.database = 'none'
    variant.externalCalls = 'none'
  }
  if (canonical === 'types:generate' && second === '--check') variant.temporaryLocalWrites = []
  if (canonical === 'migration:adopt' && second) variant.database = 'reads'
  const writes = (canonical === 'migration:adopt' && !second) ||
    (canonical === 'agents:update' && !first) ||
    (canonical === 'types:generate' && first && !second) ||
    ((canonical === 'model:create' || canonical === 'module:create' || canonical === 'operation:create' ||
      canonical === 'job:create' || canonical === 'workflow:create' || canonical === 'field:create' || canonical === 'email:create' || canonical === 'page:create' || canonical === 'widget:create' || canonical === 'provider:create' || canonical === 'test:create') && argv.includes('--apply'))
  if (!writes) variant.localWrites = []
  if (variant.classification !== 'unclassified') variant.classification = writes ? 'write' : 'read-only'
  return { valid: true, issues, effects: variant }
}

export async function installedVersion() {
  let directory = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 8; depth++) {
    try {
      const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
      if (pkg.name === 'aonida' && typeof pkg.version === 'string') return pkg.version
    } catch { /* Continue from the compiled package to its manifest. */ }
    directory = dirname(directory)
  }
  return null
}

export function fieldCatalog(fields: readonly CompiledField[]): object[] {
  return fields.map(field => ({
    name: field.name, type: field.type, required: field.required, ...(field.nullable !== undefined && { nullable: field.nullable }), localized: field.localized,
    ...(field.relationTo ? { relationTo: field.relationTo } : {}),
    ...(field.targets ? { targets: field.targets } : {}),
    ...(field.hasMany ? { hasMany: true } : {}),
    ...(field.fields ? { fields: fieldCatalog(field.fields) } : {}),
    ...(field.columns ? { columns: fieldCatalog(field.columns) } : {}),
    ...(field.blocks ? { blocks: field.blocks.map(block => ({ id: block.id, fields: fieldCatalog(block.fields) })) } : {}),
  }))
}

// Project the public structure only. Defaults, enum values, examples and descriptions may contain data.
export function describeParser(parser: unknown, io: 'input' | 'output') {
  if (!parser) return null
  const opaque = { type: 'opaque' }
  if (typeof parser !== 'object' || !('toJSONSchema' in parser) || typeof parser.toJSONSchema !== 'function') return opaque
  let remaining = 128
  function shape(value: unknown, depth: number): object {
    if (!value || typeof value !== 'object' || depth > 6 || --remaining < 0) return opaque
    const { type, properties, required, items } = value as Record<string, unknown>
    if (typeof type !== 'string' || !['object','array','number','integer','string','boolean','null'].includes(type)) return opaque
    if (type === 'array') return { type, items: shape(items, depth + 1) }
    if (type !== 'object' || !properties || typeof properties !== 'object') return { type }
    const names = Object.keys(properties)
    if (names.length > remaining || names.some(name => !/^[\w-]{1,80}$/.test(name))) return opaque
    return { type, properties: Object.fromEntries(names.map(name => [name, shape(Reflect.get(properties, name), depth + 1)])),
      required: names.filter(name => Array.isArray(required) && required.includes(name)) }
  }
  try { return shape(parser.toJSONSchema({ io, unrepresentable: 'any' }), 0) }
  catch { return opaque }
}

export function validAppInfoArguments(argv: readonly string[]) {
  const value = (arg?: string) => Boolean(arg && !arg.startsWith('-'))
  if (!argv.length) return true
  if (argv[0] === '--only') return argv.length === 2 && argv[1] === 'modules'
  if (argv[0] === '--module') return argv.length === 2 && value(argv[1])
  return argv[0] === '--operation' && value(argv[1]) &&
    (argv.length === 2 || argv.length === 4 && argv[2] === '--module' && value(argv[3]))
}

const operationLimit = 32

/** Return a bounded, data-only view of installed module operations. */
export function inspectOperations(modules: readonly Module[], query: { module?: string; operation?: string }) {
  const active = new Set(modules.filter(module => module.enabled !== false).map(module => module.name))
  const selected = query.module ? modules.find(module => module.name === query.module) : undefined
  if (query.module && !selected) return { status: 'unknown', complete: true, module: query.module, operations: [] }
  if (selected?.enabled === false) return { status: 'disabled', complete: true, module: selected.name, operations: [] }

  const candidates = modules.filter(module => module.enabled !== false && (!query.module || module.name === query.module))
    .flatMap(module => (module.operations ?? []).filter(operation => !query.operation || operation.name === query.operation)
      .map(operation => ({ module, operation })))
  if (query.operation && candidates.length === 0) return { status: 'unknown', complete: true, ...(query.module ? { module: query.module } : {}), operation: query.operation, operations: [] }
  if (query.operation && candidates.length > 1) {
    const complete = candidates.length <= operationLimit
    return {
      status: 'ambiguous', complete, operation: query.operation, total: candidates.length,
      candidates: candidates.slice(0, operationLimit).map(({ module, operation }) => ({ module: module.name, operation: operation.name })),
    }
  }

  const total = candidates.length
  const complete = total <= operationLimit
  const operations = candidates.slice(0, operationLimit).map(({ module, operation }) => {
    const required = [...module.modules?.required ?? []].sort()
    const optional = [...module.modules?.optional ?? []].sort()
    const missing = required.filter(name => !active.has(name))
    return {
      module: module.name,
      name: operation.name,
      kind: operation.kind,
      input: describeParser(operation.input, 'input'),
      output: describeParser(operation.output, 'output') ?? { type: 'opaque' },
      dependencies: { status: missing.length ? 'incomplete' : 'registered', required, optional,
        missing, missingOptional: optional.filter(name => !active.has(name)), activeOptional: optional.filter(name => active.has(name)), },
      status: missing.length ? 'incomplete' : 'found',
    }
  })
  const found = operations[0]
  if (query.operation && found && found.status === 'found' &&
      ((found.input as { type?: string } | null)?.type === 'opaque' || (found.output as { type?: string } | null)?.type === 'opaque')) {
    found.status = 'opaque'
  }
  const result = {
    status: !complete || operations.some(operation => operation.dependencies.status === 'incomplete') ? 'incomplete' :
      query.operation ? operations[0]?.status ?? 'unknown' : 'registered',
    complete,
    ...(query.module ? { module: query.module } : {}),
    ...(query.operation ? { operation: query.operation } : {}),
    nextCheck: operations.some(operation => operation.dependencies.status === 'incomplete') ? 'aonida config:validate --json' : 'aonida doctor --json',
    total,
    operations: complete ? operations : [],
  }
  return result
}
