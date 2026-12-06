import { createWriteStream } from 'node:fs'
import { openAsBlob } from 'node:fs'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import process from 'node:process'
import type {
  ManagementConfigurationApplyResponse,
  ManagementConfigurationPlanResponse,
  ManagementConfigurationResponse,
  ManagementModelLocalePolicyResponse,
  ManagementTranslationResponse,
} from '@klnap/cms'

const api = '/api/admin/management/v1'
const maxInputBytes = 1_048_576
const maxResponseBytes = 16 * 1_048_576
const requestTimeoutMs = 15_000
const translationTimeoutMs = 5 * 60_000
const transferTimeoutMs = 10 * 60_000
const maxUploadBytes = 100 * 1_048_576
const maxDownloadBytes = 1024 * 1_048_576

class CLIError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly exitCode: number,
    readonly outcome: 'not_started' | 'rejected' | 'unknown' | 'not_applicable',
    readonly status?: number,
    readonly details?: unknown,
  ) { super(message) }
}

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
  'status': { usage: 'status', run: get(() => `${api}/project`) },
  'diagnostics': { usage: 'diagnostics', run: get(() => `${api}/diagnostics`) },
  'openapi': { usage: 'openapi', run: get(() => `${api}/openapi.json`) },
  'config export': { usage: 'config export [--output cms.json] [--overwrite]', options: ['output', 'overwrite'], async run(c) { return emit(c, (await request<ManagementConfigurationResponse>(c.target, 'GET', `${api}/configuration`)).configuration) } },
  'config plan': {
    usage: 'config plan --file cms.json [--output plan.json] [--overwrite]', options: ['file', 'output', 'overwrite'],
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

  'documents list': { usage: 'documents list <model> [--locale code] [--stage draft|published] [--page n] [--limit n] [--fields a,b] [--where json] [--sort -field,field]', options: ['locale', 'stage', 'page', 'limit', 'fields', 'where', 'sort'], run: get(c => `${api}/models/${segment(c.args[0]!)}/documents`, ['locale', 'stage', 'page', 'limit', 'fields', 'where', 'sort']) },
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

  'revisions list': { usage: 'revisions list <model> <id> [--locale code] [--page n] [--limit n]', options: ['locale', 'page', 'limit'], run: get(c => `${documentPath(c)}/revisions`, ['locale', 'page', 'limit']) },
  'revisions get': { usage: 'revisions get <model> <id> <revisionId>', run: get(c => `${documentPath(c)}/revisions/${segment(c.args[2]!)}`) },
  'revisions restore': { usage: 'revisions restore <model> <id> <revisionId> --version n [--locale code] [--include-shared]', options: ['locale', 'version', 'include-shared'], run: c => request(c.target, 'POST', `${documentPath(c)}/revisions/${segment(c.args[2]!)}/restore`, { ...optional(c.options, 'locale'), ...version(c.options), ...(c.options.get('include-shared') === true ? { includeShared: true } : {}) }) },

  'trash list': { usage: 'trash list [--model id] [--q text] [--page n]', options: ['model', 'q', 'page'], run: get(() => `${api}/trash`, ['model', 'q', 'page']) },
  'trash move': { usage: 'trash move <model> <id> --impact-token t [--version n]', options: ['impact-token', 'version'], run: c => request(c.target, 'POST', `${documentPath(c)}/trash`, { ...impactToken(c.options, true), ...optionalVersion(c.options) }) },
  'trash restore': { usage: 'trash restore <model> <id> --trashed-at timestamp --impact-token t [--version n]', options: ['trashed-at', 'impact-token', 'version'], run: c => request(c.target, 'POST', `${documentPath(c)}/trash/restore`, { trashedAt: requiredOption(c.options, 'trashed-at'), ...impactToken(c.options, true), ...optionalVersion(c.options) }) },

  'media list': { usage: 'media list [--models a,b] [--kinds image,video] [--search text] [--sort -createdAt] [--page n] [--limit n] [--from ts] [--to ts] [--min-bytes n] [--max-bytes n]', options: ['models', 'kinds', 'search', 'sort', 'page', 'limit', 'from', 'to', 'min-bytes', 'max-bytes'], run: c => request(c.target, 'GET', `${api}/media${queryString(c.options, ['models', 'kinds', 'search', 'sort', 'page', 'limit', 'from', 'to'], { 'min-bytes': 'minBytes', 'max-bytes': 'maxBytes' })}`) },
  'media get': { usage: 'media get <model> <id>', run: get(c => `${api}/media/${segment(c.args[0]!)}/${segment(c.args[1]!)}/metadata`) },
  'media usage': { usage: 'media usage <model> <id> [--page n] [--limit n]', options: ['page', 'limit'], run: get(c => `${api}/media/${segment(c.args[0]!)}/${segment(c.args[1]!)}/usage`, ['page', 'limit']) },
  'media update': { usage: 'media update <model> <id> --file data.json --expected-updated-at timestamp', options: ['file', 'expected-updated-at'], async run(c) { return request(c.target, 'PATCH', `${api}/media/${segment(c.args[0]!)}/${segment(c.args[1]!)}/metadata`, { data: await readJSONInput(requiredOption(c.options, 'file')), expectedUpdatedAt: requiredOption(c.options, 'expected-updated-at') }) } },
  'media delete': { usage: 'media delete <model> <id>', run: c => request(c.target, 'DELETE', `${api}/media/${segment(c.args[0]!)}/${segment(c.args[1]!)}`, {}) },
  'media upload': { usage: 'media upload <model> <path> [--filename name] [--content-type type] [--kind image|video|audio|file]', options: ['filename', 'content-type', 'kind'], run: uploadMedia },
  'media download': { usage: 'media download <model> <id> --out path [--force]', options: ['out', 'force'], run: downloadMedia },
}

