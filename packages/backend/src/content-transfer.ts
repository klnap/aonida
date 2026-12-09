import type { CompiledModel, CompiledSchema } from './schema.js'
import type { JsonValue, Module } from './types.js'
import type { LocalAPI, LocalDocument, OperationContext } from './operations/types.js'

/** Versioned, database-independent interchange envelope. Values remain JSON values; precise numbers stay strings. */
export interface ContentTransferDocument {
  readonly model: string
  readonly id: string
  readonly state?: 'draft' | 'published'
  readonly shared?: Readonly<Record<string, JsonValue>>
  readonly locales?: Readonly<Record<string, Readonly<Record<string, JsonValue>>>>
  readonly data?: Readonly<Record<string, JsonValue>>
}
export interface ContentTransferFile {
  readonly format: 'aonida-content'
  readonly version: 1
  readonly documents: readonly ContentTransferDocument[]
}
export interface TransferIssue {
  readonly item: number
  readonly path?: string
  readonly code: string
  readonly severity: 'error' | 'warning'
  readonly message: string
}
export interface TransferLimits {
  readonly maxBytes?: number
  readonly maxDocuments?: number
  readonly maxDepth?: number
  readonly maxValueBytes?: number
}
const defaults = { maxBytes: 16 * 1024 * 1024, maxDocuments: 2_000, maxDepth: 32, maxValueBytes: 1024 * 1024 } as const

/** Register this module in Config.modules to expose the runtime transfer service. */
export const contentTransferModule: Module = { id: 'content-transfer' }

export function parseContentTransferJson(text: string, limits: TransferLimits = {}): ContentTransferFile {
  const bound = { ...defaults, ...limits }
  if (new TextEncoder().encode(text).byteLength > bound.maxBytes) throw new RangeError('Transfer input exceeds the byte limit.')
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new TypeError('Transfer input is not valid JSON.') }
  if (!isRecord(value) || value.format !== 'aonida-content') throw new TypeError('Expected an aonida-content JSON document.')
  if (value.version !== 1) throw new TypeError(`Unsupported content transfer version: ${String(value.version)}.`)
  if (!Array.isArray(value.documents) || value.documents.length > bound.maxDocuments) throw new RangeError('Transfer document count is invalid or exceeds the limit.')
  const seen = new Set<string>()
  for (let index = 0; index < value.documents.length; index++) {
    const item = value.documents[index]
    if (!isRecord(item) || typeof item.model !== 'string' || typeof item.id !== 'string') throw new TypeError(`Document ${index + 1} needs model and id strings.`)
    const identity = `${item.model}\0${item.id}`
    if (seen.has(identity)) throw new TypeError(`Duplicate document identity at item ${index + 1}.`)
    seen.add(identity)
    inspectJson(item, 0, bound.maxDepth, bound.maxValueBytes)
  }
  return value as unknown as ContentTransferFile
}

export function serializeContentTransferJson(file: ContentTransferFile): string {
  return `${JSON.stringify(file, null, 2)}\n`
}

/** RFC 4180 style parser with explicit cell and row bounds. The first row is the header. */
export function parseTransferCsv(input: string, options: { delimiter?: ',' | ';' | '\t'; maxRows?: number; maxColumns?: number; maxCellBytes?: number } = {}): readonly Readonly<Record<string, string>>[] {
  const delimiter = options.delimiter ?? ','
  const maxRows = options.maxRows ?? 2_000, maxColumns = options.maxColumns ?? 200, maxCellBytes = options.maxCellBytes ?? 1024 * 1024
  const source = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { cell += '"'; i++ }
      else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"' && cell.length === 0) quoted = true
    else if (char === delimiter) { row.push(cell); cell = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some(value => value !== '')) rows.push(row)
      row = []
      if (rows.length > maxRows + 1) throw new RangeError('CSV row count exceeds the limit.')
    } else cell += char
    if (new TextEncoder().encode(cell).byteLength > maxCellBytes) throw new RangeError('CSV cell exceeds the byte limit.')
  }
  if (quoted) throw new TypeError('CSV contains an unterminated quoted value.')
  if (cell.length || row.length) { row.push(cell); if (row.some(value => value !== '')) rows.push(row) }
  if (!rows.length) return []
  const headers = rows[0]!
  if (headers.length > maxColumns || headers.some(header => !header.trim()) || new Set(headers).size !== headers.length) throw new TypeError('CSV headers must be non-empty, unique, and within the column limit.')
  if (rows.length - 1 > maxRows) throw new RangeError('CSV row count exceeds the limit.')
  return rows.slice(1).map((cells, rowIndex) => {
    if (cells.length > headers.length) throw new TypeError(`CSV row ${rowIndex + 2} has more cells than headers.`)
    return Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? '']))
  })
}

