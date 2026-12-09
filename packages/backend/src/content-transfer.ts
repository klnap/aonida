import type { CompiledModel, CompiledSchema } from './schema.js'
import type { JsonValue, Module } from './types.js'
import type { LocalAPI, LocalDocument, OperationContext } from './operations/types.js'
import { columnToIndex, detectSpreadsheetFormat, openXlsx, writeXlsx } from 'openjsxl'
import type { CellValue, Worksheet } from 'openjsxl'
import { splitAndValidateDocument } from './operations/validation.js'
import { OperationError } from './errors.js'
import type { RichTextFeatureRegistry } from './rich-text/features.js'
import { defineJob, JobError } from './jobs.js'
import type { JobDefinition, JobExecution, JobsAPI } from './jobs.js'
import type { StorageAdapter } from './storage/types.js'
import type { TransferArtifactDatabaseOperations, TransferArtifactRecord } from './database/transfer-artifacts.js'

/** Versioned, database-independent interchange envelope. Values remain JSON values; precise numbers stay strings. */
export interface ContentTransferDocument {
  readonly model: string
  readonly id?: string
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
export const contentTransferModule: Module = { id: 'content-transfer', permissions: [
  { id: 'transfer:import', resource: 'transfer', action: 'import', label: 'Import content', group: 'content' },
  { id: 'transfer:export', resource: 'transfer', action: 'export', label: 'Export content', group: 'content' },
] }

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
    if (!isRecord(item) || typeof item.model !== 'string' || item.id !== undefined && typeof item.id !== 'string') throw new TypeError(`Document ${index + 1} needs a model and an optional text ID.`)
    if (typeof item.id === 'string') {
      const identity = `${item.model}\0${item.id}`
      if (seen.has(identity)) throw new TypeError(`Duplicate document identity at item ${index + 1}.`)
      seen.add(identity)
    }
    inspectJson(item, 0, bound.maxDepth, bound.maxValueBytes)
  }
  return value as unknown as ContentTransferFile
}

export function serializeContentTransferJson(file: ContentTransferFile): string {
  return `${JSON.stringify(file, null, 2)}\n`
}

/** RFC 4180 style parser with explicit cell and row bounds. The first row is the header. */
export function parseTransferCsv(input: string, options: { delimiter?: ',' | ';' | '\t'; maxRows?: number; maxColumns?: number; maxCellBytes?: number } = {}): readonly Readonly<Record<string, string>>[] {
  return parseCsvTable(input, { ...(options.delimiter ? { delimiter: options.delimiter } : {}), maxRows: options.maxRows ?? 2_000, maxColumns: options.maxColumns ?? 200, maxCellBytes: options.maxCellBytes ?? 1024 * 1024 }).rows
}

export function serializeTransferCsv(headers: readonly string[], rows: readonly Readonly<Record<string, string>>[], options: { spreadsheetSafe?: boolean } = {}): string {
  const quote = (value: string) => {
    const numeric = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())
    const formula = /^[\s\u0000-\u0020]*[=+@]/.test(value) || /^[\s\u0000-\u0020]*-(?!\d)/.test(value)
    const safe = options.spreadsheetSafe && formula && !numeric ? `'${value}` : value
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
  }
  return [headers, ...rows.map(row => headers.map(header => row[header] ?? ''))].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n'
}

type TabularSource = { readonly kind: 'tabular'; readonly format: 'csv' | 'xlsx'; readonly headers: readonly string[]; readonly rows: readonly Readonly<Record<string, JsonValue>>[]; readonly worksheets?: readonly string[] }
type TransferSource = { readonly kind: 'json'; readonly format: 'json'; readonly file: ContentTransferFile } | TabularSource

async function readTransferFile(bytes: Uint8Array, filename: string, limits: TransferLimits = {}, worksheet?: string, requireWorksheet = true): Promise<TransferSource> {
  const maxBytes = limits.maxBytes ?? defaults.maxBytes
  if (bytes.byteLength > maxBytes) throw new RangeError(`Transfer input exceeds the ${maxBytes}-byte limit.`)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text: string
  try { text = decoder.decode(bytes) } catch { text = '' }
  const prefix = text.slice(0, 256).trimStart()
  if (prefix.startsWith('{')) return { kind: 'json', format: 'json', file: parseContentTransferJson(text, limits) }
  const detected = await detectSpreadsheetFormat(bytes, { maxPartBytes: maxBytes, maxTotalBytes: Math.min(maxBytes * 2, 32 * 1024 * 1024), maxCompressionRatio: 100, verifyChecksums: true })
  if (detected === 'csv') {
    if (!text && bytes.length) throw new TypeError('CSV transfer files must be valid UTF-8.')
    const table = parseCsvTable(text, { maxRows: limits.maxDocuments ?? defaults.maxDocuments, maxColumns: 200, maxCellBytes: limits.maxValueBytes ?? defaults.maxValueBytes })
    const { headers, rows } = table
    return { kind: 'tabular', format: 'csv', headers, rows: rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value]))) }
  }
  if (detected !== 'xlsx') throw new TypeError('Unsupported transfer file. Choose canonical JSON, UTF-8 CSV, or XLSX.')
  const workbook = await openXlsx(bytes, { maxPartBytes: maxBytes, maxTotalBytes: Math.min(maxBytes * 2, 32 * 1024 * 1024), maxCompressionRatio: 100, verifyChecksums: true })
  if (workbook.macroEnabled) throw new TypeError('Macro-enabled workbooks are not supported.')
  const worksheets = workbook.sheets.filter(sheet => sheet.visible).map(sheet => sheet.name)
  if (!worksheets.length) throw new TypeError('Workbook has no visible worksheets.')
  if (!worksheet && requireWorksheet && worksheets.length > 1) throw new TypeError(`Select a worksheet. Available worksheets: ${worksheets.slice(0, 20).join(', ')}.`)
  const worksheetName = worksheet ?? worksheets[0]!
  if (!worksheets.includes(worksheetName)) throw new TypeError(`Worksheet "${worksheetName}" is missing or hidden.`)
  return readWorksheet(workbook.sheet(worksheetName), worksheets, limits)
}

function parseCsvTable(input: string, options: { delimiter?: ',' | ';' | '\t'; maxRows: number; maxColumns: number; maxCellBytes: number }): { headers: readonly string[]; rows: readonly Readonly<Record<string, string>>[] } {
  const delimiter = options.delimiter ?? detectCsvDelimiter(input)
  const source = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  const records: string[][] = []; let record: string[] = [], value = '', quoted = false, afterQuote = false
  const pushCell = () => { if (new TextEncoder().encode(value).byteLength > options.maxCellBytes) throw new RangeError('CSV cell exceeds the byte limit.'); record.push(value); value = '' }
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { value += '"'; i++ }
      else if (char === '"') { quoted = false; afterQuote = true }
      else value += char
    } else if (afterQuote && char !== delimiter && char !== '\r' && char !== '\n') throw new TypeError('CSV has characters after a closing quote.')
    else if (char === '"' && value.length === 0) quoted = true
    else if (char === '"') throw new TypeError('CSV contains a quote in an unquoted value.')
    else if (char === delimiter) { pushCell(); afterQuote = false }
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && source[i + 1] === '\n') i++
      pushCell(); afterQuote = false
      if (record.some(cell => cell !== '') || !records.length) records.push(record)
      record = []
      if (records.length > options.maxRows + 1) throw new RangeError('CSV row count exceeds the limit.')
    } else value += char
    if (value.length > options.maxCellBytes) throw new RangeError('CSV cell exceeds the byte limit.')
  }
  if (quoted) throw new TypeError('CSV contains an unterminated quoted value.')
  if (value.length || record.length || afterQuote) { pushCell(); if (record.some(cell => cell !== '')) records.push(record) }
  if (!records.length) return { headers: [], rows: [] }
  const headers = records[0]!.map(header => header.trim())
  if (headers.length > options.maxColumns || headers.some(header => !header) || new Set(headers).size !== headers.length) throw new TypeError('CSV headers must be non-empty, unique, and within the column limit.')
  const rows = records.slice(1).map((cells, rowIndex) => {
    if (cells.length > headers.length) throw new TypeError(`CSV row ${rowIndex + 2} has more cells than headers.`)
    return Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? '']))
  })
  return { headers, rows }
}

function detectCsvDelimiter(input: string): ',' | ';' | '\t' {
  const line = input.slice(0, Math.min(input.length, 64 * 1024)).split(/\r?\n/, 1)[0] ?? ''
  let quoted = false
  const counts = new Map<string, number>([[',', 0], [';', 0], ['\t', 0]])
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!
    if (char === '"' && quoted && line[index + 1] === '"') { index++; continue }
    if (char === '"') { quoted = !quoted; continue }
    if (!quoted && counts.has(char)) counts.set(char, counts.get(char)! + 1)
  }
  return ([...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ',') as ',' | ';' | '\t'
}