async function main(): Promise<void> {
  const parsed = parseArguments(process.argv.slice(2))
  if (parsed.positionals.length === 0 || parsed.positionals[0] === 'help' || parsed.options.has('help')) {
    process.stdout.write(helpText())
    return
  }
  const target = resolveTarget(parsed.options.get('url'))
  const match = [3, 2, 1].map(length => ({ length, command: commands[parsed.positionals.slice(0, length).join(' ')] })).find(entry => entry.command)
  const command = match?.command
  const args = parsed.positionals.slice(match?.length ?? 0)
  if (!command) usage(`Unknown or incomplete command: ${parsed.positionals.join(' ')}`)
  if (args.length !== [...command.usage.matchAll(/<[^>]+>/g)].length) usage(`Usage: ${command.usage}`)
  allowOptions(parsed.options, ['url', 'json', ...(command.options ?? [])])
  const result = await command.run({ target, args, options: parsed.options })
  process.stdout.write(`${JSON.stringify(result, null, parsed.options.has('json') ? undefined : 2)}\n`)
}

function parseArguments(argv: readonly string[]): ParsedArguments {
  const positionals: string[] = []
  const options = new Map<string, string | true>()
  const boolean = new Set(['json', 'help', 'all', 'clear-flag', 'include-shared', 'confirm-shared', 'force', 'overwrite', 'replace-existing'])
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (!arg.startsWith('--')) { positionals.push(arg); continue }
    const separator = arg.indexOf('=')
    const name = arg.slice(2, separator < 0 ? undefined : separator)
    if (!name || options.has(name)) usage(`Invalid or repeated option --${name}.`)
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

function resolveTarget(option: string | true | undefined): URL {
  const value = typeof option === 'string' ? option : process.env.TBD_CMS_URL
  if (!value) usage('Choose an explicit local target with --url http://127.0.0.1:4173 or set TBD_CMS_URL.')
  let target: URL
  try { target = new URL(value) } catch { usage('--url must be an absolute URL.') }
  if (target!.protocol !== 'http:' || target!.hostname !== '127.0.0.1' || target!.username || target!.password ||
      target!.pathname !== '/' || target!.search || target!.hash || !target!.port) {
    usage('The development CLI only accepts an explicit http://127.0.0.1:<port> Playground origin without credentials or a path.')
  }
  const port = Number(target!.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) usage('--url must contain a valid TCP port.')
  return target!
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
  const serialized = query.toString()
  return serialized ? `?${serialized}` : ''
}

function positiveInteger(value: string, name: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) usage(`--${name} must be a positive safe integer.`)
  return Number(value)
}

