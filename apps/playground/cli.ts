import { readFile, stat } from 'node:fs/promises'
import process from 'node:process'
import type {
  ManagementDocumentListResponse,
  ManagementDocumentMutationResponse,
  ManagementDocumentResponse,
  ManagementLocaleResponse,
  ManagementLocalesResponse,
  ManagementModelListResponse,
  ManagementModelLocalePolicyResponse,
  ManagementModelResponse,
  ManagementProjectResponse,
} from '@klnap/cms'

const api = '/api/admin/management/v1'
const maxInputBytes = 1_048_576
const maxResponseBytes = 16 * 1_048_576
const requestTimeoutMs = 15_000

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

async function main(): Promise<void> {
  const parsed = parseArguments(process.argv.slice(2))
  if (parsed.positionals.length === 0 || parsed.positionals[0] === 'help' || parsed.options.has('help')) {
    process.stdout.write(helpText)
    return
  }
  const target = resolveTarget(parsed.options.get('url'))
  const [group, action, ...args] = parsed.positionals
  let result: unknown

  if (group === 'status' && action === undefined) {
    allowOptions(parsed.options, ['url', 'json'])
    result = await request<ManagementProjectResponse>(target, 'GET', `${api}/project`)
  } else if (group === 'models' && action === 'list' && args.length === 0) {
    allowOptions(parsed.options, ['url', 'json'])
    result = await request<ManagementModelListResponse>(target, 'GET', `${api}/models`)
  } else if (group === 'models' && action === 'inspect' && args.length === 1) {
    allowOptions(parsed.options, ['url', 'json'])
    result = await request<ManagementModelResponse>(target, 'GET', `${api}/models/${segment(args[0]!)}`)
  } else if (group === 'models' && action === 'locales' && args.length === 2 && args[0] === 'get') {
    allowOptions(parsed.options, ['url', 'json'])
    result = await request<ManagementModelLocalePolicyResponse>(target, 'GET', `${api}/models/${segment(args[1]!)}/locales`)
  } else if (group === 'models' && action === 'locales' && args.length === 2 && args[0] === 'set') {
    allowOptions(parsed.options, ['url', 'json', 'all', 'locales'])
    const all = parsed.options.get('all') === true
    const selected = parsed.options.get('locales')
    if (all === (selected !== undefined)) usage('Use exactly one of --all or --locales pl,en.')
    const policy = all ? { mode: 'all' } : { mode: 'selected', locales: String(selected).split(',').map(value => value.trim()) }
    if ('locales' in policy && policy.locales.some(locale => !locale)) usage('--locales must contain non-empty comma-separated locale codes.')
    const model = segment(args[1]!)
    const current = await request<ManagementModelLocalePolicyResponse>(target, 'GET', `${api}/models/${model}/locales`)
    if (!current.policy) throw new CLIError('The model policy response omitted its current policy.', 'INVALID_RESPONSE', 3, 'not_applicable')
    result = await request<ManagementModelLocalePolicyResponse>(target, 'PUT', `${api}/models/${model}/locales`, { policy, expectedPolicy: current.policy })
  } else if (group === 'locales' && action === 'list' && args.length === 0) {
    allowOptions(parsed.options, ['url', 'json'])
    result = await request<ManagementLocalesResponse>(target, 'GET', `${api}/locales`)
  } else if (group === 'locales' && action === 'get' && args.length === 1) {
    allowOptions(parsed.options, ['url', 'json'])
    result = await request<ManagementLocaleResponse>(target, 'GET', `${api}/locales/${segment(args[0]!)}`)
  } else if (group === 'locales' && action === 'add' && args.length === 1) {
    allowOptions(parsed.options, ['url', 'json', 'label', 'direction', 'flag'])
    result = await request(target, 'POST', `${api}/locales`, localeInput(args[0]!, parsed.options, true))
  } else if (group === 'locales' && action === 'update' && args.length === 1) {
    allowOptions(parsed.options, ['url', 'json', 'label', 'direction', 'flag', 'clear-flag'])
    const input = localeInput(args[0]!, parsed.options, false)
    delete input.code
    if (Object.keys(input).length === 0) usage('Provide at least one metadata change for locales update.')
    result = await request(target, 'PUT', `${api}/locales/${segment(args[0]!)}`, input)
  } else if (group === 'locales' && action === 'set-default' && args.length === 1) {
    allowOptions(parsed.options, ['url', 'json'])
    result = await request(target, 'PUT', `${api}/default-locale`, { code: args[0] })
  } else if (group === 'locales' && action === 'delete' && args.length === 1) {
    allowOptions(parsed.options, ['url', 'json'])
    result = await request(target, 'DELETE', `${api}/locales/${segment(args[0]!)}`, {})
  } else if (group === 'documents' && action === 'list' && args.length === 1) {
    allowOptions(parsed.options, ['url', 'json', 'locale', 'stage', 'page', 'limit', 'fields'])
    const query = queryString(parsed.options, ['locale', 'stage', 'page', 'limit', 'fields'])
    result = await request<ManagementDocumentListResponse>(target, 'GET', `${api}/models/${segment(args[0]!)}/documents${query}`)
  } else if (group === 'documents' && action === 'get' && args.length === 2) {
    allowOptions(parsed.options, ['url', 'json', 'locale', 'stage'])
    const query = queryString(parsed.options, ['locale', 'stage'])
    result = await request<ManagementDocumentResponse>(target, 'GET', `${api}/models/${segment(args[0]!)}/documents/${segment(args[1]!)}${query}`)
  } else if (group === 'documents' && action === 'create' && args.length === 1) {
    allowOptions(parsed.options, ['url', 'json', 'locale', 'file'])
    const data = await readJSONInput(requiredOption(parsed.options, 'file'))
    result = await request<ManagementDocumentMutationResponse>(target, 'POST', `${api}/models/${segment(args[0]!)}/documents`, {
      ...(parsed.options.has('locale') ? { locale: optionString(parsed.options, 'locale') } : {}), data,
    })
  } else if (group === 'documents' && action === 'update' && args.length === 2) {
    allowOptions(parsed.options, ['url', 'json', 'locale', 'file', 'version', 'scope'])
    const data = await readJSONInput(requiredOption(parsed.options, 'file'))
    const scope = parsed.options.has('scope') ? optionString(parsed.options, 'scope') : undefined
    if (scope !== undefined && scope !== 'shared' && scope !== 'localized') usage('--scope must be shared or localized.')
    if (scope === 'shared' && parsed.options.has('locale')) usage('--scope shared cannot be combined with --locale.')
    if (scope === 'localized' && !parsed.options.has('locale')) usage('--scope localized requires --locale.')
    result = await request<ManagementDocumentMutationResponse>(target, 'PATCH', `${api}/models/${segment(args[0]!)}/documents/${segment(args[1]!)}`, {
      ...(parsed.options.has('locale') ? { locale: optionString(parsed.options, 'locale') } : {}),
      data,
      ...(scope === undefined ? {} : { scope }),
      ...(parsed.options.has('version') ? { expectedVersion: positiveInteger(optionString(parsed.options, 'version'), 'version') } : {}),
    })
  } else if (group === 'documents' && (action === 'publish' || action === 'unpublish') && args.length === 2) {
    allowOptions(parsed.options, ['url', 'json', 'locale', 'version', ...(action === 'publish' ? ['include-shared'] : [])])
    const resultBody = {
      ...(parsed.options.has('locale') ? { locale: optionString(parsed.options, 'locale') } : {}),
      expectedVersion: positiveInteger(requiredOption(parsed.options, 'version'), 'version'),
      ...(parsed.options.get('include-shared') === true ? { includeShared: true } : {}),
    }
    result = await request<ManagementDocumentMutationResponse>(target, 'POST', `${api}/models/${segment(args[0]!)}/documents/${segment(args[1]!)}/${action}`, resultBody)
  } else {
    usage(`Unknown or incomplete command: ${parsed.positionals.join(' ')}`)
  }

  const json = parsed.options.has('json')
  process.stdout.write(`${JSON.stringify(result, null, json ? undefined : 2)}\n`)
}

