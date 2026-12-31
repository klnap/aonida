import { createWriteStream } from 'node:fs'
import { openAsBlob } from 'node:fs'
import { dirname, join } from 'node:path'
import { link, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import * as p from '@clack/prompts'
import { concat, exchange, invalidArguments as usage, managementApi as api, ManagementClientError as CLIError, request, resolveManagementTarget, safeMessage, segment, transferTimeoutMs } from '@aonida/mcp/management-client'
import process from 'node:process'
import type {
  ManagementConfigurationApplyResponse,
  ManagementConfigurationPlanResponse,
  ManagementConfigurationResponse,
  ManagementModelLocalePolicyResponse,
  ManagementTranslationResponse,
} from 'aonida/contracts/management'

const maxInputBytes = 1_048_576
const maxUploadBytes = 100 * 1_048_576
const maxDownloadBytes = 1024 * 1_048_576

interface ParsedArguments {
  readonly positionals: readonly string[]
  readonly options: ReadonlyMap<string, string | true>
}

type Options = ReadonlyMap<string, string | true>
interface Context { readonly target: URL; readonly args: readonly string[]; readonly options: Options }
interface Command {
  readonly usage: string
  /** Allowed options besides --url and --json. */
  readonly options?: readonly string[]
  readonly run: (context: Context) => Promise<unknown>
}

const documentPath = (c: Context) => `${api}/models/${segment(c.args[0]!)}/documents/${segment(c.args[1]!)}`
const get = (path: (c: Context) => string, names: readonly string[] = []) => async (c: Context) => request(c.target, 'GET', `${path(c)}${queryString(c.options, names)}`)
const optional = (options: Options, name: string, key = name) => options.has(name) ? { [key]: optionString(options, name) } : {}
const version = (options: Options) => ({ expectedVersion: positiveInteger(requiredOption(options, 'version'), 'version') })
const optionalVersion = (options: Options) => options.has('version') ? { expectedVersion: positiveInteger(optionString(options, 'version'), 'version') } : {}
const impactToken = (options: Options, required = false) => options.has('impact-token') || required ? { impactToken: requiredOption(options, 'impact-token') } : {}

function editScope(options: Options): Record<string, unknown> {
  const scope = options.has('scope') ? optionString(options, 'scope') : undefined
  if (scope !== undefined && scope !== 'shared' && scope !== 'localized') usage('--scope must be shared or localized.')
  if (scope === 'shared' && options.has('locale')) usage('--scope shared cannot be combined with --locale.')
  if (scope === 'localized' && !options.has('locale')) usage('--scope localized requires --locale.')
  return { ...optional(options, 'locale'), ...(scope === undefined ? {} : { scope }) }
}

const save = (method: 'POST' | 'PATCH' | 'PUT', path: (c: Context) => string, withScope: boolean) => async (c: Context) =>
  request(c.target, method, path(c), { ...(withScope ? editScope(c.options) : optional(c.options, 'locale')), data: await readJSONInput(requiredOption(c.options, 'file')), ...(withScope ? optionalVersion(c.options) : {}) })

const commands: Record<string, Command> = {
  'mcp': { usage: 'mcp [--allow-writes] [--allow-translation]', options: ['allow-writes', 'allow-translation'], async run(c) { const { serveMcp } = await import('@aonida/mcp/stdio'); await serveMcp({ target: c.target, allowWrites: c.options.get('allow-writes') === true, allowTranslation: c.options.get('allow-translation') === true }) } },
  'status': { usage: 'status', run: get(() => `${api}/project`) },
  'diagnostics': { usage: 'diagnostics', run: get(() => `${api}/diagnostics`) },
  'openapi': { usage: 'openapi', run: get(() => `${api}/openapi.json`) },
  'config export': { usage: 'config export [--output app-settings.json] [--overwrite]', options: ['output', 'overwrite'], async run(c) { return emit(c, (await request<ManagementConfigurationResponse>(c.target, 'GET', `${api}/configuration`)).configuration) } },
  'config plan': {
    usage: 'config plan --file app-settings.json [--output plan.json] [--overwrite]', options: ['file', 'output', 'overwrite'],
    async run(c) {
      const { plan } = await request<ManagementConfigurationPlanResponse>(c.target, 'POST', `${api}/configuration/plan`, { configuration: await readJSONInput(requiredOption(c.options, 'file')) })
      return emit(c, plan, { eligible: plan.eligible, changesRequired: plan.changesRequired, changes: plan.changes.map(change => change.description), blockers: plan.blockers.map(blocker => blocker.message) })
    },
  },
  'config apply': { usage: 'config apply --file plan.json', options: ['file'], async run(c) { return (await request<ManagementConfigurationApplyResponse>(c.target, 'POST', `${api}/configuration/apply`, { plan: await readJSONInput(requiredOption(c.options, 'file')) })).result } },

  'translation status': { usage: 'translation status', run: get(() => `${api}/translation`) },
  'translation field': { usage: 'translation field <model> <id> --field name --from locale --to locale [--replace-existing] [--output suggestion.json] [--overwrite]', options: ['field', 'from', 'to', 'replace-existing', 'output', 'overwrite'], run: c => translate(c, 'field') },
  'translation document': { usage: 'translation document <model> <id> --from locale --to locale [--replace-existing] [--output suggestion.json] [--overwrite]', options: ['from', 'to', 'replace-existing', 'output', 'overwrite'], run: c => translate(c, 'document') },
  'translation missing': { usage: 'translation missing <model> <id> --from locale --to locale [--output suggestion.json] [--overwrite]', options: ['from', 'to', 'output', 'overwrite'], run: c => translate(c, 'missing') },

  'outbox status': { usage: 'outbox status', run: get(() => `${api}/outbox`) },
  'outbox failures': { usage: 'outbox failures [--page n] [--limit n]', options: ['page', 'limit'], run: get(() => `${api}/outbox/failures`, ['page', 'limit']) },
  'outbox retry': { usage: 'outbox retry --id event-id --target name', options: ['id', 'target'], run: c => request(c.target, 'POST', `${api}/outbox/retry`, { eventId: requiredOption(c.options, 'id'), target: requiredOption(c.options, 'target') }) },
  'models list': { usage: 'models list', run: get(() => `${api}/models`) },
  'models inspect': { usage: 'models inspect <model>', run: get(c => `${api}/models/${segment(c.args[0]!)}`) },
  'models locales get': { usage: 'models locales get <model>', run: get(c => `${api}/models/${segment(c.args[0]!)}/locales`) },
  'models locales set': {
    usage: 'models locales set <model> (--all | --locales pl,en)', options: ['all', 'locales'],
    async run(c) {
      const all = c.options.get('all') === true
      const selected = c.options.get('locales')
      if (all === (selected !== undefined)) usage('Use exactly one of --all or --locales pl,en.')
      const policy = all ? { mode: 'all' } : { mode: 'selected', locales: String(selected).split(',').map(value => value.trim()) }
      if ('locales' in policy && policy.locales.some(locale => !locale)) usage('--locales must contain non-empty comma-separated locale codes.')
      const path = `${api}/models/${segment(c.args[0]!)}/locales`
      const current = await request<ManagementModelLocalePolicyResponse>(c.target, 'GET', path)
      if (!current.policy) throw new CLIError('The model policy response omitted its current policy.', 'INVALID_RESPONSE', 3, 'not_applicable')
      return request<ManagementModelLocalePolicyResponse>(c.target, 'PUT', path, { policy, expectedPolicy: current.policy })
    },
  },
  'locales list': { usage: 'locales list', run: get(() => `${api}/locales`) },
  'locales get': { usage: 'locales get <code>', run: get(c => `${api}/locales/${segment(c.args[0]!)}`) },
  'locales add': { usage: 'locales add <code> [--label text] [--direction ltr|rtl] [--flag US]', options: ['label', 'direction', 'flag'], run: c => request(c.target, 'POST', `${api}/locales`, localeInput(c.args[0]!, c.options, true)) },
  'locales update': {
    usage: 'locales update <code> [--label text] [--direction ltr|rtl] [--flag US|--clear-flag]', options: ['label', 'direction', 'flag', 'clear-flag'],
    run(c) {
      const input = localeInput(c.args[0]!, c.options, false)
      if (Object.keys(input).length === 0) usage('Provide at least one metadata change for locales update.')
      return request(c.target, 'PUT', `${api}/locales/${segment(c.args[0]!)}`, input)
    },
  },
  'locales set-default': { usage: 'locales set-default <code>', run: c => request(c.target, 'PUT', `${api}/default-locale`, { code: c.args[0] }) },
  'locales delete': { usage: 'locales delete <code>', run: c => request(c.target, 'DELETE', `${api}/locales/${segment(c.args[0]!)}`, {}) },

  'documents list': { usage: 'documents list <model> [--locale code] [--stage draft|published] [--pagination json] [--page n] [--limit n] [--fields a,b] [--where json] [--sort -field,field]', options: ['locale', 'stage', 'pagination', 'page', 'limit', 'fields', 'where', 'sort'], run: get(c => `${api}/models/${segment(c.args[0]!)}/documents`, ['locale', 'stage', 'pagination', 'page', 'limit', 'fields', 'where', 'sort']) },
  'documents get': { usage: 'documents get <model> <id> [--locale code] [--stage draft|published]', options: ['locale', 'stage'], run: get(documentPath, ['locale', 'stage']) },
  'documents create': { usage: 'documents create <model> --file document.json [--locale code]', options: ['locale', 'file'], run: save('POST', c => `${api}/models/${segment(c.args[0]!)}/documents`, false) },
  'documents update': { usage: 'documents update <model> <id> --file patch.json [--version n] [--locale code] [--scope shared|localized]', options: ['locale', 'file', 'version', 'scope'], run: save('PATCH', documentPath, true) },
  'documents lifecycle': { usage: 'documents lifecycle <model> <id> [--locale code]', options: ['locale'], run: get(c => `${documentPath(c)}/lifecycle`, ['locale']) },
  'documents localization': { usage: 'documents localization <model> <id> [--stage draft|published]', options: ['stage'], run: get(c => `${documentPath(c)}/localization`, ['stage']) },
  'documents quality': { usage: 'documents quality <model> <id> [--locale code] [--stage draft|published]', options: ['locale', 'stage'], run: get(c => `${documentPath(c)}/quality`, ['locale', 'stage']) },
  'documents refs': { usage: 'documents refs <model> <id> --direction incoming|outgoing [--stage draft|published] [--locale code] [--page n]', options: ['direction', 'stage', 'locale', 'page'], run: get(c => `${documentPath(c)}/dependencies`, ['direction', 'stage', 'locale', 'page']) },
  'documents impact': { usage: 'documents impact <model> <id> --operation publish|publish-all|unpublish|trash|restore [--locale code] [--include-shared true|false]', options: ['operation', 'locale', 'include-shared'], run: c => request(c.target, 'GET', `${documentPath(c)}/impact${queryString(c.options, ['operation', 'locale'], { 'include-shared': 'includeShared' })}`) },
  'documents publish': {
    usage: 'documents publish <model> <id> --version n [--locale code] [--include-shared] [--impact-token t]', options: ['locale', 'version', 'include-shared', 'impact-token'],
    run: c => request(c.target, 'POST', `${documentPath(c)}/publish`, { ...optional(c.options, 'locale'), ...version(c.options), ...(c.options.get('include-shared') === true ? { includeShared: true } : {}), ...impactToken(c.options) }),
  },
  'documents publish-all': {
    usage: 'documents publish-all <model> <id> --version n [--confirm-shared] [--impact-token t]', options: ['version', 'confirm-shared', 'impact-token'],
    run: c => request(c.target, 'POST', `${documentPath(c)}/publish-all`, { ...version(c.options), ...(c.options.get('confirm-shared') === true ? { confirmShared: true } : {}), ...impactToken(c.options) }),
  },
  'documents unpublish': { usage: 'documents unpublish <model> <id> --version n [--locale code] [--impact-token t]', options: ['locale', 'version', 'impact-token'], run: c => request(c.target, 'POST', `${documentPath(c)}/unpublish`, { ...optional(c.options, 'locale'), ...version(c.options), ...impactToken(c.options) }) },
  'documents discard': { usage: 'documents discard <model> <id> --version n [--locale code] [--include-shared]', options: ['locale', 'version', 'include-shared'], run: c => request(c.target, 'POST', `${documentPath(c)}/discard-draft`, { ...optional(c.options, 'locale'), ...version(c.options), ...(c.options.get('include-shared') === true ? { includeShared: true } : {}) }) },
  'documents locales create': {
    usage: 'documents locales create <model> <id> --locale code --file variant.json [--version n]', options: ['locale', 'file', 'version'],
    async run(c) { return request(c.target, 'POST', `${documentPath(c)}/locales`, { locale: requiredOption(c.options, 'locale'), data: await readJSONInput(requiredOption(c.options, 'file')), ...optionalVersion(c.options) }) },
  },
  'documents locales delete': { usage: 'documents locales delete <model> <id> <locale> [--version n]', options: ['version'], run: c => request(c.target, 'DELETE', `${documentPath(c)}/locales/${segment(c.args[2]!)}`, optionalVersion(c.options)) },
  'documents bulk': {
    usage: 'documents bulk <preview|execute> <model> --file change.json [--token t] [--confirm-shared]', options: ['file', 'token', 'confirm-shared'],
    async run(c) {
      const [step, model] = [c.args[0], c.args[1]]
      if (step !== 'preview' && step !== 'execute') usage('documents bulk requires preview or execute.')
      if ((step === 'execute') !== c.options.has('token')) usage('Use --token only with execute, and always supply it there.')
      const body = await readJSONInput(requiredOption(c.options, 'file'))
      return request(c.target, 'POST', `${api}/models/${segment(model!)}/collection-changes/${step}`, { ...body, ...optional(c.options, 'token'), ...(c.options.get('confirm-shared') === true ? { confirmShared: true } : {}) })
    },
  },

  'singleton get': { usage: 'singleton get <model> [--locale code] [--stage draft|published]', options: ['locale', 'stage'], run: get(c => `${api}/models/${segment(c.args[0]!)}/singleton`, ['locale', 'stage']) },
  'singleton set': { usage: 'singleton set <model> --file data.json [--version n] [--locale code] [--scope shared|localized]', options: ['locale', 'file', 'version', 'scope'], run: save('PUT', c => `${api}/models/${segment(c.args[0]!)}/singleton`, true) },

  'revisions list': { usage: 'revisions list <model> <id> [--locale code] [--pagination json] [--page n] [--limit n]', options: ['locale', 'pagination', 'page', 'limit'], run: get(c => `${documentPath(c)}/revisions`, ['locale', 'pagination', 'page', 'limit']) },
  'revisions get': { usage: 'revisions get <model> <id> <revisionId>', run: get(c => `${documentPath(c)}/revisions/${segment(c.args[2]!)}`) },
  'revisions restore': { usage: 'revisions restore <model> <id> <revisionId> --version n [--locale code] [--include-shared]', options: ['locale', 'version', 'include-shared'], run: c => request(c.target, 'POST', `${documentPath(c)}/revisions/${segment(c.args[2]!)}/restore`, { ...optional(c.options, 'locale'), ...version(c.options), ...(c.options.get('include-shared') === true ? { includeShared: true } : {}) }) },

  'trash list': { usage: 'trash list [--model id] [--q text] [--pagination json] [--page n]', options: ['model', 'q', 'pagination', 'page'], run: get(() => `${api}/trash`, ['model', 'q', 'pagination', 'page']) },
  'trash move': { usage: 'trash move <model> <id> --impact-token t [--version n]', options: ['impact-token', 'version'], run: c => request(c.target, 'POST', `${documentPath(c)}/trash`, { ...impactToken(c.options, true), ...optionalVersion(c.options) }) },
  'trash restore': { usage: 'trash restore <model> <id> --trashed-at timestamp --impact-token t [--version n]', options: ['trashed-at', 'impact-token', 'version'], run: c => request(c.target, 'POST', `${documentPath(c)}/trash/restore`, { trashedAt: requiredOption(c.options, 'trashed-at'), ...impactToken(c.options, true), ...optionalVersion(c.options) }) },

  'media list': { usage: 'media list [--model a,b] [--kinds image,video] [--search text] [--sort -createdAt] [--pagination json] [--page n] [--limit n] [--from ts] [--to ts] [--min-bytes n] [--max-bytes n]', options: ['model', 'kinds', 'search', 'sort', 'pagination', 'page', 'limit', 'from', 'to', 'min-bytes', 'max-bytes'], run: c => request(c.target, 'GET', `${api}/media${queryString(c.options, ['model', 'kinds', 'search', 'sort', 'pagination', 'page', 'limit', 'from', 'to'], { 'min-bytes': 'minBytes', 'max-bytes': 'maxBytes' })}`) },
  'media get': { usage: 'media get <model> <id>', run: get(c => `${api}/media/${segment(c.args[0]!)}/${segment(c.args[1]!)}/metadata`) },
  'media usage': { usage: 'media usage <model> <id> [--page n] [--limit n]', options: ['page', 'limit'], run: get(c => `${api}/media/${segment(c.args[0]!)}/${segment(c.args[1]!)}/usage`, ['page', 'limit']) },
  'media update': { usage: 'media update <model> <id> --file data.json --expected-updated-at timestamp', options: ['file', 'expected-updated-at'], async run(c) { return request(c.target, 'PATCH', `${api}/media/${segment(c.args[0]!)}/${segment(c.args[1]!)}/metadata`, { data: await readJSONInput(requiredOption(c.options, 'file')), expectedUpdatedAt: requiredOption(c.options, 'expected-updated-at') }) } },
  'media delete': { usage: 'media delete <model> <id>', run: c => request(c.target, 'DELETE', `${api}/media/${segment(c.args[0]!)}/${segment(c.args[1]!)}`, {}) },
  'media upload': { usage: 'media upload <model> <path> [--filename name] [--content-type type] [--kind image|video|audio|file]', options: ['filename', 'content-type', 'kind'], run: uploadMedia },
  'media download': { usage: 'media download <model> <id> --out path [--force]', options: ['out', 'force'], run: downloadMedia },
}

async function main(argv: readonly string[]): Promise<void> {
  const parsed = parseArguments(argv)
  if (parsed.positionals.length === 0 || parsed.positionals[0] === 'help' || parsed.options.has('help')) {
    process.stdout.write(helpText())
    return
  }
  const match = [3, 2, 1].map(length => {
    const name = parsed.positionals.slice(0, length).join(' ')
    return { length, command: Object.hasOwn(commands, name) ? commands[name] : undefined }
  }).find(entry => entry.command)
  const command = match?.command
  const args = parsed.positionals.slice(match?.length ?? 0)
  if (!command) usage('Unknown or incomplete command. Run aonida management --help.')
  if (args.length !== [...command.usage.matchAll(/<[^>]+>/g)].length) usage(`Usage: ${command.usage}`)
  allowOptions(parsed.options, ['url', 'json', ...(command.options ?? [])])
  const target = resolveManagementTarget(typeof parsed.options.get('url') === 'string' ? parsed.options.get('url') as string : undefined)
  const result = await command.run({ target, args, options: parsed.options })
  // The MCP server owns stdout for protocol messages; it returns nothing to print.
  if (result === undefined) return
  if (parsed.options.has('json')) process.stdout.write(`${JSON.stringify(result)}\n`)
  else p.note(typeof result === 'string' ? result : JSON.stringify(result, null, 2), 'Result')
}

function parseArguments(argv: readonly string[]): ParsedArguments {
  const positionals: string[] = []
  const options = new Map<string, string | true>()
  const boolean = new Set(['json', 'help', 'all', 'clear-flag', 'include-shared', 'confirm-shared', 'force', 'overwrite', 'replace-existing', 'allow-writes', 'allow-translation'])
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (!arg.startsWith('--')) { positionals.push(arg); continue }
    const separator = arg.indexOf('=')
    const name = arg.slice(2, separator < 0 ? undefined : separator)
    if (!/^[a-z][a-z-]{0,62}$/.test(name) || options.has(name)) usage('Invalid or repeated option.')
    if (boolean.has(name)) {
      if (separator >= 0) usage(`Option --${name} does not accept a value.`)
      options.set(name, true)
      continue
    }
    const value = separator >= 0 ? arg.slice(separator + 1) : argv[++index]
    if (value === undefined || value === '' || value.startsWith('--')) usage(`Option --${name} requires a value.`)
    options.set(name, value)
  }
  return { positionals, options }
}