function segment(value: string): string { return encodeURIComponent(value) }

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

function concat(chunks: readonly Uint8Array[], length: number): Uint8Array {
  const output = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength }
  return output
}

interface Transfer { readonly body?: Blob; readonly contentType?: string; readonly timeoutMs?: number; readonly binary?: boolean }

async function request<T = unknown>(target: URL, method: string, path: string, body?: unknown): Promise<T> {
  return exchange(target, method, path, body === undefined ? {} : { body: JSON.stringify(body) }, path.includes('/translation/') ? { timeoutMs: translationTimeoutMs } : {}) as Promise<T>
}

/** One bounded HTTP exchange. A mutation whose outcome cannot be read is reported as unknown and never retried. */
async function exchange(target: URL, method: string, path: string, payload: { readonly body?: string }, transfer: Transfer): Promise<unknown> {
  const sendsOrigin = method !== 'GET' && method !== 'HEAD'
  // Planning is a POST only to carry its body; it persists nothing, so a lost response is not an unknown mutation.
  const mutating = sendsOrigin && !path.endsWith('/configuration/plan')
  // A lost translation response may still have been billed, so it is reported like an unknown mutation and never retried.
  const body = transfer.body ?? payload.body
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), transfer.timeoutMs ?? requestTimeoutMs)
  timer.unref()
  let response: Response
  try {
    response = await fetch(new URL(path, target), {
      method,
      headers: {
        accept: transfer.binary ? '*/*' : 'application/json',
        ...(transfer.body ? { 'content-type': transfer.contentType ?? 'application/octet-stream' } : payload.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(sendsOrigin ? { origin: target.origin } : {}),
      },
      ...(body === undefined ? {} : { body }),
      signal: controller.signal,
      redirect: 'error',
    })
  } catch (error) {
    clearTimeout(timer)
    throw new CLIError(`Could not complete the request: ${safeMessage(error)}`, 'TRANSPORT_ERROR', 3,
      mutating ? 'unknown' : 'not_applicable')
  }
  // A successful binary download is streamed by the caller under the transfer timeout.
  if (transfer.binary && response.ok) return response

  let text: string
  try { text = await readBounded(response) }
  catch (error) {
    clearTimeout(timer)
    throw new CLIError(`The response could not be read safely: ${safeMessage(error)}`, 'INVALID_RESPONSE', 3,
      mutating ? 'unknown' : 'not_applicable', response.status)
  }
  clearTimeout(timer)
  let payloadValue: unknown
  try { payloadValue = text.length ? JSON.parse(text) : null }
  catch { throw new CLIError(`The server returned a non-JSON response (HTTP ${response.status}).`, 'INVALID_RESPONSE', 3,
    mutating ? 'unknown' : 'not_applicable', response.status) }
  if (!response.ok) {
    const envelope = typeof payloadValue === 'object' && payloadValue !== null && !Array.isArray(payloadValue) ? (payloadValue as Record<string, unknown>).error : undefined
    const failure = typeof envelope === 'object' && envelope !== null && !Array.isArray(envelope) ? envelope as Record<string, unknown> : {}
    const status = response.status
    throw new CLIError(typeof failure.message === 'string' ? failure.message : `The server rejected the request (HTTP ${status}).`,
      typeof failure.code === 'string' ? failure.code : 'HTTP_ERROR', status >= 500 ? 3 : 1,
      mutating ? (status >= 500 ? 'unknown' : 'rejected') : 'not_applicable', status, failure)
  }
  return payloadValue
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
  const length = Number(response.headers.get('content-length') ?? NaN)
  if (!response.body || !Number.isSafeInteger(length) || length > maxDownloadBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new CLIError('The file has no safe declared size or exceeds the 1 GiB download limit.', 'INVALID_RESPONSE', 3, 'not_applicable', response.status)
  }
  // Write to a sibling temporary file so an interrupted transfer never leaves a truncated target.
  const partial = `${out}.part`
  let received = 0
  try {
    await pipeline(Readable.fromWeb(response.body as never), async function* (source: AsyncIterable<Uint8Array>) {
      for await (const chunk of source) {
        received += chunk.byteLength
        if (received > length) throw new Error('response is longer than declared')
        yield chunk
      }
    }, createWriteStream(partial, { flags: 'wx' }))
    if (received !== length) throw new Error('response ended early')
    await rename(partial, out)
  } catch (error) {
    await rm(partial, { force: true })
    throw new CLIError(`The download failed: ${safeMessage(error)}`, 'TRANSPORT_ERROR', 3, 'not_applicable')
  }
  return { file: out, bytes: received, contentType: response.headers.get('content-type') }
}