export function serializeTransferCsv(headers: readonly string[], rows: readonly Readonly<Record<string, string>>[], options: { spreadsheetSafe?: boolean } = {}): string {
  const quote = (value: string) => {
    const safe = options.spreadsheetSafe && /^[\s\u0000-\u0020]*[=+@-]/.test(value) ? `'${value}` : value
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
  }
  return [headers, ...rows.map(row => headers.map(header => row[header] ?? ''))].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n'
}

export type TransferMode = 'create' | 'update' | 'upsert'
export interface TransferAuthorization {
  assertModel(input: { model: string; locale?: string; operation: 'read' | 'create' | 'update' }): Promise<void> | void
  assertDocument(input: { model: string; id: string; locale?: string; operation: 'read' | 'update' }): Promise<void> | void
  assertFields(input: { model: string; fields: readonly string[]; locale?: string; operation: 'read' | 'write' }): Promise<void> | void
}
export interface ImportOptions {
  readonly mode: TransferMode
  readonly match?: { readonly field: string }
  readonly locale?: string
  readonly context?: OperationContext
  readonly authorization: TransferAuthorization
  readonly signal?: AbortSignal
}
export interface ImportItemResult { readonly index: number; readonly id?: string; readonly outcome: 'created' | 'updated' | 'failed' | 'not-processed'; readonly issues: readonly TransferIssue[] }
export interface ImportResult { readonly total: number; readonly processed: number; readonly created: number; readonly updated: number; readonly failed: number; readonly cancelled: boolean; readonly items: readonly ImportItemResult[] }
export interface ContentTransferAPI {
  importJson(input: { readonly text: string; readonly options: ImportOptions; readonly limits?: TransferLimits }): Promise<ImportResult>
  exportJson(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly ids?: readonly string[]; readonly fields?: readonly string[]; readonly authorization: TransferAuthorization; readonly maxDocuments?: number }): Promise<ContentTransferFile>
}

export function createContentTransferAPI(api: LocalAPI, schema: CompiledSchema): ContentTransferAPI {
  return {
    async importJson({ text, options, limits }) {
      const file = parseContentTransferJson(text, limits)
      return executeContentImport(api, schema, file, options)
    },
    async exportJson(input) {
      const model = schema.models.find(candidate => candidate.id === input.model)
      if (!model || model.singleton || model.upload) throw new TypeError('Transfer export supports registered non-upload collections only.')
      await input.authorization.assertModel({ model: model.id, ...(input.locale ? { locale: input.locale } : {}), operation: 'read' })
      const maxDocuments = Math.min(input.maxDocuments ?? 2_000, 2_000)
      const documents: LocalDocument[] = []
      if (input.ids) {
        if (input.ids.length > maxDocuments) throw new RangeError('Selected document count exceeds the transfer limit.')
        for (const id of input.ids) {
          const document = await api.findById({ model: model.id, id, ...(input.locale ? { locale: input.locale } : {}), stage: input.stage ?? 'draft' })
          if (!document) continue
          await input.authorization.assertDocument({ model: model.id, id, ...(input.locale ? { locale: input.locale } : {}), operation: 'read' })
          documents.push(document)
        }
      } else {
        for (let page = 1; documents.length < maxDocuments; page++) {
          const result = await api.find({ model: model.id, ...(input.locale ? { locale: input.locale } : {}), stage: input.stage ?? 'draft', page, limit: Math.min(100, maxDocuments - documents.length) })
          if (page === 1 && result.totalDocs > maxDocuments) throw new RangeError(`Export contains ${result.totalDocs} documents, above the ${maxDocuments} item limit.`)
          for (const document of result.docs) {
            await input.authorization.assertDocument({ model: model.id, id: document.id, ...(document.locale ? { locale: document.locale } : input.locale ? { locale: input.locale } : {}), operation: 'read' })
            documents.push(document)
          }
          if (page >= result.totalPages || result.docs.length === 0) break
        }
      }
      const fields = input.fields ?? model.fields.filter(field => field.content?.public !== false).map(field => field.name)
      await input.authorization.assertFields({ model: model.id, fields, ...(input.locale ? { locale: input.locale } : {}), operation: 'read' })
      return exportContentTransfer(model, documents, { ...(input.locale ? { locales: [input.locale] } : {}), fields, state: input.stage ?? 'draft' })
    },
  }
}