function allowOptions(options: ReadonlyMap<string, string | true>, allowed: readonly string[]): void {
  const accepted = new Set(allowed)
  const unknown = [...options.keys()].find(key => !accepted.has(key))
  if (unknown) usage(`Option --${unknown} is not valid for this command.`)
}

function optionString(options: ReadonlyMap<string, string | true>, name: string): string {
  const value = options.get(name)
  if (typeof value !== 'string') usage(`Option --${name} requires a value.`)
  return value
}

function requiredOption(options: ReadonlyMap<string, string | true>, name: string): string {
  if (!options.has(name)) usage(`Required option --${name} is missing.`)
  return optionString(options, name)
}

function localeInput(code: string, options: ReadonlyMap<string, string | true>, includeCode: boolean): Record<string, unknown> {
  const clearFlag = options.get('clear-flag') === true
  if (clearFlag && options.has('flag')) usage('Use only one of --flag or --clear-flag.')
  const direction = options.get('direction')
  if (direction !== undefined && direction !== 'ltr' && direction !== 'rtl') usage('--direction must be ltr or rtl.')
  return {
    ...(includeCode ? { code } : {}),
    ...(options.has('label') ? { label: optionString(options, 'label') } : {}),
    ...(direction === undefined ? {} : { direction }),
    ...(options.has('flag') ? { flag: optionString(options, 'flag') } : clearFlag ? { flag: null } : {}),
  }
}