async function readWorksheet(sheet: Worksheet, worksheets: readonly string[], limits: TransferLimits): Promise<TabularSource> {
  const maxRows = limits.maxDocuments ?? defaults.maxDocuments, maxColumns = 200, maxCellBytes = limits.maxValueBytes ?? defaults.maxValueBytes
  const allRows: (string | number | boolean | null)[][] = []
  for await (const row of sheet.rows()) {
    if (row.index > maxRows + 1) throw new RangeError('Worksheet row count exceeds the transfer limit.')
    const cells: (string | number | boolean | null)[] = []
    for (const cell of row.cells) {
      if (sheet.formula(cell.ref)) throw new TypeError(`Formula cells are unsupported (worksheet ${sheet.name}, ${cell.ref}).`)
      const index = columnToIndex(cell.ref.replace(/\d+$/, '')) - 1
      if (index >= maxColumns) throw new RangeError('Worksheet column count exceeds the transfer limit.')
      const value = cell.type === 'empty' ? '' : cell.type === 'date' ? cell.value.toISOString() : cell.type === 'error' ? (() => { throw new TypeError(`Error cell is unsupported (${cell.ref}).`) })() : cell.value
      if (typeof value === 'string' && new TextEncoder().encode(value).byteLength > maxCellBytes) throw new RangeError('Worksheet cell exceeds the value limit.')
      cells[index] = value
    }
    allRows[row.index - 1] = cells
  }
  while (allRows.length && !allRows.at(-1)?.some(value => value !== undefined && value !== '')) allRows.pop()
  const headerIndex = allRows.findIndex(row => row?.some(value => value !== undefined && value !== ''))
  if (headerIndex < 0) return { kind: 'tabular', format: 'xlsx', headers: [], rows: [], worksheets }
  const headerCells = allRows[headerIndex]!
  const headers = headerCells.map(value => typeof value === 'string' ? value.trim() : value == null ? '' : String(value))
  if (headers.length > maxColumns || headers.some(value => !value) || new Set(headers).size !== headers.length) throw new TypeError('Worksheet headers must be non-empty, unique text values.')
  const rows = allRows.slice(headerIndex + 1).filter(row => row?.some(value => value !== undefined && value !== '' && value !== null)).map((row, i) => {
    if (row.length > headers.length && row.slice(headers.length).some(value => value !== undefined && value !== '' && value !== null)) throw new TypeError(`Worksheet row ${headerIndex + i + 2} has values outside the header columns.`)
    return Object.fromEntries(headers.map((header, index) => [header, row[index] ?? '']))
  })
  return { kind: 'tabular', format: 'xlsx', headers, rows, worksheets }
}

function suggestTransferMapping(model: CompiledModel, headers: readonly string[]): readonly TransferFieldMapping[] {
  const paths = allFields(model.fields).filter(field => field.type !== 'computed' && field.type !== 'generated' && !field.readOnly).map(field => field.path)
  const names = new Set(paths)
  return headers.map(column => ({ column, field: names.has(column) ? column : null }))
}

function tabularToTransfer(model: CompiledModel, rows: readonly Readonly<Record<string, JsonValue>>[], mappings: readonly TransferFieldMapping[], options: { idColumn?: string; localeColumn?: string; locale?: string; emptyCell?: 'omit' | 'empty-string' | 'null' }): ContentTransferFile {
  if (options.localeColumn && model.localization === 'none') throw new TypeError('Locale columns are only supported for localized models.')
  if (options.localeColumn && options.idColumn === options.localeColumn) throw new TypeError('The document ID and locale columns must be different.')
  const columns = new Set<string>()
  const targets = new Set<string>()
  for (const mapping of mappings) {
    if (columns.has(mapping.column)) throw new TypeError(`Column "${mapping.column}" is mapped more than once.`)
    columns.add(mapping.column)
    if (mapping.column === options.localeColumn) {
      if (mapping.field !== null) throw new TypeError(`Locale column "${mapping.column}" cannot also map to a content field.`)
      continue
    }
    if (mapping.field === null) continue
    if (targets.has(mapping.field)) throw new TypeError(`Field "${mapping.field}" is mapped more than once.`)
    targets.add(mapping.field)
    const field = allFields(model.fields).find(candidate => candidate.path === mapping.field)
    if (!field || field.type === 'computed' || field.type === 'generated' || field.readOnly) throw new TypeError(`Field "${mapping.field}" is not an eligible content field.`)
  }
  const documents: ContentTransferDocument[] = rows.map((row, index) => {
    const idValue = options.idColumn ? row[options.idColumn] : undefined
    if (options.idColumn && (typeof idValue !== 'string' || !idValue)) throw new TypeError(`Row ${index + 2} needs a non-empty text ID in column "${options.idColumn}".`)
    const localeValue = options.localeColumn ? row[options.localeColumn] : options.locale
    if (options.localeColumn && (typeof localeValue !== 'string' || !localeValue)) throw new TypeError(`Row ${index + 2} needs a locale in column "${options.localeColumn}".`)
    const shared: Record<string, JsonValue> = {}, localized: Record<string, JsonValue> = {}, data: Record<string, JsonValue> = {}
    for (const mapping of mappings) {
      if (mapping.field === null || mapping.column === options.localeColumn) continue
      if (!Object.hasOwn(row, mapping.column)) throw new TypeError(`Mapped column "${mapping.column}" is missing from row ${index + 2}.`)
      const field = allFields(model.fields).find(candidate => candidate.path === mapping.field)!
      const raw = row[mapping.column]!
      if ((raw === '' || raw === null) && (options.emptyCell === 'omit' || options.emptyCell === undefined)) continue
      const value = raw === '' && options.emptyCell === 'null' ? null
        : raw === '' && options.emptyCell === 'empty-string' ? ''
          : transferValue(raw, field.dataType)
      if (model.localization === 'none') setGroupPath(data, mapping.field, value)
      else if (model.localization === 'document' || field.localized) setGroupPath(localized, mapping.field, value)
      else setGroupPath(shared, mapping.field, value)
    }
    if (model.localization === 'none') return { model: model.id, ...(typeof idValue === 'string' && idValue ? { id: idValue } : {}), data }
    if (model.localization === 'document') {
      if (!localeValue) throw new TypeError('Choose a locale or map a locale column for document-localized models.')
      return { model: model.id, ...(typeof idValue === 'string' && idValue ? { id: idValue } : {}), locales: { [String(localeValue)]: localized } }
    }
    return { model: model.id, ...(typeof idValue === 'string' && idValue ? { id: idValue } : {}), shared,
      ...(localeValue ? { locales: { [String(localeValue)]: localized } } : {}) }
  })
  if (!options.localeColumn || !options.idColumn) return { format: 'aonida-content', version: 1, documents }
  const grouped = new Map<string, ContentTransferDocument>()
  for (const [index, document] of documents.entries()) {
    const id = document.id!
    const previous = grouped.get(id)
    if (!previous) { grouped.set(id, document); continue }
    const locale = Object.keys(document.locales ?? {})[0]!
    if (previous.locales?.[locale]) throw new TypeError(`Duplicate document ID and locale at input row ${index + 2}.`)
    if (model.localization === 'field' && JSON.stringify(previous.shared ?? {}) !== JSON.stringify(document.shared ?? {})) throw new TypeError(`Shared values disagree across locale rows for document "${id}".`)
    grouped.set(id, { ...previous, locales: { ...(previous.locales ?? {}), ...document.locales } })
  }
  return { format: 'aonida-content', version: 1, documents: [...grouped.values()] }
}

function transferValue(value: JsonValue, dataType: string): JsonValue {
  if (typeof value !== 'string') {
    if (dataType === 'bigInteger' || dataType === 'decimal' || dataType === 'json' || dataType === 'richText' || dataType === 'group' || dataType === 'array' || dataType === 'blocks' || dataType === 'relationship') {
      throw new TypeError(`This field type requires a text cell containing its exact string or JSON representation.`)
    }
    return value
  }
  if ((dataType === 'bigInteger' || dataType === 'decimal') && /^'[+-]?\d+(?:\.\d+)?$/.test(value)) value = value.slice(1)
  if (dataType === 'date') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) return value
    const parsed = new Date(value)
    if (Number.isNaN(parsed.getTime())) throw new TypeError('Expected an ISO date value.')
    return parsed.toISOString().slice(0, 10)
  }
  if (dataType === 'datetime') {
    const parsed = new Date(value)
    if (Number.isNaN(parsed.getTime())) throw new TypeError('Expected an ISO date-time value.')
    return parsed.toISOString()
  }
  if (dataType === 'bigInteger' || dataType === 'decimal' || dataType === 'number' || dataType === 'boolean' || dataType === 'json' || dataType === 'richText' || dataType === 'group' || dataType === 'array' || dataType === 'blocks' || dataType === 'relationship') {
    if (dataType === 'bigInteger' || dataType === 'decimal') return value
    if (dataType === 'number') { const number = Number(value); if (!Number.isFinite(number)) throw new TypeError('Expected a finite numeric value.'); return number }
    if (dataType === 'boolean') { if (value === 'true') return true; if (value === 'false') return false; throw new TypeError('Boolean values must be exactly true or false.') }
    try { return JSON.parse(value) as JsonValue } catch { throw new TypeError('This complex field requires a valid JSON-encoded cell.') }
  }
  return value
}

function allFields(fields: CompiledModel['fields'], prefix = ''): CompiledModel['fields'][number][] {
  return fields.flatMap(field => {
    const path = prefix ? `${prefix}.${field.name}` : field.name
    const current = { ...field, path }
    return field.type === 'group' ? [current, ...allFields(field.fields ?? [], path)] : [current]
  })
}

function setGroupPath(target: Record<string, JsonValue>, path: string, value: JsonValue): void {
  const segments = path.split('.')
  let object = target
  for (const segment of segments.slice(0, -1)) {
    const current = object[segment]
    if (current !== undefined && (current === null || Array.isArray(current) || typeof current !== 'object')) throw new TypeError(`Field path "${path}" conflicts with a non-group value.`)
    if (!current) object[segment] = {}
    object = object[segment] as Record<string, JsonValue>
  }
  object[segments.at(-1)!] = value
}