function parseArguments(argv: readonly string[]): ParsedArguments {
  const positionals: string[] = []
  const options = new Map<string, string | true>()
  const boolean = new Set(['json', 'help', 'all', 'clear-flag', 'include-shared'])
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

function queryString(options: ReadonlyMap<string, string | true>, names: readonly string[]): string {
  const query = new URLSearchParams()
  for (const name of names) if (options.has(name)) query.set(name, optionString(options, name))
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

async function request<T = unknown>(target: URL, method: string, path: string, body?: unknown): Promise<T> {
  const mutating = method !== 'GET' && method !== 'HEAD'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs)
  let response: Response
  try {
    response = await fetch(new URL(path, target), {
      method,
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(mutating ? { origin: target.origin } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
      redirect: 'error',
    })
  } catch (error) {
    clearTimeout(timer)
    throw new CLIError(`Could not complete the request: ${safeMessage(error)}`, 'TRANSPORT_ERROR', 3,
      mutating ? 'unknown' : 'not_applicable')
  }

  let text: string
  try { text = await readBounded(response) }
  catch (error) {
    clearTimeout(timer)
    throw new CLIError(`The response could not be read safely: ${safeMessage(error)}`, 'INVALID_RESPONSE', 3,
      mutating ? 'unknown' : 'not_applicable', response.status)
  }
  clearTimeout(timer)
  let payload: unknown
  try { payload = text.length ? JSON.parse(text) : null }
  catch { throw new CLIError(`The server returned a non-JSON response (HTTP ${response.status}).`, 'INVALID_RESPONSE', 3,
    mutating ? 'unknown' : 'not_applicable', response.status) }
  if (!response.ok) {
    const envelope = typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? (payload as Record<string, unknown>).error : undefined
    const failure = typeof envelope === 'object' && envelope !== null && !Array.isArray(envelope) ? envelope as Record<string, unknown> : {}
    const status = response.status
    throw new CLIError(typeof failure.message === 'string' ? failure.message : `The server rejected the request (HTTP ${status}).`,
      typeof failure.code === 'string' ? failure.code : 'HTTP_ERROR', status >= 500 ? 3 : 1,
      mutating ? (status >= 500 ? 'unknown' : 'rejected') : 'not_applicable', status, failure)
  }
  return payload as T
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

const helpText = `TBD CMS local development CLI\n\n` +
  `Usage: bun run --filter @klnap/cms-playground tbd -- <command> --url http://127.0.0.1:4173 [--json]\n` +
  `Target may instead come from TBD_CMS_URL. Only a loopback Playground origin is accepted.\n\n` +
  `Commands:\n` +
  `  status\n` +
  `  models list\n` +
  `  models inspect <model>\n` +
  `  models locales get <model>\n` +
  `  models locales set <model> (--all | --locales pl,en)\n` +
  `  locales list\n` +
  `  locales get <code>\n` +
  `  locales add <code> [--label text] [--direction ltr|rtl] [--flag US]\n` +
  `  locales update <code> [--label text] [--direction ltr|rtl] [--flag US|--clear-flag]\n` +
  `  locales set-default <code>\n` +
  `  locales delete <code>\n` +
  `  documents list <model> [--locale code] [--stage draft|published] [--page n] [--limit n] [--fields title,slug]\n` +
  `  documents get <model> <id> [--locale code] [--stage draft|published]\n` +
  `  documents create <model> --file document.json [--locale code]\n` +
  `  documents update <model> <id> --file patch.json [--version n] [--locale code] [--scope shared|localized]\n` +
  `  documents publish <model> <id> --version n [--locale code] [--include-shared]\n` +
  `  documents unpublish <model> <id> --version n [--locale code]\n\n` +
  `Updates to publishing-enabled documents and all publication operations require an expected document version. Conflicts are returned without retry.\n` +
  `A transport failure during a mutation reports outcome=unknown; inspect state before retrying.\n` +
  `The Playground is local development infrastructure, not an authenticated production Management API.\n` +
  `Exit codes: 0 success, 1 request rejected, 2 invalid command/input, 3 transport/server/unknown outcome.\n`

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