function queryString(options: Options, names: readonly string[], renamed: Readonly<Record<string, string>> = {}): string {
  const query = new URLSearchParams()
  for (const name of names) if (options.has(name)) query.set(name, optionString(options, name))
  for (const [name, key] of Object.entries(renamed)) if (options.has(name)) query.set(key, optionString(options, name))
  if (names.includes('pagination') && (query.has('page') || query.has('limit'))) {
    if (query.has('pagination')) usage('Use --pagination alone or supply --page and --limit.')
    const pagination = Object.fromEntries(['page', 'limit'].filter(name => query.has(name)).map(name => [name, positiveInteger(query.get(name)!, name)]))
    query.delete('page')
    query.delete('limit')
    query.set('pagination', JSON.stringify(pagination))
  }
  const serialized = query.toString()
  return serialized ? `?${serialized}` : ''
}

function positiveInteger(value: string, name: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) usage(`--${name} must be a positive safe integer.`)
  return Number(value)
}


async function readJSONInput(path: string): Promise<Record<string, unknown>> {
  let source: string
  try {
    if (path === '-') {
      if (process.stdin.isTTY) usage('JSON input from stdin requires a pipe; refusing to wait on an interactive terminal.')
      const chunks: Uint8Array[] = []
      let total = 0
      for await (const chunk of process.stdin) {
        const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk
        total += bytes.byteLength
        if (total > maxInputBytes) usage('JSON input exceeds the 1 MiB request limit.')
        chunks.push(bytes)
      }
      source = new TextDecoder().decode(concat(chunks, total))
    } else {
      const file = await stat(path)
      if (!file.isFile()) usage('--file must name a regular JSON file or - for piped stdin.')
      if (file.size > maxInputBytes) usage('JSON input exceeds the 1 MiB request limit.')
      source = await readFile(path, 'utf8')
    }
  } catch (error) {
    if (error instanceof CLIError) throw error
    throw new CLIError(`Could not read JSON input: ${safeMessage(error)}`, 'INPUT_READ_FAILED', 2, 'not_started')
  }
  let value: unknown
  try { value = JSON.parse(source) } catch { usage('--file must contain valid JSON.') }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) usage('Document input must be a JSON object.')
  return value as Record<string, unknown>
}