async function readBounded(response: Response): Promise<string> {
  const length = response.headers.get('content-length')
  if (length && /^\d+$/.test(length) && Number(length) > maxResponseBytes) throw new Error('response exceeds the 16 MiB limit')
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxResponseBytes) {
        await reader.cancel()
        throw new Error('response exceeds the 16 MiB limit')
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  return new TextDecoder('utf-8', { fatal: true }).decode(concat(chunks, total))
}

function safeMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'network or filesystem failure'
  return error.name === 'AbortError' ? 'request timed out' : error.message.slice(0, 300)
}

function usage(message: string): never {
  throw new CLIError(message, 'INVALID_ARGUMENTS', 2, 'not_started')
}

function helpText(): string {
  return `TBD CMS local development CLI\n\n` +
    `Usage: bun run --filter @klnap/cms-playground tbd -- <command> --url http://127.0.0.1:4173 [--json]\n` +
    `Target may instead come from TBD_CMS_URL. Only a loopback Playground origin is accepted.\n\n` +
    `Commands:\n${Object.values(commands).map(command => `  ${command.usage}`).join('\n')}\n\n` +
    `Updates to publishing-enabled documents and all publication, revision and Trash operations require an expected document version. Conflicts are returned without retry.\n` +
    `Trash and restore need the impact token printed by 'documents impact'. Permanent deletion is not available.\n` +
    `Input files are JSON objects of at most 1 MiB, or - for piped stdin. Uploads stream a file of at most 100 MiB; downloads stream to --out.\n` +
    `Translation: 'translation field|document|missing' sends editorial text to the configured provider (it may incur cost), returns a suggestion and saves nothing; existing target content is kept unless --replace-existing. Save accepted values with 'documents update --scope localized --locale <target> --version <suggestion.version>'.\n` +
    `Configuration: 'config export' writes the portable runtime configuration; 'config plan' compares a configuration file with the target and writes a project-specific plan (read-only); 'config apply' applies a reviewed plan atomically. A changed target rejects the plan (replan). Locales are never deleted. --output refuses to replace a file without --overwrite.\n` +
    `A transport failure during a mutation reports outcome=unknown; inspect state before retrying.\n` +
    `The Playground is local development infrastructure, not an authenticated production Management API.\n` +
    `Exit codes: 0 success, 1 request rejected, 2 invalid command/input, 3 transport/server/unknown outcome.\n`
}

try { await main() }
catch (error) {
  const failure = error instanceof CLIError ? error : new CLIError('The command could not be completed.', 'CLI_FAILURE', 3, 'not_started')
  process.stderr.write(`${JSON.stringify({ error: {
    code: failure.code,
    message: failure.message,
    outcome: failure.outcome,
    ...(failure.status === undefined ? {} : { status: failure.status }),
    ...(failure.details === undefined ? {} : { details: failure.details }),
  } })}\n`)
  process.exitCode = failure.exitCode
}
