import { ContentError, createContentQueryPlan } from '@aonida/modules/content'
import type { CompiledSchema } from '../models/schema.js'

const maxInputBytes = 64 * 1024
const remediation: Readonly<Record<string, string>> = {
  UNKNOWN_MODEL: 'Choose a model exposed by the configured public Content API.',
  INVALID_SELECTION: 'Select public fields and use supported nested projection directives.',
  INVALID_FILTER: 'Use a public filterable field and an operator supported by that field.',
  INVALID_SORT: 'Use a public sortable field, optionally grouped with dots and suffixed by :nulls-first or :nulls-last.',
  INVALID_PAGINATION: 'Use a supported page or cursor shape with limits within the Content query bounds.',
  QUERY_LIMIT: 'Reduce the request size, projection depth, filter depth or relationship expansion.',
  INVALID_LOCALE: 'Use a canonical locale supported by the configured model.',
  MODEL_LOCALE_UNAVAILABLE: 'Choose a locale registered for the configured model.',
  MODEL_LOCALE_REQUIRED: 'Provide an explicit locale available to the configured model.',
  INVALID_REQUEST: 'Check the find operation fields against the public Content query contract.',
}

type QueryInput =
  | { readonly input: Buffer }
  | { readonly report: Record<string, unknown>; readonly exitCode: 2 }

export async function readQueryCheckInput(
  stream: AsyncIterable<Uint8Array | string>,
  interactive: boolean,
): Promise<QueryInput> {
  if (interactive) return inputFailure('QUERY_INPUT_REQUIRED', 'Pipe one Content query JSON object to query:check --json.')
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of stream) {
    const data = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk)
    bytes += data.byteLength
    if (bytes > maxInputBytes) return inputFailure('QUERY_INPUT_TOO_LARGE', 'Pipe one Content query JSON object no larger than 64 KiB.')
    chunks.push(data)
  }
  return { input: Buffer.concat(chunks, bytes) }
}

function inputFailure(code: string, next: string): QueryInput {
  return { report: { status: 'invalid', phase: 'input', code, path: 'input', remediation: next }, exitCode: 2 }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkContentQuery(schema: CompiledSchema, bytes: Buffer): {
  readonly report: Record<string, unknown>
  readonly exitCode: 0 | 1 | 2
} {
  let raw: unknown
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch {
    return { report: { status: 'invalid', phase: 'input', code: 'INVALID_QUERY_JSON', path: 'input',
      remediation: 'Provide one valid UTF-8 JSON object describing a Content query.' }, exitCode: 2 }
  }

  let name: string | undefined
  let input = raw
  if (isRecord(raw) && !Object.hasOwn(raw, 'model') && isRecord(raw.query)) {
    if (Object.keys(raw).some(key => key !== 'query' && key !== 'name') ||
        raw.name !== undefined && (typeof raw.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(raw.name))) {
      return { report: { status: 'invalid', phase: 'input', code: 'INVALID_QUERY_ENVELOPE', path: 'input',
        remediation: 'Use only optional name and query fields in a named query envelope.' }, exitCode: 2 }
    }
    name = typeof raw.name === 'string' ? raw.name : undefined
    input = raw.query
  }
  const named = name ? { name } : {}
  if (!isRecord(input)) {
    return { report: { status: 'invalid', phase: 'input', code: 'INVALID_QUERY_SHAPE', path: 'input', ...named,
      remediation: 'Provide one Content query JSON object.' }, exitCode: 2 }
  }
  if (Object.hasOwn(input, 'queries') || input.operation !== undefined && input.operation !== 'find') {
    return { report: { status: 'unsupported', phase: 'validation', code: 'UNSUPPORTED_QUERY_KIND',
      path: Object.hasOwn(input, 'queries') ? 'queries' : 'operation', ...named,
      remediation: 'query:check currently validates one find query with selection, filtering, sorting and pagination.' }, exitCode: 1 }
  }
  if (!schema.models.some(model => model.contentPublic)) {
    return { report: { status: 'unavailable', phase: 'prerequisite', code: 'PUBLIC_CONTENT_NOT_CONFIGURED',
      remediation: 'Expose at least one configured model through the public Content API, then rerun the check.' }, exitCode: 2 }
  }

  const grant = input.draft === true && typeof input.model === 'string' ? {
    expiresAt: Number.MAX_SAFE_INTEGER,
    resources: [{ model: input.model, ids: 'all' as const, locales: 'all' as const }],
  } : undefined
  try {
    createContentQueryPlan(schema, input, grant ? { draftGrant: grant } : {})
    return { report: { status: 'valid', phase: 'validation', code: 'QUERY_VALID', ...named,
      runtimeAuthorization: 'not_checked' }, exitCode: 0 }
  } catch (error) {
    const code = error instanceof ContentError ? error.code : 'INVALID_QUERY'
    const path = error instanceof ContentError ? error.details?.path ?? (code === 'UNKNOWN_MODEL' ? 'model' : 'query') : 'query'
    const queryName = error instanceof ContentError ? error.details?.queryKey : undefined
    return { report: { status: 'invalid', phase: 'validation', code, path,
      ...(queryName ? { name: queryName } : named),
      remediation: remediation[code] ?? 'Check the failing query path against the public Content query contract.' }, exitCode: 1 }
  }
}