/** With --output the artifact goes to the file and stdout stays a small JSON summary. An existing file is never replaced implicitly. */
async function emit(c: Context, value: unknown, summary: Record<string, unknown> = {}): Promise<unknown> {
  if (!c.options.has('output')) return value
  const path = optionString(c.options, 'output')
  const text = `${JSON.stringify(value, null, 2)}\n`
  try { await writeFile(path, text, { flag: c.options.get('overwrite') === true ? 'w' : 'wx' }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') usage('The output file exists. Use --overwrite to replace it.')
    throw new CLIError(`Could not write the output file: ${safeMessage(error)}`, 'OUTPUT_WRITE_FAILED', 2, 'not_applicable')
  }
  return { output: path, bytes: Buffer.byteLength(text), ...summary }
}

/** Suggestion only: nothing is saved or published. Save accepted values with documents update --scope localized. */
async function translate(c: Context, mode: 'field' | 'document' | 'missing'): Promise<unknown> {
  const body = { sourceLocale: requiredOption(c.options, 'from'), targetLocale: requiredOption(c.options, 'to'),
    ...(mode === 'field' ? { field: requiredOption(c.options, 'field') } : {}), ...(c.options.get('replace-existing') === true ? { overwrite: true } : {}) }
  const { suggestion } = await request<ManagementTranslationResponse>(c.target, 'POST', `${documentPath(c)}/translation/${mode}`, body)
  return emit(c, suggestion, { version: suggestion.version, targetExists: suggestion.targetExists, proposed: suggestion.fields.filter(item => item.status === 'proposed').map(item => item.field), skipped: suggestion.fields.filter(item => item.status === 'skipped').map(item => `${item.field}: ${item.reason}`) })
}

async function uploadMedia(c: Context): Promise<unknown> {
  const path = c.args[1]!
  let file: Awaited<ReturnType<typeof stat>>
  try { file = await stat(path) } catch (error) { throw new CLIError(`Could not read the upload file: ${safeMessage(error)}`, 'INPUT_READ_FAILED', 2, 'not_started') }
  if (!file.isFile()) usage('The upload path must name a regular file.')
  if (file.size === 0 || file.size > maxUploadBytes) usage('The upload must be between 1 byte and 100 MiB.')
  const filename = c.options.has('filename') ? optionString(c.options, 'filename') : path.split(/[\\/]/).pop()!
  const query = new URLSearchParams({ filename, ...(c.options.has('kind') ? { kind: optionString(c.options, 'kind') } : {}) })
  const blob = await openAsBlob(path, c.options.has('content-type') ? { type: optionString(c.options, 'content-type') } : {})
  return exchange(c.target, 'POST', `${api}/media/${segment(c.args[0]!)}/upload?${query}`, {}, { body: blob, contentType: blob.type || 'application/octet-stream', timeoutMs: transferTimeoutMs })
}

async function downloadMedia(c: Context): Promise<unknown> {
  const out = requiredOption(c.options, 'out')
  const force = c.options.get('force') === true
  if (!force && await stat(out).then(() => true, () => false)) usage('The output file exists. Use --force to replace it.')
  const response = await exchange(c.target, 'GET', `${api}/media/${segment(c.args[0]!)}/${segment(c.args[1]!)}/file?download=1`, {}, { binary: true, timeoutMs: transferTimeoutMs }) as Response
  const declared = response.headers.get('content-length')
  const length = declared && /^[0-9]+$/.test(declared) ? Number(declared) : NaN
  if (!response.body || !Number.isSafeInteger(length) || length > maxDownloadBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new CLIError('The file has no safe declared size or exceeds the 1 GiB download limit.', 'INVALID_RESPONSE', 3, 'not_applicable', response.status)
  }
  // Only remove files in a private directory created for this transfer.
  let directory: string | undefined
  let received = 0
  try {
    directory = await mkdtemp(join(dirname(out), '.aonida-download-'))
    const partial = join(directory, 'content')
    await pipeline(Readable.fromWeb(response.body as never), async function* (source: AsyncIterable<Uint8Array>) {
      for await (const chunk of source) {
        received += chunk.byteLength
        if (received > length) throw new Error('response is longer than declared')
        yield chunk
      }
    }, createWriteStream(partial, { flags: 'wx' }))
    if (received !== length) throw new Error('response ended early')
    // The initial stat is only a fast rejection. Publish without replacing a concurrent writer.
    if (force) await rename(partial, out)
    else await link(partial, out)
  } catch (error) {
    await response.body.cancel().catch(() => undefined)
    if (!force && error instanceof Error && 'code' in error && error.code === 'EEXIST') usage('The output file exists. Use --force to replace it.')
    throw new CLIError(`The download failed: ${safeMessage(error)}`, 'TRANSPORT_ERROR', 3, 'not_applicable')
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true })
  }
  return { file: out, bytes: received, contentType: response.headers.get('content-type') }
}