function tabularExport(model: CompiledModel, file: ContentTransferFile, fields: readonly string[]): { headers: readonly string[]; rows: readonly Readonly<Record<string, string>>[] } {
  const headers = ['id', ...(model.localization === 'none' ? [] : ['locale']), ...fields]
  const rows: Readonly<Record<string, string>>[] = file.documents.flatMap(document => {
    if (model.localization === 'none') return [{ id: document.id ?? '', ...Object.fromEntries(fields.map(field => [field, encodeCell(getPath(document.data ?? {}, field))])) }]
    const localeValues = document.locales ?? {}
    const chosen = Object.entries(localeValues)
    if (!chosen.length) return [{ id: document.id ?? '', locale: '', ...Object.fromEntries(fields.map(field => [field, encodeCell(getPath(document.shared ?? {}, field))])) }]
    return chosen.map(([locale, localized]) => ({ id: document.id ?? '', locale,
      ...Object.fromEntries(fields.map(field => [field, encodeCell(getPath(fieldValue(model, field).localized || model.localization === 'document' ? localized : document.shared ?? {}, field))])) }))
  })
  return { headers, rows }
}

function encodeCell(value: JsonValue | undefined): string {
  if (value === undefined) return ''
  return typeof value === 'string' ? value : JSON.stringify(value)
}
function boundedExport(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength > 32 * 1024 * 1024) throw new RangeError('Transfer export exceeds the 32 MiB artifact limit.')
  return bytes
}
function xlsxCellValue(value: string): CellValue { return value }
function getPath(source: Readonly<Record<string, JsonValue>>, path: string): JsonValue | undefined { return path.split('.').reduce<JsonValue | undefined>((value, segment) => value && typeof value === 'object' && !Array.isArray(value) ? (value as Readonly<Record<string, JsonValue>>)[segment] : undefined, source) }
function fieldValue(model: CompiledModel, path: string): CompiledModel['fields'][number] { return allFields(model.fields).find(field => field.path === path)! }

async function validateContentTransfer(api: LocalAPI, schema: CompiledSchema, file: ContentTransferFile, input: { model: string; mode: TransferMode; matchField?: string; locale?: string; authorization: TransferAuthorization; locales?: (model: CompiledModel) => Promise<readonly string[]>; richText?: RichTextFeatureRegistry; validateCustomField?: (field: import('./schema.js').CompiledField, value: JsonValue, path: string) => import('./errors.js').OperationMessage | undefined }): Promise<TransferValidationResult> {
  const model = schema.models.find(candidate => candidate.id === input.model)
  if (!model || model.singleton || model.upload) throw new TypeError('Transfer supports registered non-upload collections only.')
  const context = input.authorization.context
  const issues: TransferIssue[] = [], identities = new Set<string>()
  let creates = 0, updates = 0
  for (let index = 0; index < file.documents.length; index++) {
    const item = file.documents[index]!
    const addIssue = (code: string, message: string, path?: string, severity: 'error' | 'warning' = 'error') => issues.push({ item: index + 1, code, message: message.slice(0, 400), ...(path ? { path } : {}), severity })
    const itemIssuesStart = issues.length
    let counted: 'create' | 'update' | undefined
    try {
      if (item.model !== model.id) throw new TypeError(`This item targets model "${item.model}"; expected "${model.id}".`)
      assertTransferShape(model, item)
      const localeEntries = model.localization === 'none' ? [] : Object.entries(item.locales ?? (input.locale && item.data ? { [input.locale]: item.data } : {}))
      if (model.localization !== 'none' && localeEntries.length === 0) throw new TypeError('This document has no locale representation. Select a locale or provide locale values in the transfer file.')
      if (model.localization !== 'none' && input.locales) {
        const allowed = new Set(await input.locales(model))
        for (const [locale] of localeEntries) if (!allowed.has(locale)) throw new TypeError(`Locale "${locale}" is not registered and enabled for model "${model.id}".`)
      }
      const locale = input.locale ?? localeEntries[0]?.[0]
      for (const operation of input.mode === 'upsert' ? ['create', 'update'] as const : [input.mode] as const) {
        await input.authorization.assertModel({ model: model.id, ...(locale ? { locale } : {}), operation })
      }
      const shared = model.localization === 'field' ? item.shared ?? {} : {}
      const scopes = model.localization === 'none' ? [item.data ?? {}] : localeEntries.map(([, data]) => ({ ...shared, ...data }))
      for (const values of scopes) assertWritableFields(model.fields, values)
      if (Object.keys(shared).length) assertWritableFields(model.fields, shared)
      if (model.localization === 'field' && Object.keys(shared).length) splitAndValidateDocument(model.fields, shared, {
        complete: input.mode !== 'update' && !model.publishing, defaults: input.mode !== 'update' && !model.publishing,
        scopes: ['document'], richText: input.richText, validateCustomField: input.validateCustomField,
      })
      for (let scopeIndex = 0; scopeIndex < scopes.length; scopeIndex++) {
        const values = scopes[scopeIndex]!
        const activeLocale = localeEntries[scopeIndex]?.[0] ?? locale
        await input.authorization.assertFields({ model: model.id, fields: Object.keys(values), values, ...(activeLocale ? { locale: activeLocale } : {}), operation: 'write' })
        splitAndValidateDocument(model.fields, values, {
          complete: input.mode !== 'update' && !model.publishing,
          defaults: input.mode !== 'update' && !model.publishing,
          ...(model.localization === 'field' && Object.keys(shared).length ? { scopes: ['localized'] as const } : {}),
          richText: input.richText, validateCustomField: input.validateCustomField,
        })
      }
      const match = input.matchField ? matchValue(model, item, scopes[0] ?? item.data ?? {}, input.matchField) : undefined
      if (input.matchField) {
        await input.authorization.assertFields({ model: model.id, fields: [input.matchField], ...(locale ? { locale } : {}), operation: 'read' })
      }
      const identityKey = `${input.matchField ?? 'id'}\0${input.matchField ? JSON.stringify(match) : item.id ?? `row:${index}`}`
      if (identities.has(identityKey)) throw new TypeError('Duplicate document identity or matching value in this transfer file.')
      identities.add(identityKey)
      let existing = item.id ? await api.findById({ model: model.id, id: item.id, ...(locale ? { locale } : {}), stage: 'draft', ...(context ? { context } : {}) }) : null
      if (item.id && model.localization !== 'none' && !existing) {
        const translations = await api.getTranslations({ model: model.id, id: item.id, stage: 'draft', ...(context ? { context } : {}) })
        const existingLocale = translations?.translations[0]?.locale
        if (existingLocale) existing = await api.findById({ model: model.id, id: item.id, locale: existingLocale, stage: 'draft', ...(context ? { context } : {}) })
      }
      if (input.matchField) {
        const found = await api.find({ model: model.id, ...(locale ? { locale } : {}), stage: 'draft', ...(context ? { context } : {}), where: { [input.matchField]: { eq: match! } }, limit: 2, page: 1 })
        if (found.totalDocs > 1 || found.docs.length > 1) throw new TypeError(`Matching field "${input.matchField}" resolves to multiple documents.`)
        if (existing && found.docs[0] && existing.id !== found.docs[0].id) throw new TypeError('Document ID and unique matching field identify different documents.')
        existing = existing ?? found.docs[0] ?? null
      }
      if (input.mode === 'create' && existing) throw new TypeError('Document already exists; Create never overwrites.')
      if (input.mode === 'update' && !existing) throw new TypeError('Update target does not exist.')
      if (input.mode === 'upsert' && !input.matchField && !item.id) throw new TypeError('Upsert requires a document ID or a selected unique field.')
      if (existing) {
        await input.authorization.assertDocument({ model: model.id, id: existing.id, ...(locale ? { locale } : {}), operation: 'update' })
        updates++; counted = 'update'
      } else {
        await input.authorization.assertModel({ model: model.id, ...(locale ? { locale } : {}), operation: 'create' })
        creates++; counted = 'create'
      }
      if (scopes.some(values => hasRelationshipContent(model.fields, values))) addIssue('REFERENCE_RECHECK', 'Relationships and asset references are revalidated by native operations during execution.', undefined, 'warning')
    } catch (error) {
      addIssue(error instanceof OperationError ? error.code : 'INVALID_TRANSFER_ITEM', safeError(error), error instanceof OperationError ? error.validation?.path : undefined)
    }
      if (issues.slice(itemIssuesStart).some(issue => issue.severity === 'error')) {
        // Counts describe only items whose authoritative checks reached a target operation.
        if (counted === 'update') updates--
        if (counted === 'create') creates--
      }
  }
  const invalid = new Set(issues.filter(issue => issue.severity === 'error').map(issue => issue.item)).size
  const warnings = issues.filter(issue => issue.severity === 'warning').length
  const fingerprint = `${model.id}:${model.fields.map(field => `${field.path}:${field.type}:${field.localized ? 'l' : 's'}:${field.required ? 'r' : ''}`).join('|')}`
  return { total: file.documents.length, valid: file.documents.length - invalid, invalid, warnings, creates, updates, issues, schemaFingerprint: fingerprint }
}

function hasRelationshipContent(fields: CompiledModel['fields'], values: Readonly<Record<string, JsonValue>>): boolean {
  return fields.some(field => {
    if (!Object.hasOwn(values, field.name)) return false
    if (field.type === 'relationship' || field.type === 'polymorphicRelationship' || field.type === 'assetUsage' || field.type === 'richText') return true
    if (field.type === 'group' && values[field.name] && typeof values[field.name] === 'object' && !Array.isArray(values[field.name])) return hasRelationshipContent(field.fields ?? [], values[field.name] as Record<string, JsonValue>)
    return false
  })
}