/** Bounded, per-document writes; every write runs through the authoritative Local API. No publish/delete operations occur. */
export async function executeContentImport(api: LocalAPI, schema: CompiledSchema, file: ContentTransferFile, options: ImportOptions): Promise<ImportResult> {
  const outcomes: ImportItemResult[] = []; let created = 0, updated = 0, failed = 0, cancelled = false
  const seen = new Set<string>()
  for (let index = 0; index < file.documents.length; index++) {
    const item = file.documents[index]!
    if (options.signal?.aborted) { cancelled = true; break }
    try {
      const model = schema.models.find(candidate => candidate.id === item.model)
      if (!model || model.singleton || model.upload) throw new Error('Transfer supports registered non-upload collections only.')
      const locale = options.locale ?? Object.keys(item.locales ?? {})[0]
      await options.authorization.assertModel({ model: item.model, ...(locale ? { locale } : {}), operation: options.mode === 'create' ? 'create' : 'update' })
      const data = importData(model, item, locale)
      await options.authorization.assertFields({ model: item.model, fields: Object.keys(data), ...(locale ? { locale } : {}), operation: 'write' })
      const match = options.match ? matchValue(model, item, data, options.match.field) : undefined
      const duplicateKey = `${item.model}\0${options.match ? `${options.match.field}:${JSON.stringify(match)}` : item.id}`
      if (seen.has(duplicateKey)) throw new Error('Duplicate matching identity in transfer input.')
      seen.add(duplicateKey)
      if (options.match) {
        await options.authorization.assertModel({ model: item.model, ...(locale ? { locale } : {}), operation: 'read' })
        await options.authorization.assertFields({ model: item.model, fields: [options.match.field], ...(locale ? { locale } : {}), operation: 'read' })
      }
      let current = item.id ? await api.findById({ model: item.model, id: item.id, ...(locale ? { locale } : {}), stage: 'draft', ...(options.context ? { context: options.context } : {}) }) : null
      if (options.match) {
        const matches = await api.find({ model: item.model, ...(locale ? { locale } : {}), stage: 'draft', where: { [options.match.field]: { eq: match! } }, page: 1, limit: 2 })
        if (matches.totalDocs > 1 || matches.docs.length > 1) throw new Error('Matching field resolves to multiple documents.')
        if (current && matches.docs[0] && current.id !== matches.docs[0].id) throw new Error('Document ID and unique field resolve to different documents.')
        current = current ?? matches.docs[0] ?? null
      }
      if (options.mode === 'create' && current) throw new Error('Document already exists; create mode never overwrites.')
      if (options.mode === 'update' && !current) throw new Error('Update target does not exist.')
      if (options.mode === 'upsert' && !options.match && !item.id) throw new Error('Upsert requires a document ID or an explicit unique matching field.')
      if (current) {
        await options.authorization.assertDocument({ model: item.model, id: current.id, ...(locale ? { locale } : {}), operation: 'update' })
        if (model.localization !== 'none' && locale && Object.keys(item.shared ?? {}).length) {
          throw new Error('Updating Shared fields requires an explicit shared-scope import operation.')
        }
        await api.update({ model: item.model, id: current.id, ...(locale ? { locale, scope: 'localized' as const } : {}), data, ...(current.version !== undefined ? { expectedVersion: current.version } : {}), mode: 'draft', ...(options.context ? { context: options.context } : {}) })
        updated++; outcomes.push({ index: index + 1, id: current.id, outcome: 'updated', issues: [] })
      } else {
        await options.authorization.assertModel({ model: item.model, ...(locale ? { locale } : {}), operation: 'create' })
        if (model.localization !== 'none' && locale && Object.keys(item.shared ?? {}).length) throw new Error('Creating Shared and localized scopes together is not supported by this transfer operation.')
        const doc = await api.create({ model: item.model, ...(item.id ? { id: item.id } : {}), ...(locale ? { locale } : {}), data, mode: 'draft', ...(options.context ? { context: options.context } : {}) })
        created++; outcomes.push({ index: index + 1, id: doc.id, outcome: 'created', issues: [] })
      }
    } catch (error) {
      failed++
      outcomes.push({ index: index + 1, id: item.id, outcome: 'failed', issues: [{ item: index + 1, code: 'IMPORT_FAILED', severity: 'error', message: safeError(error) }] })
    }
  }
  if (cancelled) for (let index = outcomes.length; index < file.documents.length; index++) outcomes.push({ index: index + 1, id: file.documents[index]!.id, outcome: 'not-processed', issues: [] })
  return { total: file.documents.length, processed: outcomes.filter(item => item.outcome !== 'not-processed').length, created, updated, failed, cancelled, items: outcomes }
}