export function managementCommandMetadata() {
  return {
    commands: Object.entries(commands).map(([name, command]) => ({
      name,
      usage: command.usage,
      arguments: [...command.usage.matchAll(/<([^>]+)>/g)].map(match => ({
        name: match[1], type: 'string', required: true,
      })),
      options: [...(command.options ?? [])],
      json: 'supported',
      outputFormat: 'management-api-contract',
      effects: { classification: 'unclassified', applicationConfig: 'none', database: 'unknown', externalCalls: 'server', longRunning: name === 'mcp', backgroundWork: name === 'mcp' },
      documentation: 'aonida management --help',
    })),
  }
}

function helpText(): string {
  return `aonida. local development CLI\n\n` +
    `Usage: bun run aonida <command> --url http://127.0.0.1:4173 [--json]\n` +
    `Target may instead come from AONIDA_URL. The local client accepts an explicit loopback development origin.\n\n` +
    `Commands:\n${Object.values(commands).map(command => `  ${command.usage}`).join('\n')}\n\n` +
    `Updates to publishing-enabled documents and all publication, revision and Trash operations require an expected document version. Conflicts are returned without retry.\n` +
    `Trash and restore need the impact token printed by 'documents impact'. Permanent deletion is not available.\n` +
    `Input files are JSON objects of at most 1 MiB, or - for piped stdin. Uploads stream a file of at most 100 MiB; downloads stream to --out.\n` +
    `Authentication: set AONIDA_API_KEY (environment only, never an argument) to a Secret Key issued in the Dashboard under Account > API Keys. What the CLI may do is decided by that key; 401 means missing, invalid, expired or revoked, 403 means not permitted.\n` +
    `MCP: 'mcp' serves a local stdio MCP server for the fixed --url target. It is read-only unless --allow-writes (state-changing tools) or --allow-translation (provider-backed translation) is passed; the Management API still enforces its own switches. Stdout carries protocol messages only. Binary media transfer stays in this CLI.\n` +
    `Operations: 'diagnostics' reports bounded evidence (database, schema, migrations when a manifest is supplied, Outbox queue); 'outbox retry' requeues one terminal delivery with a fresh attempt budget and may deliver it again.\n` +
    `Translation: 'translation field|document|missing' sends editorial text to the configured provider (it may incur cost), returns a suggestion and saves nothing; existing target content is kept unless --replace-existing. Save accepted values with 'documents update --scope localized --locale <target> --version <suggestion.version>'.\n` +
    `Configuration: 'config export' writes the portable runtime configuration; 'config plan' compares a configuration file with the target and writes a project-specific plan (read-only); 'config apply' applies a reviewed plan atomically. A changed target rejects the plan (replan). Locales are never deleted. --output refuses to replace a file without --overwrite.\n` +
    `A transport failure during a mutation reports outcome=unknown; inspect state before retrying.\n` +
    `Exit codes: 0 success, 1 request rejected, 2 invalid command/input, 3 transport/server/unknown outcome.\n`
}

export async function runManagementCLI(argv: readonly string[]): Promise<number> {
  try {
    await main(argv)
    return 0
  } catch (error) {
    const failure = error instanceof CLIError ? error : new CLIError('The command could not be completed.', 'CLI_FAILURE', 3, 'not_started')
    const errorResult = { error: {
      code: failure.code,
      message: failure.message,
      outcome: failure.outcome,
      ...(failure.details === undefined ? {} : { details: failure.details }),
      ...(failure.status === undefined ? {} : { status: failure.status }),
    } }
    if (argv.includes('--json')) process.stdout.write(`${JSON.stringify(errorResult)}\n`)
    else {
      p.log.error(`${failure.code}: ${failure.message}`)
      p.log.message(`Outcome: ${failure.outcome}${failure.status === undefined ? '' : ` (HTTP ${failure.status})`}`)
    }
    return failure.exitCode
  }
}