function assertTransferShape(model: CompiledModel, item: ContentTransferDocument): void {
  if (model.localization === 'none' && (item.shared || item.locales)) throw new TypeError('This model has no locale scopes; provide data only.')
  if (model.localization === 'field' && item.data) throw new TypeError('Field-localized models use shared and locales scopes, not data.')
  if (model.localization === 'document' && item.shared) throw new TypeError('Document-localized models store every field inside a locale; shared values are unsupported.')
}

function assertWritableFields(fields: CompiledModel['fields'], values: Readonly<Record<string, JsonValue>>, prefix = '', structuralKeys: readonly string[] = []): void {
  for (const [name, value] of Object.entries(values)) {
    const field = fields.find(candidate => candidate.name === name)
    const path = prefix ? `${prefix}.${name}` : name
    if (!field && structuralKeys.includes(name)) continue
    if (!field) throw new TypeError(`Unknown content field "${path}".`)
    if (field.type === 'computed' || field.type === 'generated' || field.readOnly) throw new TypeError(`Field "${path}" is read-only and cannot be imported.`)
    if (field.type === 'group' && isRecord(value)) assertWritableFields(field.fields ?? [], value as Record<string, JsonValue>, path)
    else if (field.type === 'array' && Array.isArray(value) && field.fields?.length) for (const [index, row] of value.entries()) {
      if (isRecord(row)) assertWritableFields(field.fields, row as Record<string, JsonValue>, `${path}[${index}]`, ['id'])
    }
    else if (field.type === 'blocks' && Array.isArray(value)) for (const [index, block] of value.entries()) {
      if (!isRecord(block)) continue
      const blockId = typeof block.blockType === 'string' ? block.blockType : typeof block.type === 'string' ? block.type : undefined
      const definition = field.blocks?.find(candidate => candidate.id === blockId)
      if (definition) assertWritableFields(definition.fields, block as Record<string, JsonValue>, `${path}[${index}]`, ['id', 'type'])
    }
  }
}

async function selectTransferDocuments(api: LocalAPI, model: string, input: { locale?: string; stage: 'draft' | 'published'; publication?: 'draft' | 'published' | 'modified'; translation?: import('./operations/types.js').TranslationFilter; ids?: readonly string[]; where?: import('./operations/types.js').Where; sort?: readonly string[]; maxDocuments: number; authorization: TransferAuthorization }): Promise<LocalDocument[]> {
  const documents: LocalDocument[] = []
  const context = input.authorization.context
  if (input.ids) {
    if (input.ids.length > input.maxDocuments) throw new RangeError('Selected document count exceeds the transfer limit.')
    const ids = [...new Set(input.ids)]
    const selected = new Map<string, LocalDocument>()
    for (let offset = 0; offset < ids.length; offset += 100) {
      const batch = ids.slice(offset, offset + 100)
      const result = await api.find({ model, ...(input.locale ? { locale: input.locale } : {}), stage: input.stage,
        where: { id: { in: batch } }, sort: ['id'], page: 1, limit: batch.length, ...(context ? { context } : {}) })
      for (const document of result.docs) {
        await input.authorization.assertDocument({ model, id: document.id, ...(document.locale ? { locale: document.locale } : input.locale ? { locale: input.locale } : {}), stage: input.stage, operation: 'read' })
        selected.set(document.id, document)
      }
    }
    for (const id of ids) { const document = selected.get(id); if (document) documents.push(document) }
    return documents
  }
  for (let page = 1; documents.length < input.maxDocuments; page++) {
    const result = await api.find({ model, ...(input.locale ? { locale: input.locale } : {}), stage: input.stage, ...(input.publication ? { publication: input.publication } : {}), ...(input.translation ? { translation: input.translation } : {}), ...(input.where ? { where: input.where } : {}), sort: input.sort ?? ['id'], page, limit: Math.min(100, input.maxDocuments), ...(context ? { context } : {}) })
    if (page === 1 && result.totalDocs > input.maxDocuments) throw new RangeError(`Export contains ${result.totalDocs} documents, above the ${input.maxDocuments} item limit.`)
    for (const document of result.docs) { await input.authorization.assertDocument({ model, id: document.id, ...(document.locale ? { locale: document.locale } : input.locale ? { locale: input.locale } : {}), stage: input.stage, operation: 'read' }); documents.push(document) }
    if (page >= result.totalPages || result.docs.length === 0) break
  }
  return documents
}

export type TransferMode = 'create' | 'update' | 'upsert'
export interface TransferAuthorization {
  readonly context?: OperationContext
  assertModel(input: { model: string; locale?: string; operation: 'read' | 'create' | 'update' | 'write' }): Promise<void> | void
  assertDocument(input: { model: string; id: string; locale?: string; stage?: 'draft' | 'published'; operation: 'read' | 'update' }): Promise<void> | void
  assertFields(input: { model: string; fields: readonly string[]; values?: Readonly<Record<string, JsonValue>>; locale?: string; operation: 'read' | 'write' }): Promise<void> | void
}
export type TransferFormat = 'json' | 'csv' | 'xlsx'
export interface TransferFieldMapping { readonly column: string; readonly field: string | null }
export interface TransferInspection { readonly format: TransferFormat; readonly headers?: readonly string[]; readonly worksheets?: readonly string[]; readonly items: number; readonly preview: readonly Readonly<Record<string, JsonValue>>[] }
export interface TransferValidationResult {
  readonly total: number
  readonly valid: number
  readonly invalid: number
  readonly warnings: number
  readonly creates: number
  readonly updates: number
  readonly issues: readonly TransferIssue[]
  readonly schemaFingerprint: string
}
export interface ImportOptions {
  readonly mode: TransferMode
  readonly match?: { readonly field: string }
  readonly locale?: string
  readonly context?: OperationContext
  readonly authorization: TransferAuthorization
  readonly locales?: (model: CompiledModel) => Promise<readonly string[]>
  readonly signal?: AbortSignal
  readonly onProgress?: (progress: { readonly processed: number; readonly total: number; readonly created: number; readonly updated: number; readonly failed: number; readonly unknown: number }) => void | Promise<void>
}
export interface ImportItemResult { readonly index: number; readonly id?: string; readonly outcome: 'created' | 'updated' | 'failed' | 'unknown' | 'not-processed'; readonly issues: readonly TransferIssue[] }
export interface ImportResult { readonly total: number; readonly processed: number; readonly created: number; readonly updated: number; readonly failed: number; readonly unknown: number; readonly cancelled: boolean; readonly items: readonly ImportItemResult[] }
export interface ContentTransferAPI {
  importJson(input: { readonly text: string; readonly options: ImportOptions; readonly limits?: TransferLimits }): Promise<ImportResult>
  exportJson(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly ids?: readonly string[]; readonly fields?: readonly string[]; readonly authorization: TransferAuthorization; readonly maxDocuments?: number }): Promise<ContentTransferFile>
  inspect(input: { readonly bytes: Uint8Array; readonly filename: string; readonly worksheet?: string; readonly limits?: TransferLimits }): Promise<TransferInspection>
  validate(input: { readonly bytes: Uint8Array; readonly filename: string; readonly model: string; readonly worksheet?: string; readonly mapping?: readonly TransferFieldMapping[]; readonly idColumn?: string; readonly localeColumn?: string; readonly locale?: string; readonly mode: TransferMode; readonly matchField?: string; readonly emptyCell?: 'omit' | 'empty-string' | 'null'; readonly authorization: TransferAuthorization; readonly limits?: TransferLimits }): Promise<TransferValidationResult>
  importFile(input: { readonly bytes: Uint8Array; readonly filename: string; readonly model: string; readonly worksheet?: string; readonly mapping?: readonly TransferFieldMapping[]; readonly idColumn?: string; readonly localeColumn?: string; readonly locale?: string; readonly mode: TransferMode; readonly matchField?: string; readonly emptyCell?: 'omit' | 'empty-string' | 'null'; readonly authorization: TransferAuthorization; readonly context?: OperationContext; readonly signal?: AbortSignal; readonly limits?: TransferLimits; readonly onProgress?: ImportOptions['onProgress'] }): Promise<ImportResult>
  exportFile(input: TransferExportInput & { readonly authorization: TransferAuthorization }): Promise<{ readonly bytes: Uint8Array; readonly contentType: string; readonly filename: string; readonly count: number }>
}

export interface TransferExportInput {
  readonly model: string
  readonly format: TransferFormat
  readonly locale?: string
  readonly locales?: readonly string[]
  readonly stage?: 'draft' | 'published'
  readonly publication?: 'draft' | 'published' | 'modified'
  readonly translation?: import('./operations/types.js').TranslationFilter
  readonly ids?: readonly string[]
  readonly where?: import('./operations/types.js').Where
  readonly sort?: readonly string[]
  readonly fields?: readonly string[]
  readonly maxDocuments?: number
}

export interface TransferJobOptions {
  readonly storage: readonly StorageAdapter[]
  readonly artifacts: TransferArtifactDatabaseOperations
  readonly databaseJobs: NonNullable<import('./database/types.js').DatabaseAdapter['jobs']>
  readonly jobs: () => JobsAPI
  readonly authorize: (ownerId: string, model: string, locale: string | undefined, stage: 'draft' | 'published', operation: 'import' | 'export', queryFields?: readonly string[]) => Promise<TransferAuthorization>
  readonly onCleanupError?: (error: unknown) => void
}