export function exportContentTransfer(model: CompiledModel, documents: readonly LocalDocument[], options: { locales?: readonly string[]; fields?: readonly string[]; state?: 'draft' | 'published' } = {}): ContentTransferFile {
  const fields = options.fields ? new Set(options.fields) : undefined
  const selected = model.fields.filter(field => field.type !== 'computed' && field.type !== 'generated' && (!fields || fields.has(field.name)))
  const sharedFields = selected.filter(field => !field.localized)
  const localizedFields = selected.filter(field => field.localized)
  const pick = (data: Readonly<Record<string, JsonValue>>, definitions: readonly CompiledModel['fields'][number][]) => Object.fromEntries(definitions.filter(field => Object.hasOwn(data, field.name)).map(field => [field.name, data[field.name]!]))
  return { format: 'aonida-content', version: 1, documents: documents.map(document => {
    const data = document as Readonly<Record<string, JsonValue>>
    if (model.localization === 'none') return { model: model.id, id: document.id, state: options.state ?? 'draft', data: pick(data, selected) }
    const locale = document.locale
    return { model: model.id, id: document.id, state: options.state ?? 'draft', shared: pick(data, sharedFields), ...(locale && (!options.locales || options.locales.includes(locale)) ? { locales: { [locale]: pick(data, localizedFields) } } : {}) }
  }) }
}

function importData(model: CompiledModel, item: ContentTransferDocument, locale?: string): Readonly<Record<string, JsonValue>> {
  const source = model.localization === 'none' ? item.data : locale ? item.locales?.[locale] : item.shared
  if (!isRecord(source)) throw new Error(locale ? `Transfer item has no representation for locale "${locale}".` : 'A locale is required for localized model content.')
  const fields = model.fields.filter(field => field.type !== 'computed' && field.type !== 'generated' && (model.localization === 'none' || field.localized === Boolean(locale)))
  const allowed = new Set(fields.map(field => field.name))
  for (const key of Object.keys(source)) if (!allowed.has(key)) throw new Error(`Unknown, protected, or incompatible field "${key}".`)
  return source
}
function matchValue(model: CompiledModel, item: ContentTransferDocument, data: Readonly<Record<string, JsonValue>>, path: string): JsonValue {
  const parts = path.split('.')
  if (parts.length !== 1) throw new Error('Matching currently supports top-level fields only.')
  const field = model.fields.find(candidate => candidate.name === parts[0])
  if (!field?.unique || field.type === 'computed' || field.type === 'generated') throw new Error(`Field "${path}" is not an eligible unique matching field.`)
  const value = data[field.name]
  if (value === undefined || value === null || value === '') throw new Error(`Unique matching field "${path}" needs a non-empty value.`)
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new Error(`Unique matching field "${path}" must be scalar.`)
  return value
}
function inspectJson(value: unknown, depth: number, maxDepth: number, maxValueBytes: number): void {
  if (depth > maxDepth) throw new RangeError('Transfer JSON nesting exceeds the limit.')
  if (typeof value === 'string' && new TextEncoder().encode(value).byteLength > maxValueBytes) throw new RangeError('Transfer value exceeds the byte limit.')
  if (Array.isArray(value)) for (const item of value) inspectJson(item, depth + 1, maxDepth, maxValueBytes)
  else if (isRecord(value)) for (const item of Object.values(value)) inspectJson(item, depth + 1, maxDepth, maxValueBytes)
}
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function safeError(error: unknown): string { return error instanceof Error ? error.message.slice(0, 500) : 'Content import failed.' }