export interface ContentTransferBackgroundAPI {
  enqueueImport(input: {
    readonly ownerId: string
    readonly bytes: Uint8Array
    readonly filename: string
    readonly model: string
    readonly worksheet?: string
    readonly mapping?: readonly TransferFieldMapping[]
    readonly idColumn?: string
    readonly localeColumn?: string
    readonly locale?: string
    readonly mode: TransferMode
    readonly matchField?: string
    readonly emptyCell?: 'omit' | 'empty-string' | 'null'
    readonly authorization: TransferAuthorization
  }): Promise<JobExecution>
  enqueueExport(input: { readonly ownerId: string; readonly request: TransferExportInput; readonly authorization: TransferAuthorization }): Promise<JobExecution>
  get(input: { readonly jobId: string; readonly ownerId: string }): Promise<JobExecution | null>
  cancel(input: { readonly jobId: string; readonly ownerId: string }): Promise<boolean>
  download(input: { readonly jobId: string; readonly ownerId: string }): Promise<{ readonly body: ReadableStream<Uint8Array>; readonly size: number; readonly filename: string; readonly contentType: string } | null>
  getOutput(input: { readonly jobId: string; readonly ownerId: string }): Promise<TransferArtifactRecord | null>
  cleanupExpired(now?: Date, limit?: number): Promise<number>
}

export function createContentTransferBackgroundAPI(transfer: ContentTransferAPI, options: TransferJobOptions): {
  readonly api: ContentTransferBackgroundAPI
  readonly jobs: readonly (JobDefinition<TransferImportJobInput, JsonValue> | JobDefinition<TransferExportJobInput, JsonValue>)[]
} {
  const maxBytes = defaults.maxBytes
  const maxOutputBytes = 32 * 1024 * 1024
  const retentionMs = 7 * 24 * 60 * 60 * 1000
  const storageFor = (id: string) => options.storage.find(storage => storage.id === id)
  const removeArtifact = async (storage: StorageAdapter, id: string, key: string) => {
    try {
      await storage.delete(key)
      await options.artifacts.delete(id)
    } catch (error) { options.onCleanupError?.(error) }
  }
  const privateStorage = () => {
    const storage = options.storage.find(candidate => candidate.durable === true && candidate.capabilities.publiclyReadable === false)
    if (!storage) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Background Content Transfer requires a durable storage adapter that is explicitly private.')
    return storage
  }
  const storeBytes = async (storage: StorageAdapter, bytes: Uint8Array, filename: string, contentType: string, maxSize = maxBytes, key = crypto.randomUUID()) => {
    if (bytes.byteLength < 1 || bytes.byteLength > maxSize) throw new RangeError('Private transfer artifact exceeds its configured size limit.')
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } })
    return storage.put({ key, body, contentType, filename, maxBytes: maxSize })
  }
  const readStoredBytes = async (body: ReadableStream<Uint8Array>, size: number, limit: number) => {
    if (!Number.isSafeInteger(size) || size < 1 || size > limit) throw new RangeError('Private transfer artifact exceeds its configured size limit.')
    const reader = body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > limit || total > size) throw new RangeError('Private transfer artifact exceeded its declared size.')
        chunks.push(value)
      }
    } finally { reader.releaseLock() }
    if (total !== size) throw new TypeError('Private transfer artifact size does not match its stored metadata.')
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return bytes
  }
  const inputSchema = {
    parse(value: unknown): TransferImportJobInput | TransferExportJobInput {
      if (!isRecord(value) || (value.operation !== 'import' && value.operation !== 'export') ||
          typeof value.ownerId !== 'string' || typeof value.model !== 'string' || typeof value.jobId !== 'string') {
        throw new TypeError('Invalid content transfer job input.')
      }
      if (value.operation === 'import' && typeof value.filename === 'string' && typeof value.artifactId === 'string' && isRecord(value.config)) return value as unknown as TransferImportJobInput
      if (value.operation === 'export' && isRecord(value.request)) return value as unknown as TransferExportJobInput
      throw new TypeError('Invalid content transfer job input.')
    },
  }
  const importJob = defineJob<TransferImportJobInput, JsonValue>({
    name: 'content-transfer.import', input: inputSchema as { parse(value: unknown): TransferImportJobInput },
    maxAttempts: 1, manualRetry: false, timeoutMs: 60 * 60 * 1000,
    async authorize({ input, actor }) {
      if (actor.id !== input.ownerId) return false
      try { await options.authorize(actor.id, input.model, input.config.locale, 'draft', 'import'); return true }
      catch { return false }
    },
    async run({ input, actor, signal, reportProgress }) {
      if (actor.id !== input.ownerId) throw new OperationError('TRANSFER_ACCESS_DENIED', 'This transfer belongs to another initiating user.')
      const artifact = await options.artifacts.get({ jobId: input.jobId, ownerId: input.ownerId, purpose: 'input' })
      if (!artifact) throw new OperationError('OPERATION_NOT_FOUND', 'The private import artifact has expired or is unavailable.')
      const storage = storageFor(artifact.storageId)
      if (!storage || storage.durable !== true || storage.capabilities.publiclyReadable !== false) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'The private import storage adapter is unavailable.')
      const stored = await storage.get({ key: artifact.storageKey })
      if (!stored || stored.size > maxBytes) throw new OperationError('OPERATION_NOT_FOUND', 'The private import artifact is unavailable.')
      const bytes = await readStoredBytes(stored.body, stored.size, maxBytes)
      try {
        const authorization = await options.authorize(input.ownerId, input.model, input.config.locale, 'draft', 'import')
        await reportProgress({ percent: 0, phase: 'validating' })
        const result = await transfer.importFile({
          ...input.config, bytes, filename: artifact.filename, model: input.model,
          authorization, ...(authorization.context ? { context: authorization.context } : {}), signal,
          onProgress: async progress => reportProgress({
            percent: progress.total ? Math.floor(progress.processed / progress.total * 100) : 100,
            phase: 'importing',
            metadata: { processed: progress.processed, total: progress.total, created: progress.created, updated: progress.updated, failed: progress.failed, unknown: progress.unknown },
          }),
        })
        const compact = compactImportResult(result)
        if (result.unknown) throw new JobError('An import document has an unknown commit outcome. Review the current content before starting another import.',
          { code: 'TRANSFER_OUTCOME_UNKNOWN', retryable: false, result: compact })
        if (result.cancelled) throw new JobError('The import stopped between document transactions.',
          { code: 'CANCELLED', retryable: false, result: compact })
        return compact
      } finally {
        await removeArtifact(storage, artifact.id, artifact.storageKey)
      }
    },
  })
  const exportJob = defineJob<TransferExportJobInput, JsonValue>({
    name: 'content-transfer.export', input: inputSchema as { parse(value: unknown): TransferExportJobInput },
    maxAttempts: 1, manualRetry: false, timeoutMs: 60 * 60 * 1000,
    async authorize({ input, actor }) {
      if (actor.id !== input.ownerId) return false
      try { await options.authorize(actor.id, input.model, input.request.locale, input.request.stage ?? 'draft', 'export', transferQueryFields(input.request)); return true }
      catch { return false }
    },
    async run({ input, actor, signal, reportProgress, executionId }) {
      if (actor.id !== input.ownerId) throw new OperationError('TRANSFER_ACCESS_DENIED', 'This transfer belongs to another initiating user.')
      signal.throwIfAborted()
      const authorization = await options.authorize(input.ownerId, input.model, input.request.locale, input.request.stage ?? 'draft', 'export', transferQueryFields(input.request))
      await reportProgress({ percent: 5, phase: 'authorizing' })
      const exported = await transfer.exportFile({ ...input.request, authorization })
      signal.throwIfAborted()
      const storage = privateStorage()
      const storageKey = crypto.randomUUID()
      const artifactId = crypto.randomUUID()
      const expiresAt = new Date(Date.now() + retentionMs).toISOString()
      await options.artifacts.create({
          id: artifactId, jobId: executionId, ownerId: input.ownerId,
          storageId: storage.id, storageKey, purpose: 'output', filename: exported.filename,
          contentType: exported.contentType, size: exported.bytes.byteLength, expiresAt,
        })
      try {
        const stored = await storeBytes(storage, exported.bytes, exported.filename, exported.contentType, maxOutputBytes, storageKey)
        if (stored.size !== exported.bytes.byteLength) throw new TypeError('The private storage adapter returned an inconsistent file size.')
        signal.throwIfAborted()
        await reportProgress({ percent: 100, phase: 'ready', metadata: { count: exported.count } })
      } catch (error) {
        await removeArtifact(storage, artifactId, storageKey)
        throw error
      }
      return { artifactId: executionId, count: exported.count, filename: exported.filename, contentType: exported.contentType }
    },
  })
  const api: ContentTransferBackgroundAPI = {
    async enqueueImport(input) {
      await input.authorization.assertModel({ model: input.model, ...(input.locale ? { locale: input.locale } : {}), operation: 'write' })
      if (input.bytes.byteLength > maxBytes) throw new RangeError(`Transfer input exceeds the ${maxBytes}-byte limit.`)
      const storage = privateStorage()
      const jobId = crypto.randomUUID()
      const artifactId = crypto.randomUUID()
      const storageKey = crypto.randomUUID()
      let registrationStarted = false
      try {
        await options.artifacts.create({ id: artifactId, jobId, ownerId: input.ownerId, storageId: storage.id, storageKey,
          purpose: 'input', filename: input.filename, contentType: 'application/octet-stream', size: input.bytes.byteLength, expiresAt: new Date(Date.now() + retentionMs).toISOString() })
        const stored = await storeBytes(storage, input.bytes, input.filename, 'application/octet-stream', maxBytes, storageKey)
        if (stored.size !== input.bytes.byteLength) throw new TypeError('The private storage adapter returned an inconsistent file size.')
        registrationStarted = true
        return await options.jobs().enqueue('content-transfer.import', {
          operation: 'import', jobId, ownerId: input.ownerId, model: input.model,
          artifactId, filename: input.filename,
          config: { ...(input.worksheet ? { worksheet: input.worksheet } : {}), ...(input.mapping ? { mapping: input.mapping } : {}),
            ...(input.idColumn ? { idColumn: input.idColumn } : {}), ...(input.localeColumn ? { localeColumn: input.localeColumn } : {}),
            ...(input.locale ? { locale: input.locale } : {}), mode: input.mode, ...(input.matchField ? { matchField: input.matchField } : {}),
            ...(input.emptyCell ? { emptyCell: input.emptyCell } : {}) },
        }, { executionId: jobId, actor: { type: 'user', id: input.ownerId } })
      } catch (error) {
        const existing = registrationStarted ? await options.jobs().get(jobId).catch(() => undefined) : null
        if (existing) return existing
        // An unavailable job store cannot establish whether a worker already owns the input.
        if (existing === null) await removeArtifact(storage, artifactId, storageKey)
        throw error
      }
    },
    async get({ jobId, ownerId }) {
      const stored = await options.databaseJobs.get(jobId)
      if (!stored || stored.actorType !== 'user' || stored.actorId !== ownerId ||
          stored.name !== 'content-transfer.import' && stored.name !== 'content-transfer.export') return null
      const parsed = inputSchema.parse(stored.input)
      const stage = parsed.operation === 'export' ? parsed.request.stage ?? 'draft' : 'draft'
      await options.authorize(ownerId, parsed.model, parsed.operation === 'export' ? parsed.request.locale : parsed.config.locale, stage, parsed.operation,
        parsed.operation === 'export' ? transferQueryFields(parsed.request) : undefined)
      const execution = await options.jobs().get(jobId)
      if (!execution) return null
      if (stored.name === 'content-transfer.export') {
        const { result: _result, progress, ...safeExecution } = execution
        void _result
        return { ...safeExecution, ...(progress ? { progress: {
          ...(progress.percent !== undefined ? { percent: progress.percent } : {}),
          ...(progress.phase !== undefined ? { phase: progress.phase } : {}),
        } } : {}) }
      }
      if (execution.result && isRecord(execution.result) && stored.name === 'content-transfer.import') {
        const result = Object.fromEntries(['total', 'processed', 'created', 'updated', 'failed', 'unknown', 'cancelled']
          .filter(key => Object.hasOwn(execution.result as Record<string, unknown>, key))
          .map(key => [key, (execution.result as Record<string, unknown>)[key]]))
        return { ...execution, result: result as JsonValue }
      }
      return execution
    },
    async cancel({ jobId, ownerId }) {
      const stored = await options.databaseJobs.get(jobId)
      if (!stored || stored.actorType !== 'user' || stored.actorId !== ownerId ||
          stored.name !== 'content-transfer.import' && stored.name !== 'content-transfer.export') return false
      const parsed = inputSchema.parse(stored.input)
      const stage = parsed.operation === 'export' ? parsed.request.stage ?? 'draft' : 'draft'
      await options.authorize(ownerId, parsed.model, parsed.operation === 'export' ? parsed.request.locale : parsed.config.locale, stage, parsed.operation,
        parsed.operation === 'export' ? transferQueryFields(parsed.request) : undefined)
      return options.jobs().cancel(jobId)
    },
    async download({ jobId, ownerId }) {
      const storedJob = await options.databaseJobs.get(jobId)
      if (!storedJob || storedJob.status !== 'succeeded' || storedJob.actorType !== 'user' || storedJob.actorId !== ownerId || storedJob.name !== 'content-transfer.export') return null
      const parsed = inputSchema.parse(storedJob.input)
      if (parsed.operation !== 'export') return null
      const artifact = await options.artifacts.get({ jobId, ownerId, purpose: 'output' })
      if (!artifact || artifact.expiresAt <= new Date().toISOString()) return null
      const storage = storageFor(artifact.storageId)
      if (!storage || storage.durable !== true || storage.capabilities.publiclyReadable !== false) return null
      const stored = await storage.get({ key: artifact.storageKey })
      if (!stored || stored.size > maxOutputBytes) return null
      const oldBytes = await readStoredBytes(stored.body, stored.size, maxOutputBytes)
      const authorization = await options.authorize(ownerId, parsed.model, parsed.request.locale, parsed.request.stage ?? 'draft', 'export', transferQueryFields(parsed.request))
      const current = await transfer.exportFile({ ...parsed.request, authorization })
      if (!equalBytes(oldBytes, current.bytes) || current.filename !== artifact.filename || current.contentType !== artifact.contentType) return null
      return { body: streamBytes(oldBytes), size: oldBytes.byteLength, filename: artifact.filename, contentType: artifact.contentType }
    },
    async enqueueExport(input) {
      await input.authorization.assertModel({ model: input.request.model, ...(input.request.locale ? { locale: input.request.locale } : {}), operation: 'read' })
      const jobId = crypto.randomUUID()
      return options.jobs().enqueue('content-transfer.export', {
        operation: 'export', jobId, ownerId: input.ownerId, model: input.request.model, request: input.request,
      }, { executionId: jobId, actor: { type: 'user', id: input.ownerId } })
    },
    getOutput: input => options.artifacts.get({ ...input, purpose: 'output' }),
    async cleanupExpired(now = new Date(), limit = 100) {
      let removed = 0
      for (const artifact of await options.artifacts.listExpired(now.toISOString(), limit)) {
        try {
          const storage = storageFor(artifact.storageId)
          if (!storage) throw new Error('The transfer artifact storage adapter is unavailable for cleanup.')
          await storage.delete(artifact.storageKey)
          await options.artifacts.delete(artifact.id)
          removed++
        } catch (error) { options.onCleanupError?.(error) }
      }
      return removed
    },
  }
  return { api, jobs: [importJob, exportJob] }
}

interface TransferImportJobInput {
  readonly operation: 'import'
  readonly jobId: string
  readonly ownerId: string
  readonly model: string
  readonly artifactId: string
  readonly filename: string
  readonly config: Omit<Parameters<ContentTransferAPI['importFile']>[0], 'bytes' | 'filename' | 'model' | 'authorization' | 'context' | 'signal' | 'limits'>
}
interface TransferExportJobInput { readonly operation: 'export'; readonly jobId: string; readonly ownerId: string; readonly model: string; readonly request: TransferExportInput }

function compactImportResult(result: ImportResult): JsonValue {
  return {
    total: result.total, processed: result.processed, created: result.created, updated: result.updated,
    failed: result.failed, unknown: result.unknown, cancelled: result.cancelled,
  }
}

function streamBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } })
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false
  for (let index = 0; index < left.byteLength; index++) if (left[index] !== right[index]) return false
  return true
}

/** Fields that influence selection are protected as reads just like exported values. */
function transferQueryFields(input: TransferExportInput): readonly string[] {
  const paths = new Set<string>()
  const visit = (where: import('./operations/types.js').Where | undefined): void => {
    if (!where) return
    for (const [path, condition] of Object.entries(where)) {
      if (path === 'and' || path === 'or') {
        if (Array.isArray(condition)) for (const child of condition) visit(child)
      } else if (path !== 'id' && condition !== undefined) paths.add(path)
    }
  }
  visit(input.where)
  for (const field of input.sort ?? []) {
    const path = field.startsWith('-') || field.startsWith('+') ? field.slice(1) : field
    if (path !== 'id') paths.add(path)
  }
  return [...paths]
}

export function createContentTransferAPI(api: LocalAPI, schema: CompiledSchema, options: { readonly richText?: RichTextFeatureRegistry; readonly validateCustomField?: (field: import('./schema.js').CompiledField, value: JsonValue, path: string) => import('./errors.js').OperationMessage | undefined; readonly locales?: (model: CompiledModel) => Promise<readonly string[]> } = {}): ContentTransferAPI {
  return {
    async inspect(input) {
      const source = await readTransferFile(input.bytes, input.filename, input.limits, input.worksheet, false)
      if (source.kind === 'json') return { format: 'json', items: source.file.documents.length, preview: source.file.documents.slice(0, 5).map(doc => ({ model: doc.model, ...(doc.id ? { id: doc.id } : {}) })) }
      return { format: source.format, headers: source.headers, ...(source.worksheets ? { worksheets: source.worksheets } : {}), items: source.rows.length, preview: source.rows.slice(0, 5) }
    },
    async validate(input) {
      const source = await readTransferFile(input.bytes, input.filename, input.limits, input.worksheet)
      const model = schema.models.find(candidate => candidate.id === input.model)
      if (!model || model.singleton || model.upload) throw new TypeError('Transfer supports registered non-upload collections only.')
      const file = source.kind === 'json' ? source.file : tabularToTransfer(model, source.rows, input.mapping ?? suggestTransferMapping(model, source.headers), {
        ...(input.idColumn ? { idColumn: input.idColumn } : {}), ...(input.localeColumn ? { localeColumn: input.localeColumn } : {}), ...(input.locale ? { locale: input.locale } : {}), ...(input.emptyCell ? { emptyCell: input.emptyCell } : {}),
      })
      return validateContentTransfer(api, schema, file, { model: input.model, mode: input.mode, ...(input.matchField ? { matchField: input.matchField } : {}), ...(input.locale ? { locale: input.locale } : {}), authorization: input.authorization, ...(options.locales ? { locales: options.locales } : {}), ...(options.richText ? { richText: options.richText } : {}), ...(options.validateCustomField ? { validateCustomField: options.validateCustomField } : {}) })
    },
    async importFile(input) {
      const source = await readTransferFile(input.bytes, input.filename, input.limits, input.worksheet)
      const model = schema.models.find(candidate => candidate.id === input.model)
      if (!model || model.singleton || model.upload) throw new TypeError('Transfer supports registered non-upload collections only.')
      const file = source.kind === 'json' ? source.file : tabularToTransfer(model, source.rows, input.mapping ?? suggestTransferMapping(model, source.headers), {
        ...(input.idColumn ? { idColumn: input.idColumn } : {}), ...(input.localeColumn ? { localeColumn: input.localeColumn } : {}), ...(input.locale ? { locale: input.locale } : {}), ...(input.emptyCell ? { emptyCell: input.emptyCell } : {}),
      })
      return executeContentImport(api, schema, file, { mode: input.mode, ...(input.matchField ? { match: { field: input.matchField } } : {}), ...(input.locale ? { locale: input.locale } : {}), authorization: input.authorization, ...(options.locales ? { locales: options.locales } : {}), ...(input.context ? { context: input.context } : {}), ...(input.signal ? { signal: input.signal } : {}), ...(input.onProgress ? { onProgress: input.onProgress } : {}) })
    },
    async importJson({ text, options: importOptions, limits }) {
      const file = parseContentTransferJson(text, limits)
      return executeContentImport(api, schema, file, { ...importOptions, ...(options.locales && !importOptions.locales ? { locales: options.locales } : {}) })
    },
    async exportJson(input) {
      const model = schema.models.find(candidate => candidate.id === input.model)
      if (!model || model.singleton || model.upload) throw new TypeError('Transfer export supports registered non-upload collections only.')
      await input.authorization.assertModel({ model: model.id, ...(input.locale ? { locale: input.locale } : {}), operation: 'read' })
      const maxDocuments = Math.min(input.maxDocuments ?? 2_000, 2_000)
      const documents = await selectTransferDocuments(api, model.id, { stage: input.stage ?? 'draft', ...(input.ids ? { ids: input.ids } : {}), ...(input.locale ? { locale: input.locale } : {}), maxDocuments, authorization: input.authorization })
      const fields = input.fields ?? model.fields.filter(field => field.type !== 'computed' && field.type !== 'generated' && !field.readOnly).map(field => field.name)
      await input.authorization.assertFields({ model: model.id, fields, ...(input.locale ? { locale: input.locale } : {}), operation: 'read' })
      return exportContentTransfer(model, documents, { ...(input.locale ? { locales: [input.locale] } : {}), fields, state: input.stage ?? 'draft' })
    },
    async exportFile(input) {
      const model = schema.models.find(candidate => candidate.id === input.model)
      if (!model || model.singleton || model.upload) throw new TypeError('Transfer export supports registered non-upload collections only.')
      const stage = input.stage ?? 'draft'
      await input.authorization.assertModel({ model: model.id, ...(input.locale ? { locale: input.locale } : {}), operation: 'read' })
      const maxDocuments = Math.min(input.maxDocuments ?? 2_000, 2_000)
      const locales = model.localization === 'none' ? [] : input.locale ? [input.locale] : input.locales ?? await options.locales?.(model) ?? []
      if (model.localization !== 'none' && !locales.length) throw new TypeError('Select one or more registered locales for export.')
      if (model.localization !== 'none' && options.locales) {
        const allowed = new Set(await options.locales(model))
        for (const locale of locales) if (!allowed.has(locale)) throw new TypeError(`Locale "${locale}" is not registered and enabled for model "${model.id}".`)
      }
      const maxVariants = 10_000
      const selection = { stage, ...(input.publication ? { publication: input.publication } : {}), ...(input.translation ? { translation: input.translation } : {}), ...(input.ids ? { ids: input.ids } : {}), ...(input.where ? { where: input.where } : {}), ...(input.sort ? { sort: input.sort } : {}), authorization: input.authorization }
      const documents: LocalDocument[] = []
      if (model.localization === 'none') documents.push(...await selectTransferDocuments(api, model.id, { ...selection, maxDocuments, authorization: input.authorization }))
      else for (const locale of locales) {
        const remaining = maxVariants - documents.length
        if (remaining <= 0) throw new RangeError(`Export contains more than ${maxVariants} localized records, above the transfer limit.`)
        documents.push(...await selectTransferDocuments(api, model.id, { ...selection, locale, maxDocuments: Math.min(maxDocuments, remaining), authorization: input.authorization }))
      }
      const uniqueDocumentCount = new Set(documents.map(document => document.id)).size
      if (uniqueDocumentCount > maxDocuments) throw new RangeError(`Export contains more than ${maxDocuments} documents, above the transfer limit.`)
      const selectedFields = input.fields ?? model.fields.filter(field => field.type !== 'computed' && field.type !== 'generated' && !field.readOnly).map(field => field.name)
      const eligible = new Set(allFields(model.fields).filter(field => field.type !== 'computed' && field.type !== 'generated' && !field.readOnly).map(field => field.path))
      for (const field of selectedFields) if (!eligible.has(field)) throw new TypeError(`Field "${field}" is not an eligible content field.`)
      await Promise.all((locales.length ? locales : [undefined]).map(locale => input.authorization.assertFields({ model: model.id, fields: selectedFields, ...(locale ? { locale } : {}), operation: 'read' })))
      const file = exportContentTransfer(model, documents, { ...(locales.length ? { locales } : {}), fields: selectedFields, state: stage })
      if (input.format === 'json') return { bytes: boundedExport(new TextEncoder().encode(serializeContentTransferJson(file))), contentType: 'application/vnd.aonida.content+json; charset=utf-8', filename: `${model.id}-content.json`, count: uniqueDocumentCount }
      const { headers, rows } = tabularExport(model, file, selectedFields)
      if (input.format === 'csv') {
        const spreadsheetRows = rows.map(row => Object.fromEntries(headers.map(path => {
          const field = path === 'id' || path === 'locale' ? undefined : fieldValue(model, path)
          const value = row[path] ?? ''
          const exact = (field?.dataType === 'bigInteger' || field?.dataType === 'decimal') && /^[+-]?\d+(?:\.\d+)?$/.test(value)
          return [path, exact ? `'${value}` : value]
        })))
        return { bytes: boundedExport(new TextEncoder().encode(serializeTransferCsv(headers, spreadsheetRows, { spreadsheetSafe: true }))), contentType: 'text/csv; charset=utf-8', filename: `${model.id}-content.csv`, count: uniqueDocumentCount }
      }
      const xlsxRows = [headers, ...rows.map(row => headers.map(header => xlsxCellValue(row[header] ?? '')))]
      const bytes = boundedExport(await writeXlsx({ sheets: [{ name: 'Content', rows: xlsxRows }] }))
      return { bytes, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: `${model.id}-content.xlsx`, count: uniqueDocumentCount }
    },
  }
}

/** Bounded, per-document writes; every write runs through the authoritative Local API. No publish/delete operations occur. */
export async function executeContentImport(api: LocalAPI, schema: CompiledSchema, file: ContentTransferFile, options: ImportOptions): Promise<ImportResult> {
  const outcomes: ImportItemResult[] = []; let created = 0, updated = 0, failed = 0, unknown = 0, cancelled = false, stoppedAfterUnknown = false
  const seen = new Set<string>()
  for (let index = 0; index < file.documents.length; index++) {
    const item = file.documents[index]!
    if (options.signal?.aborted) { cancelled = true; break }
    let transactionCallbackCompleted = false
    try {
      const model = schema.models.find(candidate => candidate.id === item.model)
      if (!model || model.singleton || model.upload) throw new Error('Transfer supports registered non-upload collections only.')
      const localeEntries = model.localization === 'none' ? [] : Object.entries(item.locales ?? {})
      assertTransferShape(model, item)
      const selectedLocales = options.locale ? localeEntries.filter(([locale]) => locale === options.locale) : localeEntries
      if (model.localization !== 'none' && !selectedLocales.length) throw new Error('Transfer item does not contain the selected registered locale.')
      if (model.localization !== 'none' && options.locales) {
        const allowed = new Set(await options.locales(model))
        for (const [locale] of selectedLocales) if (!allowed.has(locale)) throw new Error(`Locale "${locale}" is not registered and enabled for this model.`)
      }
      const locale = selectedLocales[0]?.[0]
      const scoped = model.localization === 'none' ? [item.data ?? {}] : selectedLocales.map(([, data]) => data)
      const shared = model.localization === 'field' ? item.shared ?? {} : {}
      for (const values of scoped) assertWritableFields(model.fields, values)
      if (Object.keys(shared).length) assertWritableFields(model.fields, shared)
      const matchingData = { ...shared, ...(scoped[0] ?? {}) }
      for (const [localeValue, data] of model.localization === 'none' ? [[undefined, item.data ?? {}] as const] : selectedLocales) {
        const fields = Object.keys(data)
        await options.authorization.assertFields({ model: item.model, fields, values: data, ...(localeValue ? { locale: localeValue } : {}), operation: 'write' })
      }
      if (Object.keys(shared).length) await options.authorization.assertFields({ model: item.model, fields: Object.keys(shared), values: shared, ...(locale ? { locale } : {}), operation: 'write' })
      const match = options.match ? matchValue(model, item, matchingData, options.match.field) : undefined
      const duplicateKey = `${item.model}\0${options.match ? `${options.match.field}:${JSON.stringify(match)}` : item.id ?? `row:${index}`}`
      if (seen.has(duplicateKey)) throw new Error('Duplicate matching identity in transfer input.')
      seen.add(duplicateKey)
      if (options.match) {
        await options.authorization.assertModel({ model: item.model, ...(locale ? { locale } : {}), operation: 'read' })
        await options.authorization.assertFields({ model: item.model, fields: [options.match.field], ...(locale ? { locale } : {}), operation: 'read' })
      }
      let current = item.id ? await api.findById({ model: item.model, id: item.id, ...(locale ? { locale } : {}), stage: 'draft', ...(options.context ? { context: options.context } : {}) }) : null
      // A localized document can exist even when the selected locale has not
      // been created yet. Resolve identity through its existing locales before
      // applying create/update/upsert semantics.
      if (item.id && model.localization !== 'none' && !current) {
        const translations = await api.getTranslations({ model: item.model, id: item.id, stage: 'draft', ...(options.context ? { context: options.context } : {}) })
        const existingLocale = translations?.translations[0]?.locale
        if (existingLocale) current = await api.findById({ model: item.model, id: item.id, locale: existingLocale, stage: 'draft', ...(options.context ? { context: options.context } : {}) })
      }
      if (options.match) {
        const matches = await api.find({ model: item.model, ...(locale ? { locale } : {}), stage: 'draft', where: { [options.match.field]: { eq: match! } }, page: 1, limit: 2, ...(options.context ? { context: options.context } : {}) })
        if (matches.totalDocs > 1 || matches.docs.length > 1) throw new Error('Matching field resolves to multiple documents.')
        if (current && matches.docs[0] && current.id !== matches.docs[0].id) throw new Error('Document ID and unique field resolve to different documents.')
        current = current ?? matches.docs[0] ?? null
      }
      if (options.mode === 'create' && current) throw new Error('Document already exists; create mode never overwrites.')
      if (options.mode === 'update' && !current) throw new Error('Update target does not exist.')
      if (options.mode === 'upsert' && !options.match && !item.id) throw new Error('Upsert requires a document ID or an explicit unique matching field.')
      if (current) {
        await options.authorization.assertModel({ model: item.model, ...(locale ? { locale } : {}), operation: 'update' })
        await options.authorization.assertDocument({ model: item.model, id: current.id, ...(locale ? { locale } : {}), operation: 'update' })
      }
      else await options.authorization.assertModel({ model: item.model, ...(locale ? { locale } : {}), operation: 'create' })
      if (options.signal?.aborted) { cancelled = true; break }
      const operationResult = await api.transaction(async tx => {
        if (!current) {
          const firstData = model.localization === 'none' ? item.data ?? {} : { ...shared, ...(selectedLocales[0]?.[1] ?? {}) }
          const document = await tx.create({ model: item.model, ...(item.id ? { id: item.id } : {}), ...(locale ? { locale } : {}), data: firstData, mode: 'draft', ...(options.context ? { context: options.context } : {}) })
          for (const [nextLocale, nextData] of selectedLocales.slice(1)) await tx.createLocale({ model: item.model, id: document.id, locale: nextLocale, data: nextData, ...(document.version === undefined ? {} : { expectedVersion: document.version }), ...(options.context ? { context: options.context } : {}) })
          transactionCallbackCompleted = true
          return { id: document.id, outcome: 'created' as const }
        }
        let version = current.version
        if (model.localization === 'field' && Object.keys(shared).length) {
          const saved = await tx.update({ model: item.model, id: current.id, scope: 'shared', data: shared, ...(version === undefined ? {} : { expectedVersion: version }), mode: 'draft', ...(options.context ? { context: options.context } : {}) })
          version = saved.version
        }
        for (const [nextLocale, nextData] of selectedLocales) {
          const variant = await tx.findById({ model: item.model, id: current.id, ...(nextLocale ? { locale: nextLocale } : {}), stage: 'draft', ...(options.context ? { context: options.context } : {}) })
          if (variant) {
            const saved = await tx.update({ model: item.model, id: current.id, ...(nextLocale ? { locale: nextLocale, scope: 'localized' as const } : {}), data: nextData, ...(version === undefined ? {} : { expectedVersion: version }), mode: 'draft', ...(options.context ? { context: options.context } : {}) })
            version = saved.version
          } else await tx.createLocale({ model: item.model, id: current.id, locale: nextLocale, data: nextData, ...(version === undefined ? {} : { expectedVersion: version }), ...(options.context ? { context: options.context } : {}) })
        }
        transactionCallbackCompleted = true
        return { id: current.id, outcome: 'updated' as const }
      })
      if (operationResult.outcome === 'created') created++; else updated++
      outcomes.push({ index: index + 1, id: operationResult.id, outcome: operationResult.outcome, issues: [] })
    } catch (error) {
      if (transactionCallbackCompleted) {
        unknown++
        stoppedAfterUnknown = true
        outcomes.push({ index: index + 1, ...(item.id ? { id: item.id } : {}), outcome: 'unknown', issues: [{ item: index + 1, code: 'COMMIT_OUTCOME_UNKNOWN', severity: 'warning', message: 'The native operation completed, but its final commit or post-commit result could not be confirmed. Reconcile this document before retrying.' }] })
        break
      }
      failed++
      outcomes.push({ index: index + 1, ...(item.id ? { id: item.id } : {}), outcome: 'failed', issues: [{ item: index + 1, code: 'IMPORT_FAILED', severity: 'error', message: safeError(error) }] })
    }
    if (options.signal?.aborted) { cancelled = true; break }
    try {
      await options.onProgress?.({ processed: created + updated + failed + unknown, total: file.documents.length, created, updated, failed, unknown })
    } catch (error) {
      if (!options.signal?.aborted) throw error
      cancelled = true
      break
    }
  }
  if (cancelled || stoppedAfterUnknown) for (let index = outcomes.length; index < file.documents.length; index++) { const item = file.documents[index]!; outcomes.push({ index: index + 1, ...(item.id ? { id: item.id } : {}), outcome: 'not-processed', issues: [] }) }
  return { total: file.documents.length, processed: outcomes.filter(item => item.outcome !== 'not-processed').length, created, updated, failed, unknown, cancelled, items: outcomes }
}

export function exportContentTransfer(model: CompiledModel, documents: readonly LocalDocument[], options: { locales?: readonly string[]; fields?: readonly string[]; state?: 'draft' | 'published' } = {}): ContentTransferFile {
  const fields = options.fields ? new Set(options.fields) : undefined
  const tree = (definitions: CompiledModel['fields'], prefix = ''): CompiledModel['fields'] => definitions.flatMap(field => {
    const path = prefix ? `${prefix}.${field.name}` : field.name
    if (field.type === 'computed' || field.type === 'generated' || field.readOnly) return []
    const children = field.type === 'group' ? tree(field.fields ?? [], path) : []
    if (fields && !fields.has(path) && !children.length) return []
    return [{ ...field, ...(children.length ? { fields: children } : {}) }]
  })
  const selected = tree(model.fields)
  const sharedFields = model.localization === 'field' ? selected.filter(field => !field.localized) : []
  const localizedFields = model.localization === 'document' ? selected : selected.filter(field => field.localized)
  const pick = (data: Readonly<Record<string, JsonValue>>, definitions: CompiledModel['fields']): Record<string, JsonValue> => Object.fromEntries(definitions.filter(field => Object.hasOwn(data, field.name)).map(field => [field.name, field.type === 'group' && field.fields && data[field.name] && typeof data[field.name] === 'object' && !Array.isArray(data[field.name]) ? pick(data[field.name] as Record<string, JsonValue>, field.fields) : data[field.name]!]))
  const grouped = new Map<string, { first: LocalDocument; shared: Record<string, JsonValue>; locales: Record<string, Record<string, JsonValue>> }>()
  for (const document of documents) {
    const data = document as Readonly<Record<string, JsonValue>>
    if (model.localization === 'none') { grouped.set(document.id, { first: document, shared: {}, locales: { '': pick(data, selected) } }); continue }
    const locale = document.locale
    if (locale && options.locales && !options.locales.includes(locale)) continue
    const entry = grouped.get(document.id) ?? { first: document, shared: pick(data, sharedFields), locales: {} }
    if (locale) entry.locales[locale] = pick(data, localizedFields)
    grouped.set(document.id, entry)
  }
  return { format: 'aonida-content', version: 1, documents: [...grouped].map(([id, entry]) => model.localization === 'none'
    ? { model: model.id, id, state: options.state ?? 'draft', data: entry.locales[''] ?? {} }
    : { model: model.id, id, state: options.state ?? 'draft', ...(model.localization === 'field' ? { shared: entry.shared } : {}), ...(Object.keys(entry.locales).length ? { locales: entry.locales } : {}) }) }
}

function matchValue(model: CompiledModel, item: ContentTransferDocument, data: Readonly<Record<string, JsonValue>>, path: string): JsonValue {
  const parts = path.split('.')
  if (parts.length !== 1) throw new Error('Matching currently supports top-level fields only.')
  const field = model.fields.find(candidate => candidate.name === parts[0])
  if (!field?.unique || field.type === 'computed' || field.type === 'generated' || field.readOnly) throw new Error(`Field "${path}" is not an eligible unique matching field.`)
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
