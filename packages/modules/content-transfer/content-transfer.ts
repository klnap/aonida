import { assertReview, reviewBinding, selectReviewItems, targetFingerprint } from './review.js'
import { requireLifecycleAction } from 'aonida/models/lifecycle'
import { checkPredicateInput, predicateFields } from 'aonida/models/predicate-input'
import { createHash } from 'node:crypto'
import { Job, JobError } from '../jobs/jobs.js'
import { z } from 'zod'
import { validDate, validDateTime } from 'aonida/models/validation'
import { OperationError } from 'aonida/errors'
import type { CompiledModel, CompiledSchema } from 'aonida/models/schema'
import type { JobDefinition } from '../jobs/jobs.js'
import type { JsonValue } from 'aonida/models'
import type { LocalAPI, LocalDocument } from '../content/types.js'
import type { StorageAdapter } from 'aonida/storage'
import { assertInputScope, splitAndValidateDocument } from '../content/validation.js'
import type { ImportExportAPI, ImportExportBackgroundAPI, ImportExportDocument, ImportExportFile, ImportExportOptions, ImportItemResult, ImportOptions, ImportResult, ImportExportAuthorization, ExportInput, ImportFieldMapping, ImportExportIssue, TransferJobOptions, TransferGrant, ImportExportLimits, ImportMode, ImportValidationResult } from './contracts.js'
import { columnToIndex, detectSpreadsheetFormat, openXlsx, writeXlsx } from 'openjsxl'
import type { CellValue, Worksheet } from 'openjsxl'

const defaults = { maxBytes: 16 * 1024 * 1024, maxDocuments: 2_000, maxDepth: 32, maxValueBytes: 1024 * 1024 } as const

export function parseImportExportJson(text: string, limits: ImportExportLimits = {}): ImportExportFile {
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
  return value as unknown as ImportExportFile
}

export function serializeImportExportJson(file: ImportExportFile): string {
  return `${JSON.stringify(file, null, 2)}\n`
}

/** RFC 4180 style parser with explicit cell and row bounds. The first row is the header. */
export function parseImportExportCsv(input: string, options: { delimiter?: ',' | ';' | '\t'; maxRows?: number; maxColumns?: number; maxCellBytes?: number } = {}): readonly Readonly<Record<string, string>>[] {
  return parseCsvTable(input, { ...(options.delimiter ? { delimiter: options.delimiter } : {}), maxRows: options.maxRows ?? 2_000, maxColumns: options.maxColumns ?? 200, maxCellBytes: options.maxCellBytes ?? 1024 * 1024 }).rows
}

export function serializeImportExportCsv(headers: readonly string[], rows: readonly Readonly<Record<string, string>>[], options: { spreadsheetSafe?: boolean } = {}): string {
  const quote = (value: string) => {
    const numeric = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())
    const formula = /^[\s\u0000-\u0020]*[=+@]/.test(value) || /^[\s\u0000-\u0020]*-(?!\d)/.test(value)
    const safe = options.spreadsheetSafe && formula && !numeric ? `'${value}` : value
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
  }
  return [headers, ...rows.map(row => headers.map(header => row[header] ?? ''))].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n'
}

type TabularSource = { readonly kind: 'tabular'; readonly format: 'csv' | 'xlsx'; readonly headers: readonly string[]; readonly rows: readonly Readonly<Record<string, JsonValue>>[]; readonly worksheets?: readonly string[] }
type TransferSource = { readonly kind: 'json'; readonly format: 'json'; readonly file: ImportExportFile } | TabularSource

async function readTransferFile(bytes: Uint8Array, filename: string, limits: ImportExportLimits = {}, worksheet?: string, requireWorksheet = true): Promise<TransferSource> {
  const maxBytes = limits.maxBytes ?? defaults.maxBytes
  if (bytes.byteLength > maxBytes) throw new RangeError(`Transfer input exceeds the ${maxBytes}-byte limit.`)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text: string
  try { text = decoder.decode(bytes) } catch { text = '' }
  const prefix = text.slice(0, 256).trimStart()
  if (prefix.startsWith('{')) return { kind: 'json', format: 'json', file: parseImportExportJson(text, limits) }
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
  const pushRecord = () => {
    if (record.some(cell => cell !== '') || !records.length) records.push(record)
    if (records.length > options.maxRows + 1) throw new RangeError('CSV row count exceeds the limit.')
    record = []
  }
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
      pushRecord()
    } else value += char
    if (value.length > options.maxCellBytes) throw new RangeError('CSV cell exceeds the byte limit.')
  }
  if (quoted) throw new TypeError('CSV contains an unterminated quoted value.')
  if (value.length || record.length || afterQuote) { pushCell(); pushRecord() }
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

async function readWorksheet(sheet: Worksheet, worksheets: readonly string[], limits: ImportExportLimits): Promise<TabularSource> {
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
  const headers = Array.from(headerCells, value => typeof value === 'string' ? value.trim() : value == null ? '' : String(value))
  if (headers.length > maxColumns || headers.some(value => !value) || new Set(headers).size !== headers.length) throw new TypeError('Worksheet headers must be non-empty, unique text values.')
  const rows = allRows.slice(headerIndex + 1).filter(row => row?.some(value => value !== undefined && value !== '' && value !== null)).map((row, i) => {
    if (row.length > headers.length && row.slice(headers.length).some(value => value !== undefined && value !== '' && value !== null)) throw new TypeError(`Worksheet row ${headerIndex + i + 2} has values outside the header columns.`)
    return Object.fromEntries(headers.map((header, index) => [header, row[index] ?? '']))
  })
  return { kind: 'tabular', format: 'xlsx', headers, rows, worksheets }
}

function suggestTransferMapping(model: CompiledModel, headers: readonly string[]): readonly ImportFieldMapping[] {
  const paths = allFields(model.fields).filter(field => field.type !== 'computed' && field.type !== 'generated' && !field.readOnly && !field.sensitive).map(field => field.path)
  const names = new Set(paths)
  return headers.map(column => ({ column, field: names.has(column) ? column : null }))
}

function tabularToTransfer(model: CompiledModel, rows: readonly Readonly<Record<string, JsonValue>>[], mappings: readonly ImportFieldMapping[], options: { idColumn?: string; localeColumn?: string; locale?: string; emptyCell?: 'omit' | 'empty-string' | 'null' }): ImportExportFile {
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
    if (!field || field.type === 'computed' || field.type === 'generated' || field.readOnly || field.sensitive) throw new TypeError(`Field "${mapping.field}" is not an eligible content field.`)
  }
  const documents: ImportExportDocument[] = rows.map((row, index) => {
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
      else if (model.localization === 'document') setGroupPath(localized, mapping.field, value)
      else assignScopedCell(field, mapping.field, value, shared, localized)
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
  const grouped = new Map<string, ImportExportDocument>()
  for (const [index, document] of documents.entries()) {
    const id = document.id!
    const previous = grouped.get(id)
    if (!previous) { grouped.set(id, document); continue }
    const locale = Object.keys(document.locales ?? {})[0]!
    if (previous.locales?.[locale]) throw new OperationError('INVALID_OPERATION', `Duplicate document ID and locale at input row ${index + 2}.`)
    if (model.localization === 'field' && JSON.stringify(previous.shared ?? {}) !== JSON.stringify(document.shared ?? {})) throw new OperationError('INVALID_OPERATION', `Shared values disagree across locale rows at input row ${index + 2}.`)
    grouped.set(id, { ...previous, locales: { ...(previous.locales ?? {}), ...document.locales } })
  }
  return { format: 'aonida-content', version: 1, documents: [...grouped.values()] }
}

function assignScopedCell(field: CompiledModel['fields'][number], path: string, value: JsonValue, shared: Record<string, JsonValue>, localized: Record<string, JsonValue>): void {
  if (field.type === 'group' && isRecord(value)) {
    const children = field.fields ?? []
    for (const name of Object.keys(value)) {
      const child = children.find(candidate => candidate.name === name)
      if (!child || child.type === 'computed' || child.type === 'generated' || child.readOnly) {
        throw new OperationError('INVALID_OPERATION', 'Group cells must contain only writable content fields.')
      }
    }
    for (const child of children) {
      if (Object.hasOwn(value, child.name)) assignScopedCell(child, `${path}.${child.name}`, value[child.name] as JsonValue, shared, localized)
    }
    return
  }
  setGroupPath(field.localized ? localized : shared, path, value)
}

function transferValue(value: JsonValue, dataType: string): JsonValue {
  if (typeof value !== 'string') {
    if (dataType === 'bigInteger' || dataType === 'decimal' || dataType === 'json' || dataType === 'richText' || dataType === 'group' || dataType === 'array' || dataType === 'blocks' || dataType === 'relationship') {
      throw new OperationError('INVALID_OPERATION', `This field type requires a text cell containing its exact string or JSON representation.`)
    }
    return value
  }
  if ((dataType === 'bigInteger' || dataType === 'decimal') && /^'[+-]?\d+(?:\.\d+)?$/.test(value)) value = value.slice(1)
  if (dataType === 'date') {
    if (validDate(value)) return value
    // Spreadsheet date cells arrive as UTC timestamps.
    if (!validDateTime(value)) throw new OperationError('INVALID_OPERATION', 'Expected an ISO date value.')
    return new Date(value).toISOString().slice(0, 10)
  }
  if (dataType === 'datetime') {
    if (!validDateTime(value)) throw new OperationError('INVALID_OPERATION', 'Expected an ISO date-time value with a timezone.')
    return new Date(value).toISOString()
  }
  if (dataType === 'bigInteger' || dataType === 'decimal' || dataType === 'number' || dataType === 'boolean' || dataType === 'json' || dataType === 'richText' || dataType === 'group' || dataType === 'array' || dataType === 'blocks' || dataType === 'relationship') {
    if (dataType === 'bigInteger' || dataType === 'decimal') return value
    if (dataType === 'number') { const number = Number(value); if (!Number.isFinite(number)) throw new OperationError('INVALID_OPERATION', 'Expected a finite numeric value.'); return number }
    if (dataType === 'boolean') { if (value === 'true') return true; if (value === 'false') return false; throw new OperationError('INVALID_OPERATION', 'Boolean values must be exactly true or false.') }
    try { return JSON.parse(value) as JsonValue } catch { throw new OperationError('INVALID_OPERATION', 'This complex field requires a valid JSON-encoded cell.') }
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

// Only declared groups can span both scopes. JSON, arrays and blocks are atomic.
function combineScopes(fields: CompiledModel['fields'], shared: Readonly<Record<string, JsonValue>>, localized: Readonly<Record<string, JsonValue>>): Record<string, JsonValue> {
  const values = { ...shared, ...localized }
  for (const field of fields) {
    if (field.type !== 'group') continue
    const left = shared[field.name], right = localized[field.name]
    if (isRecord(left) && isRecord(right)) values[field.name] = combineScopes(field.fields ?? [], left as Record<string, JsonValue>, right as Record<string, JsonValue>)
  }
  return values
}

function tabularExport(model: CompiledModel, file: ImportExportFile, fields: readonly string[]): { headers: readonly string[]; rows: readonly Readonly<Record<string, string>>[] } {
  const headers = ['id', ...(model.localization === 'none' ? [] : ['locale']), ...fields]
  const rows: Readonly<Record<string, string>>[] = file.documents.flatMap(document => {
    if (model.localization === 'none') return [{ id: document.id ?? '', ...Object.fromEntries(fields.map(field => [field, encodeCell(getPath(document.data ?? {}, field))])) }]
    const localeValues = document.locales ?? {}
    const chosen = Object.entries(localeValues)
    if (!chosen.length) return [{ id: document.id ?? '', locale: '', ...Object.fromEntries(fields.map(field => [field, encodeCell(getPath(document.shared ?? {}, field))])) }]
    return chosen.map(([locale, localized]) => {
      const data = combineScopes(model.fields, document.shared ?? {}, localized)
      return { id: document.id ?? '', locale, ...Object.fromEntries(fields.map(field => [field, encodeCell(getPath(data, field))])) }
    })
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

async function validateContentTransfer(api: LocalAPI, schema: CompiledSchema, file: ImportExportFile, input: { targets?: string[]; model: string; mode: ImportMode; matchField?: string; locale?: string; authorization: ImportExportAuthorization; locales?: (model: CompiledModel) => Promise<readonly string[]>; richText?: ImportExportOptions['richText']; validateCustomField?: (field: import('aonida/models/schema').CompiledField, value: JsonValue, path: string) => import('aonida/errors').OperationMessage | undefined }): Promise<ImportValidationResult> {
  const model = schema.models.find(candidate => candidate.id === input.model)
  if (!model || model.singleton || model.upload) throw new TypeError('Transfer supports registered non-upload collections only.')
  const context = input.authorization.context
  const issues: ImportExportIssue[] = [], identities = new Set<string>()
  let creates = 0, updates = 0
  for (let index = 0; index < file.documents.length; index++) {
    const item = file.documents[index]!
    const addIssue = (code: string, message: string, path?: string, severity: 'error' | 'warning' = 'error') => issues.push({ item: index + 1, code, message: message.slice(0, 400), ...(path ? { path } : {}), severity })
    const itemIssuesStart = issues.length
    let counted: 'create' | 'update' | undefined
    try {
      if (item.model !== model.id) throw new TypeError(`This item targets model "${item.model}"; expected "${model.id}".`)
      assertTransferShape(model, item)
      const localeEntries = selectedImportLocales(model, item, input.locale)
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
      const scopes = model.localization === 'none' ? [item.data ?? {}] : localeEntries.map(([, data]) => combineScopes(model.fields, shared, data))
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
      assertDistinctIdentity(identities, item, match)
      let existing = item.id ? await api.findById({ model: model.id, id: item.id, ...(locale ? { locale } : {}), stage: 'draft', ...(context ? { context } : {}) }) : null
      if (item.id && model.localization !== 'none' && !existing) {
        const translations = await api.getTranslations({ model: model.id, id: item.id, stage: 'draft', ...(context ? { context } : {}) })
        const existingLocale = translations?.translations[0]?.locale
        if (existingLocale) existing = await api.findById({ model: model.id, id: item.id, locale: existingLocale, stage: 'draft', ...(context ? { context } : {}) })
      }
      if (input.matchField) {
        const found = await api.find({ model: model.id, ...(locale ? { locale } : {}), stage: 'draft', ...(context ? { context } : {}), where: { [input.matchField]: { eq: match! } }, pagination: { limit: 2 } })
        if (found.results.length > 1) throw new TypeError(`Matching field "${input.matchField}" resolves to multiple documents.`)
        if (existing && found.results[0] && existing.id !== found.results[0].id) throw new TypeError('Document ID and unique matching field identify different documents.')
        existing = existing ?? found.results[0] ?? null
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
      input.targets?.push(targetFingerprint(existing))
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

function selectedImportLocales(model: CompiledModel, item: ImportExportDocument, locale?: string) {
  if (model.localization === 'none') return []
  const entries = Object.entries(item.locales ?? {})
  const selected = locale ? entries.filter(([code]) => code === locale) : entries
  // Check each side before combining them, while conflicting values are still visible.
  if (model.localization === 'field') {
    assertInputScope(model.fields, item.shared ?? {}, 'document')
    for (const [, values] of selected) assertInputScope(model.fields, values, 'localized')
  }
  return selected
}

function assertTransferShape(model: CompiledModel, item: ImportExportDocument): void {
  if (model.localization === 'none' && (item.shared || item.locales)) throw new TypeError('This model has no locale scopes; provide data only.')
  if (model.localization !== 'none' && item.data) throw new TypeError('Localized models use locale scopes, not data.')
  if (model.localization === 'document' && item.shared) throw new TypeError('Document-localized models store every field inside a locale; shared values are unsupported.')
}

function assertWritableFields(fields: CompiledModel['fields'], values: Readonly<Record<string, JsonValue>>, prefix = '', structuralKeys: readonly string[] = []): void {
  for (const [name, value] of Object.entries(values)) {
    const field = fields.find(candidate => candidate.name === name)
    const path = prefix ? `${prefix}.${name}` : name
    if (!field && structuralKeys.includes(name)) continue
    if (!field) throw new TypeError(`Unknown content field "${path}".`)
    if (field.sensitive) throw new TypeError("Sensitive fields cannot be imported.")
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

async function selectTransferDocuments(api: LocalAPI, model: string, input: { locale?: string; stage: 'draft' | 'published'; publication?: 'draft' | 'published' | 'modified'; translation?: import('../content/types.js').TranslationFilter; ids?: readonly string[]; where?: import('../content/types.js').Where; sort?: readonly string[]; maxDocuments: number; authorization: ImportExportAuthorization }): Promise<LocalDocument[]> {
  const documents: LocalDocument[] = []
  const context = input.authorization.context
  if (input.ids) {
    if (input.ids.length > input.maxDocuments) throw new RangeError('Selected document count exceeds the transfer limit.')
    const ids = [...new Set(input.ids)]
    const selected = new Map<string, LocalDocument>()
    for (let offset = 0; offset < ids.length; offset += 100) {
      const batch = ids.slice(offset, offset + 100)
      const result = await api.find({ model, ...(input.locale ? { locale: input.locale } : {}), stage: input.stage,
        where: { id: { in: batch } }, sort: ['id'], pagination: { limit: batch.length }, ...(context ? { context } : {}) })
      for (const document of result.results) {
        await input.authorization.assertDocument({ model, id: document.id, ...(document.locale ? { locale: document.locale } : input.locale ? { locale: input.locale } : {}), stage: input.stage, operation: 'read' })
        selected.set(document.id, document)
      }
    }
    for (const id of ids) { const document = selected.get(id); if (document) documents.push(document) }
    return documents
  }
  for (let page = 1; documents.length < input.maxDocuments; page++) {
    const result = await api.find({ model, ...(input.locale ? { locale: input.locale } : {}), stage: input.stage, ...(input.publication ? { publication: input.publication } : {}), ...(input.translation ? { translation: input.translation } : {}), ...(input.where ? { where: input.where } : {}), sort: input.sort ?? ['id'], pagination: { page, limit: Math.min(100, input.maxDocuments), total: page === 1 }, ...(context ? { context } : {}) })
    if (result.pagination && result.pagination.total && result.pagination.total.items > input.maxDocuments) throw new RangeError(`Export contains ${result.pagination.total.items} documents, above the ${input.maxDocuments} item limit.`)
    for (const document of result.results) { await input.authorization.assertDocument({ model, id: document.id, ...(document.locale ? { locale: document.locale } : input.locale ? { locale: input.locale } : {}), stage: input.stage, operation: 'read' }); documents.push(document) }
    if (!result.pagination || !result.pagination.nav.has.next || result.results.length === 0) break
  }
  return documents
}

export function createImportExportBackgroundAPI(transfer: ImportExportAPI, options: TransferJobOptions, schema: CompiledSchema): {
  readonly api: ImportExportBackgroundAPI
  readonly jobs: readonly (JobDefinition<TransferImportJobInput, JsonValue> | JobDefinition<TransferExportJobInput, JsonValue>)[]
} {
  const protectedModels = new Set(schema.models.filter(model => model.encryptedPaths).map(model => model.id))
  const transferQueryFields = (input: ExportInput) => selectionFields(input, schema.models.find(model => model.id === input.model))
  function requireArtifactSupport(model: string) {
    if (protectedModels.has(model)) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY',
      'Protected models require synchronous transfer. Background artifacts are not encrypted.')
  }
  const maxBytes = defaults.maxBytes
  const maxOutputBytes = 32 * 1024 * 1024
  const retentionMs = 7 * 24 * 60 * 60 * 1000
  const storageFor = (id: string) => options.storage.id === id ? options.storage : undefined
  const removeArtifact = async (storage: StorageAdapter, id: string, key: string) => {
    try {
      await storage.delete(key)
      await options.artifacts.delete(id)
    } catch (error) { options.onCleanupError?.(error) }
  }
  const storeBytes = async (storage: StorageAdapter, bytes: Uint8Array, filename: string, contentType: string, maxSize = maxBytes, key = crypto.randomUUID()) => {
    if (bytes.byteLength < 1 || bytes.byteLength > maxSize) throw new RangeError('Private transfer artifact exceeds its configured size limit.')
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } })
    return storage.put({ key, body, contentType, filename, maxBytes: maxSize })
  }
  const bindStorageKey = async (id: string, stagingKey: string, key: string) => {
    if (key === stagingKey) return
    // Do not delete a provider key that may already belong to another artifact.
    if (!key || !await options.artifacts.bindStorageKey?.(id, stagingKey, key)) {
      throw new Error('The transfer artifact could not acquire its private storage key.')
    }
  }
  const removeReservedArtifact = async (id: string, jobId: string, ownerId: string, purpose: 'input' | 'output') => {
    // Binding may have committed even if the acknowledgement was lost.
    try {
      const current = await options.artifacts.get({ jobId, ownerId, purpose })
      if (current?.id === id && current.storageId === options.storage.id) {
        await removeArtifact(options.storage, id, current.storageKey)
      }
    } catch (error) { options.onCleanupError?.(error) }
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
    } catch (error) {
      await reader.cancel(error).catch(() => undefined)
      throw error
    } finally { reader.releaseLock() }
    if (total !== size) throw new TypeError('Private transfer artifact size does not match its stored metadata.')
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return bytes
  }
  // The job input is limited to 64 KiB. Keep large review baselines with the private artifact.
  const maxReviewBytes = 160 * 1024
  const reviewSchema = z.object({
    items: z.array(z.number().int().positive()).max(defaults.maxDocuments).optional(),
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    targets: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(defaults.maxDocuments),
  })
  const importConfigSchema = z.object({
    worksheet: z.string().optional(),
    mapping: z.array(z.object({ column: z.string(), field: z.string().nullable() })).optional(),
    idColumn: z.string().optional(), localeColumn: z.string().optional(), locale: z.string().optional(),
    mode: z.enum(['create', 'update', 'upsert']), matchField: z.string().optional(),
    emptyCell: z.enum(['omit', 'empty-string', 'null']).optional(),
  }).passthrough()
  const exportRequestSchema = z.object({
    model: z.string().min(1), format: z.enum(['json', 'csv', 'xlsx']), locale: z.string().optional(),
    locales: z.array(z.string()).optional(), stage: z.enum(['draft', 'published']).optional(),
    publication: z.enum(['draft', 'published', 'modified']).optional(),
    translation: z.custom<NonNullable<ExportInput['translation']>>((value) => isRecord(value)).optional(),
    ids: z.array(z.string()).optional(), where: z.custom<NonNullable<ExportInput['where']>>((value) => isRecord(value)).optional(),
    sort: z.array(z.string()).optional(), fields: z.array(z.string()).optional(), maxDocuments: z.number().int().positive().optional(),
  }).passthrough()
  const grant = z.object({ roles: z.array(z.string()), permissions: z.array(z.string()), superAdmin: z.boolean() })
  function originalGrant(authorization: ImportExportAuthorization, ownerId: string): TransferGrant {
    const context = authorization.context
    if (context?.actor?.type !== 'user' || context.actor.id !== 'user:' + ownerId || !context.authorization) {
      throw new OperationError('TRANSFER_ACCESS_DENIED', 'Background transfers require the initiating user grant.')
    }
    return grant.parse(context.authorization)
  }
  const importInput = z.object({ grant, operation: z.literal('import'), jobId: z.string().min(1), ownerId: z.string().min(1), model: z.string().min(1),
    reviewBytes: z.number().int().positive().max(maxReviewBytes).optional(),
    artifactId: z.string().min(1), inputSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(), filename: z.string().min(1), config: importConfigSchema }).passthrough()
  const exportInput = z.object({ grant, operation: z.literal('export'), jobId: z.string().min(1), ownerId: z.string().min(1), model: z.string().min(1),
    request: exportRequestSchema }).passthrough()
  const inputSchema = z.discriminatedUnion('operation', [
    importInput,
    exportInput,
  ]) as z.ZodType<TransferImportJobInput | TransferExportJobInput>
  const importJob = Job<TransferImportJobInput, JsonValue>({
    name: 'content-transfer.import', input: importInput as z.ZodType<TransferImportJobInput>,
    maxAttempts: 1, manualRetry: false, timeoutMs: 60 * 60 * 1000,
    async authorize({ input, actor }) {
      if (actor.id !== input.ownerId || protectedModels.has(input.model)) return false
      try { await options.authorize(actor.id, input.model, input.config.locale, 'draft', 'import', input.grant); return true }
      catch { return false }
    },
    async run({ input, ctx: { actor, signal, reportProgress } }) {
      requireArtifactSupport(input.model)
      if (actor.id !== input.ownerId) throw new OperationError('TRANSFER_ACCESS_DENIED', 'This transfer belongs to another initiating user.')
      const artifact = await options.artifacts.get({ jobId: input.jobId, ownerId: input.ownerId, purpose: 'input' })
      if (!artifact || artifact.id !== input.artifactId || artifact.expiresAt <= new Date().toISOString()) throw new OperationError('OPERATION_NOT_FOUND', 'The private import artifact has expired or is unavailable.')
      const storage = storageFor(artifact.storageId)
      if (!storage || storage.durable !== true || storage.capabilities.publiclyReadable !== false) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'The private import storage adapter is unavailable.')
      const stored = await storage.get({ key: artifact.storageKey })
      if (!stored) throw new OperationError('OPERATION_NOT_FOUND', 'The private import artifact is unavailable.')
      try {
        const limit = maxBytes + (input.reviewBytes ?? 0)
        if (stored.size !== artifact.size || stored.size > limit || stored.key !== artifact.storageKey) {
          await stored.body.cancel().catch(() => undefined)
          throw new OperationError('INVALID_OPERATION', 'The stored import artifact does not match the queued input.')
        }
        const payload = await readStoredBytes(stored.body, artifact.size, limit)
        // Older queued jobs predate the digest and still require the original artifact identity and size.
        if (input.reviewBytes && !input.inputSha256 || input.inputSha256 !== undefined && createHash('sha256').update(payload).digest('hex') !== input.inputSha256) {
          throw new OperationError('INVALID_OPERATION', 'The stored import artifact does not match the queued input.')
        }
        const bytes = payload.subarray(input.reviewBytes ?? 0)
        const review = input.reviewBytes
          ? reviewSchema.parse(JSON.parse(new TextDecoder().decode(payload.subarray(0, input.reviewBytes))))
          : undefined
        const authorize = () => options.authorize(input.ownerId, input.model, input.config.locale, 'draft', 'import', input.grant)
        await reportProgress({ percent: 0, phase: 'validating' })
        const authorization = await authorize()
        const initial = authorization.context?.authorization
        const result = await transfer.importFile({
          ...input.config, ...(review ? { review } : {}), bytes, filename: artifact.filename, model: input.model,
          authorization, ...(authorization.context ? { context: authorization.context } : {}), signal,
          async onProgress(progress) {
            await reportProgress({
              percent: progress.total ? Math.floor(progress.processed / progress.total * 100) : 100,
              phase: 'importing',
              metadata: { processed: progress.processed, total: progress.total, created: progress.created, updated: progress.updated, failed: progress.failed, unknown: progress.unknown },
            })
            if (progress.processed >= progress.total) return
            // The import keeps its original context across per-document transactions.
            const current = (await authorize()).context?.authorization
            const permissions = new Set(current?.permissions)
            if (!initial || !current || (initial.superAdmin && !current.superAdmin) ||
                initial.roles.some(role => !current.roles.includes(role)) ||
                initial.permissions.some(permission => !permissions.has(permission))) {
              throw new OperationError('TRANSFER_ACCESS_DENIED', 'The initiating user lost access during import.')
            }
          },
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
  const exportJob = Job<TransferExportJobInput, JsonValue>({
    name: 'content-transfer.export', input: exportInput as z.ZodType<TransferExportJobInput>,
    maxAttempts: 1, manualRetry: false, timeoutMs: 60 * 60 * 1000,
    async authorize({ input, actor }) {
      if (actor.id !== input.ownerId || protectedModels.has(input.model)) return false
      try { await options.authorize(actor.id, input.model, input.request.locale, input.request.stage ?? 'draft', 'export', input.grant, transferQueryFields(input.request)); return true }
      catch { return false }
    },
    async run({ input, ctx: { actor, signal, reportProgress, executionId } }) {
      requireArtifactSupport(input.model)
      if (actor.id !== input.ownerId) throw new OperationError('TRANSFER_ACCESS_DENIED', 'This transfer belongs to another initiating user.')
      signal.throwIfAborted()
      await reportProgress({ percent: 5, phase: 'authorizing' })
      const authorization = await options.authorize(input.ownerId, input.model, input.request.locale, input.request.stage ?? 'draft', 'export', input.grant, transferQueryFields(input.request))
      requireArtifactSupport(input.request.model)
      const exported = await transfer.exportFile({ ...input.request, authorization })
      signal.throwIfAborted()
      const storage = options.storage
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
        await bindStorageKey(artifactId, storageKey, stored.key)
        if (stored.size !== exported.bytes.byteLength) throw new TypeError('The private storage adapter returned an inconsistent file size.')
        signal.throwIfAborted()
        await reportProgress({ percent: 100, phase: 'ready', metadata: { count: exported.count } })
      } catch (error) {
        await removeReservedArtifact(artifactId, executionId, input.ownerId, 'output')
        throw error
      }
      return { artifactId: executionId, count: exported.count, filename: exported.filename, contentType: exported.contentType }
    },
  })
  async function ownedInput(jobId: string, ownerId: string, completed = false) {
    const stored = await options.databaseJobs.get(jobId)
    if (!stored || stored.actorType !== 'user' || stored.actorId !== ownerId ||
        (completed && stored.status !== 'succeeded')) return null
    const parsed = inputSchema.safeParse(stored.input)
    if (!parsed.success) return null
    const input = parsed.data
    if (stored.name !== 'content-transfer.' + input.operation || input.ownerId !== ownerId || input.jobId !== jobId ||
        (input.operation === 'export' && input.model !== input.request.model)) return null
    return input
  }
  const verifiedOutput = async ({ jobId, ownerId }: { jobId: string; ownerId: string }) => {
    const parsed = await ownedInput(jobId, ownerId, true)
    if (parsed?.operation !== 'export' || protectedModels.has(parsed.model)) return null
    const artifact = await options.artifacts.get({ jobId, ownerId, purpose: 'output' })
    if (!artifact || artifact.expiresAt <= new Date().toISOString()) return null
    const authorization = await options.authorize(ownerId, parsed.model, parsed.request.locale, parsed.request.stage ?? 'draft', 'export', parsed.grant, transferQueryFields(parsed.request))
    const storage = storageFor(artifact.storageId)
    if (!storage || storage.durable !== true || storage.capabilities.publiclyReadable !== false) return null
    const stored = await storage.get({ key: artifact.storageKey })
    if (!stored) return null
    if (stored.key !== artifact.storageKey || stored.size !== artifact.size || stored.size > maxOutputBytes) {
      await stored.body.cancel().catch(() => undefined)
      return null
    }
    const oldBytes = await readStoredBytes(stored.body, stored.size, maxOutputBytes)
    const current = await transfer.exportFile({ ...parsed.request, authorization })
    if (!equalBytes(oldBytes, current.bytes) || current.filename !== artifact.filename || current.contentType !== artifact.contentType) return null
    return { artifact, bytes: oldBytes, count: current.count }
  }
  const api: ImportExportBackgroundAPI = {
    async enqueueImport(input) {
      const original = originalGrant(input.authorization, input.ownerId)
      requireArtifactSupport(input.model)
      await input.authorization.assertModel({ model: input.model, ...(input.locale ? { locale: input.locale } : {}), operation: 'write' })
      if (input.bytes.byteLength > maxBytes) throw new RangeError(`Transfer input exceeds the ${maxBytes}-byte limit.`)
      const prefix = input.review && new TextEncoder().encode(JSON.stringify(reviewSchema.parse(input.review)))
      if (prefix && prefix.length > maxReviewBytes) throw new RangeError('Import review exceeds its size limit.')
      const payload = prefix ? Buffer.concat([prefix, input.bytes]) : input.bytes
      const inputSha256 = createHash('sha256').update(payload).digest('hex')
      const storage = options.storage
      const jobId = crypto.randomUUID()
      const artifactId = crypto.randomUUID()
      const storageKey = crypto.randomUUID()
      let registrationStarted = false
      try {
        await options.artifacts.create({ id: artifactId, jobId, ownerId: input.ownerId, storageId: storage.id, storageKey,
          purpose: 'input', filename: input.filename, contentType: 'application/octet-stream', size: payload.byteLength, expiresAt: new Date(Date.now() + retentionMs).toISOString() })
        const stored = await storeBytes(storage, payload, input.filename, 'application/octet-stream', maxBytes + (prefix?.length ?? 0), storageKey)
        await bindStorageKey(artifactId, storageKey, stored.key)
        if (stored.size !== payload.byteLength) throw new TypeError('The private storage adapter returned an inconsistent file size.')
        registrationStarted = true
        return await options.jobs().enqueue('content-transfer.import', {
          operation: 'import', jobId, grant: original, ownerId: input.ownerId, model: input.model,
          artifactId, inputSha256, filename: input.filename, ...(prefix ? { reviewBytes: prefix.length } : {}),
          config: { ...(input.worksheet ? { worksheet: input.worksheet } : {}), ...(input.mapping ? { mapping: input.mapping } : {}),
            ...(input.idColumn ? { idColumn: input.idColumn } : {}), ...(input.localeColumn ? { localeColumn: input.localeColumn } : {}),
            ...(input.locale ? { locale: input.locale } : {}), mode: input.mode, ...(input.matchField ? { matchField: input.matchField } : {}),
            ...(input.emptyCell ? { emptyCell: input.emptyCell } : {}) },
        }, { executionId: jobId, actor: { type: 'user', id: input.ownerId } })
      } catch (error) {
        const existing = registrationStarted ? await options.jobs().get(jobId).catch(() => undefined) : null
        if (existing) return existing
        // An unavailable job store cannot establish whether a worker already owns the input.
        if (existing === null) await removeReservedArtifact(artifactId, jobId, input.ownerId, 'input')
        throw error
      }
    },
    async get({ jobId, ownerId }) {
      const parsed = await ownedInput(jobId, ownerId)
      if (!parsed) return null
      const stage = parsed.operation === 'export' ? parsed.request.stage ?? 'draft' : 'draft'
      await options.authorize(ownerId, parsed.model, parsed.operation === 'export' ? parsed.request.locale : parsed.config.locale, stage, parsed.operation, parsed.grant,
        parsed.operation === 'export' ? transferQueryFields(parsed.request) : undefined)
      const execution = await options.jobs().get(jobId)
      if (!execution) return null
      if (parsed.operation === 'export') {
        const { result: _result, progress, ...safeExecution } = execution
        void _result
        return { ...safeExecution, ...(progress ? { progress: {
          ...(progress.percent !== undefined ? { percent: progress.percent } : {}),
          ...(progress.phase !== undefined ? { phase: progress.phase } : {}),
        } } : {}) }
      }
      if (execution.result && isRecord(execution.result)) {
        const result = Object.fromEntries(['total', 'processed', 'created', 'updated', 'failed', 'unknown', 'cancelled']
          .filter(key => Object.hasOwn(execution.result as Record<string, unknown>, key))
          .map(key => [key, (execution.result as Record<string, unknown>)[key]]))
        const conflicts = execution.result.conflicts
        if (result.unknown === 0 && Array.isArray(conflicts) && conflicts.length <= defaults.maxDocuments &&
            conflicts.every(item => Number.isSafeInteger(item) && item > 0 && item <= defaults.maxDocuments))
          result.conflicts = conflicts
        return { ...execution, result: result as JsonValue }
      }
      return execution
    },
    async cancel({ jobId, ownerId }) {
      const parsed = await ownedInput(jobId, ownerId)
      if (!parsed) return false
      const stage = parsed.operation === 'export' ? parsed.request.stage ?? 'draft' : 'draft'
      await options.authorize(ownerId, parsed.model, parsed.operation === 'export' ? parsed.request.locale : parsed.config.locale, stage, parsed.operation, parsed.grant,
        parsed.operation === 'export' ? transferQueryFields(parsed.request) : undefined)
      return options.jobs().cancel(jobId)
    },
    async download(input) {
      const output = await verifiedOutput(input)
      if (!output) return null
      const { artifact, bytes, count } = output
      return { body: streamBytes(bytes), count, size: bytes.byteLength, filename: artifact.filename, contentType: artifact.contentType }
    },
    async enqueueExport(input) {
      const original = originalGrant(input.authorization, input.ownerId)
      requireArtifactSupport(input.request.model)
      await input.authorization.assertModel({ model: input.request.model, ...(input.request.locale ? { locale: input.request.locale } : {}), operation: 'read' })
      const jobId = crypto.randomUUID()
      return options.jobs().enqueue('content-transfer.export', {
        operation: 'export', jobId, grant: original, ownerId: input.ownerId, model: input.request.model, request: input.request,
      }, { executionId: jobId, actor: { type: 'user', id: input.ownerId } })
    },
    getOutput: async input => (await verifiedOutput(input))?.artifact ?? null,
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
  readonly grant: TransferGrant
  readonly operation: 'import'
  readonly jobId: string
  readonly ownerId: string
  readonly model: string
  readonly artifactId: string
  readonly inputSha256?: string
  readonly reviewBytes?: number
  readonly filename: string
  readonly config: Omit<Parameters<ImportExportAPI['importFile']>[0], 'bytes' | 'filename' | 'model' | 'authorization' | 'context' | 'signal' | 'limits' | 'review'>
}
interface TransferExportJobInput { readonly grant: TransferGrant; readonly operation: 'export'; readonly jobId: string; readonly ownerId: string; readonly model: string; readonly request: ExportInput }

function compactImportResult(result: ImportResult): JsonValue {
  const conflicts = result.items.filter(item => item.issues.some(issue => issue.code === 'IMPORT_REVIEW_CONFLICT')).map(item => item.index)
  return {
    ...(conflicts.length && !result.unknown ? { conflicts } : {}),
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
function selectionFields(input: ExportInput, model: CompiledModel | undefined): readonly string[] {
  const paths = new Set<string>()
  const addField = (path: string) => {
    if (!['id', 'createdAt', 'updatedAt'].includes(path)) paths.add(path)
  }
  if (input.where) {
    checkPredicateInput(input.where)
    for (const [path] of predicateFields(input.where, !!model?.fields.some(field => field.name === 'not'))) addField(path)
  }
  for (const field of input.sort ?? []) {
    const path = field.startsWith('-') || field.startsWith('+') ? field.slice(1) : field
    addField(path)
  }
  return [...paths]
}

export function createImportExportAPI(api: LocalAPI, schema: CompiledSchema, options: ImportExportOptions = {}): ImportExportAPI {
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
      const targets: string[] = []
      const binding = input.captureReview && reviewBinding(input, model)
      const result = await validateContentTransfer(api, schema, selectReviewItems(file, input.items), { ...(binding ? { targets } : {}), model: input.model, mode: input.mode, ...(input.matchField ? { matchField: input.matchField } : {}), ...(input.locale ? { locale: input.locale } : {}), authorization: input.authorization, ...(options.locales ? { locales: options.locales } : {}), ...(options.richText ? { richText: options.richText } : {}), ...(options.validateCustomField ? { validateCustomField: options.validateCustomField } : {}) })
      if (binding && !result.invalid && targets.length === result.total) input.captureReview?.({ binding, targets, ...(input.items ? { items: input.items } : {}) })
      const items = input.items
      return items ? { ...result, issues: result.issues.map(issue => ({ ...issue, item: items[issue.item - 1]! })) } : result
    },
    async importFile(input) {
      const source = await readTransferFile(input.bytes, input.filename, input.limits, input.worksheet)
      const model = schema.models.find(candidate => candidate.id === input.model)
      if (!model || model.singleton || model.upload) throw new TypeError('Transfer supports registered non-upload collections only.')
      const file = source.kind === 'json' ? source.file : tabularToTransfer(model, source.rows, input.mapping ?? suggestTransferMapping(model, source.headers), {
        ...(input.idColumn ? { idColumn: input.idColumn } : {}), ...(input.localeColumn ? { localeColumn: input.localeColumn } : {}), ...(input.locale ? { locale: input.locale } : {}), ...(input.emptyCell ? { emptyCell: input.emptyCell } : {}),
      })
      const items = input.review?.items
      const selected = selectReviewItems(file, items)
      if (input.review) assertReview(input.review, input, model, selected.documents.length)
      const result = await executeImport(api, schema, selected, { ...(input.review ? { targets: input.review.targets } : {}), targetModel: model.id, mode: input.mode, ...(input.matchField ? { match: { field: input.matchField } } : {}), ...(input.locale ? { locale: input.locale } : {}), authorization: input.authorization, ...(options.locales ? { locales: options.locales } : {}), ...(input.context ? { context: input.context } : {}), ...(input.signal ? { signal: input.signal } : {}), ...(input.onProgress ? { onProgress: input.onProgress } : {}) })
      if (!input.review) return result
      const rows = new Map<string, number[]>()
      if (source.kind !== 'json' && input.idColumn && input.localeColumn) {
        for (const [offset, row] of source.rows.entries()) {
          const id = row[input.idColumn] as string
          const group = rows.get(id) ?? []
          group.push(offset + 2)
          rows.set(id, group)
        }
      }
      return { ...result, items: result.items.map(item => {
        const index = items?.[item.index - 1] ?? item.index
        const id = file.documents[index - 1]?.id
        const sourceRows = source.kind === 'json' ? undefined : (id && rows.get(id)) || [index + 1]
        return { ...item, index, ...(sourceRows ? { sourceRows } : {}),
          issues: item.issues.map(issue => ({ ...issue, item: index })) }
      }) }
    },
    async importJson({ text, options: importOptions, limits }) {
      const file = parseImportExportJson(text, limits)
      return executeImport(api, schema, file, { ...importOptions, ...(options.locales && !importOptions.locales ? { locales: options.locales } : {}) })
    },
    async exportJson(input) {
      const model = schema.models.find(candidate => candidate.id === input.model)
      if (!model || model.singleton || model.upload) throw new TypeError('Transfer export supports registered non-upload collections only.')
      await input.authorization.assertModel({ model: model.id, ...(input.locale ? { locale: input.locale } : {}), operation: 'read' })
      rejectSensitivePaths(model, input.fields ?? [])
      const maxDocuments = Math.min(input.maxDocuments ?? 2_000, 2_000)
      const documents = await selectTransferDocuments(api, model.id, { stage: input.stage ?? 'draft', ...(input.ids ? { ids: input.ids } : {}), ...(input.locale ? { locale: input.locale } : {}), maxDocuments, authorization: input.authorization })
      const fields = input.fields ?? model.fields.filter(field => field.type !== 'computed' && field.type !== 'generated' && !field.readOnly && !field.sensitive).map(field => field.name)
      await input.authorization.assertFields({ model: model.id, fields, ...(input.locale ? { locale: input.locale } : {}), operation: 'read' })
      return exportContent(model, documents, { ...(input.locale ? { locales: [input.locale] } : {}), fields, state: input.stage ?? 'draft' })
    },
    async exportFile(input) {
      const model = schema.models.find(candidate => candidate.id === input.model)
      if (!model || model.singleton || model.upload) throw new TypeError('Transfer export supports registered non-upload collections only.')
      const filters = selectionFields(input, model)
      rejectSensitivePaths(model, [...input.fields ?? [], ...filters])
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
      if (filters.length) for (const locale of locales.length ? locales : [undefined])
        await input.authorization.assertFields({ model: model.id, fields: filters, ...(locale ? { locale } : {}), operation: 'read' })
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
      const selectedFields = input.fields ?? model.fields.filter(field => field.type !== 'computed' && field.type !== 'generated' && !field.readOnly && !field.sensitive).map(field => field.name)
      const eligible = new Set(allFields(model.fields).filter(field => field.type !== 'computed' && field.type !== 'generated' && !field.readOnly && !field.sensitive).map(field => field.path))
      for (const field of selectedFields) if (!eligible.has(field)) throw new TypeError(`Field "${field}" is not an eligible content field.`)
      await Promise.all((locales.length ? locales : [undefined]).map(locale => input.authorization.assertFields({ model: model.id, fields: selectedFields, ...(locale ? { locale } : {}), operation: 'read' })))
      const file = exportContent(model, documents, { ...(locales.length ? { locales } : {}), fields: selectedFields, state: stage })
      if (input.format === 'json') return { bytes: boundedExport(new TextEncoder().encode(serializeImportExportJson(file))), contentType: 'application/vnd.aonida.content+json; charset=utf-8', filename: `${model.id}-content.json`, count: uniqueDocumentCount }
      const { headers, rows } = tabularExport(model, file, selectedFields)
      if (input.format === 'csv') {
        const spreadsheetRows = rows.map(row => Object.fromEntries(headers.map(path => {
          const field = path === 'id' || path === 'locale' ? undefined : fieldValue(model, path)
          const value = row[path] ?? ''
          const exact = (field?.dataType === 'bigInteger' || field?.dataType === 'decimal') && /^[+-]?\d+(?:\.\d+)?$/.test(value)
          return [path, exact ? `'${value}` : value]
        })))
        return { bytes: boundedExport(new TextEncoder().encode(serializeImportExportCsv(headers, spreadsheetRows, { spreadsheetSafe: true }))), contentType: 'text/csv; charset=utf-8', filename: `${model.id}-content.csv`, count: uniqueDocumentCount }
      }
      const xlsxRows = [headers, ...rows.map(row => headers.map(header => xlsxCellValue(row[header] ?? '')))]
      const bytes = boundedExport(await writeXlsx({ sheets: [{ name: 'Content', rows: xlsxRows }] }))
      return { bytes, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: `${model.id}-content.xlsx`, count: uniqueDocumentCount }
    },
  }
}

/** Bounded, per-document writes; every write runs through the authoritative Local API. No publish/delete operations occur. */
export async function executeImport(api: LocalAPI, schema: CompiledSchema, file: ImportExportFile, options: ImportOptions & { readonly targetModel?: string; readonly targets?: readonly string[] }): Promise<ImportResult> {
  const outcomes: ImportItemResult[] = []; let created = 0, updated = 0, failed = 0, unknown = 0, cancelled = false, stoppedAfterUnknown = false
  const seen = new Set<string>()
  for (let index = 0; index < file.documents.length; index++) {
    const item = file.documents[index]!
    if (options.signal?.aborted) { cancelled = true; break }
    let transactionCallbackCompleted = false
    try {
      if (options.targetModel !== undefined && item.model !== options.targetModel) throw new TypeError(`This item targets model "${item.model}"; expected "${options.targetModel}".`)
      const model = schema.models.find(candidate => candidate.id === item.model)
      if (!model || model.singleton || model.upload) throw new Error('Transfer supports registered non-upload collections only.')
      assertTransferShape(model, item)
      const selectedLocales = selectedImportLocales(model, item, options.locale)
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
      const matchingData = combineScopes(model.fields, shared, scoped[0] ?? {})
      const writes = model.localization === 'none' ? [[undefined, item.data ?? {}] as const] : selectedLocales
      for (const [localeValue, data] of writes) {
        const fields = Object.keys(data)
        await options.authorization.assertFields({ model: item.model, fields, values: data, ...(localeValue ? { locale: localeValue } : {}), operation: 'write' })
      }
      if (Object.keys(shared).length) await options.authorization.assertFields({ model: item.model, fields: Object.keys(shared), values: shared, ...(locale ? { locale } : {}), operation: 'write' })
      const match = options.match ? matchValue(model, item, matchingData, options.match.field) : undefined
      assertDistinctIdentity(seen, item, match)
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
        const matches = await api.find({ model: item.model, ...(locale ? { locale } : {}), stage: 'draft', where: { [options.match.field]: { eq: match! } }, pagination: { limit: 2 }, ...(options.context ? { context: options.context } : {}) })
        if (matches.results.length > 1) throw new Error('Matching field resolves to multiple documents.')
        if (current && matches.results[0] && current.id !== matches.results[0].id) throw new Error('Document ID and unique field resolve to different documents.')
        current = current ?? matches.results[0] ?? null
      }
      if (options.targets && options.targets[index] !== targetFingerprint(current))
        throw new OperationError('CONCURRENCY_CONFLICT', 'The reviewed target changed.')
      if (options.mode === 'create' && current) throw new Error('Document already exists; create mode never overwrites.')
      if (options.mode === 'update' && !current) throw new Error('Update target does not exist.')
      if (options.mode === 'upsert' && !options.match && !item.id) throw new Error('Upsert requires a document ID or an explicit unique matching field.')
      if (current) {
        await options.authorization.assertModel({ model: item.model, ...(locale ? { locale } : {}), operation: 'update' })
        await options.authorization.assertDocument({ model: item.model, id: current.id, ...(locale ? { locale } : {}), operation: 'update' })
      }
      else await options.authorization.assertModel({ model: item.model, ...(locale ? { locale } : {}), operation: 'create' })
      if (options.signal?.aborted) { cancelled = true; break }
      requireLifecycleAction(model, current ? 'update' : 'create')
      if (!current && selectedLocales.length > 1) requireLifecycleAction(model, 'update')
      const operationResult = await api.transaction(async tx => {
        if (!current) {
          const document = await tx.create({ model: item.model, ...(item.id ? { id: item.id } : {}), ...(locale ? { locale } : {}), data: matchingData, ...(model.publishing ? { mode: 'draft' as const } : {}), ...(options.context ? { context: options.context } : {}) })
          let version = document.version
          for (const [nextLocale, nextData] of selectedLocales.slice(1)) {
            const saved = await tx.createLocale({ model: item.model, id: document.id, locale: nextLocale, data: nextData, ...(version === undefined ? {} : { expectedVersion: version }), ...(options.context ? { context: options.context } : {}) })
            version = saved.version
          }
          transactionCallbackCompleted = true
          return { id: document.id, outcome: 'created' as const }
        }
        let version = current.version
        if (model.localization === 'field' && Object.keys(shared).length) {
          const saved = await tx.update({ model: item.model, id: current.id, scope: 'shared', data: shared, ...(version === undefined ? {} : { expectedVersion: version }), ...(model.publishing ? { mode: 'draft' as const } : {}), ...(options.context ? { context: options.context } : {}) })
          version = saved.version
        }
        for (const [nextLocale, nextData] of writes) {
          const variant = nextLocale !== undefined && await tx.findById({ model: item.model, id: current.id, locale: nextLocale, stage: 'draft', ...(options.context ? { context: options.context } : {}) })
          if (variant || nextLocale === undefined) {
            const saved = await tx.update({ model: item.model, id: current.id, ...(nextLocale ? { locale: nextLocale, scope: 'localized' as const } : {}), data: nextData, ...(version === undefined ? {} : { expectedVersion: version }), ...(model.publishing ? { mode: 'draft' as const } : {}), ...(options.context ? { context: options.context } : {}) })
            version = saved.version
          } else {
            const saved = await tx.createLocale({ model: item.model, id: current.id, locale: nextLocale, data: nextData, ...(version === undefined ? {} : { expectedVersion: version }), ...(options.context ? { context: options.context } : {}) })
            version = saved.version
          }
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
      const conflict = options.targets && error instanceof OperationError &&
        ['CONCURRENCY_CONFLICT', 'UNIQUE_CONFLICT', 'DUPLICATE_DOCUMENT_LOCALE'].includes(error.code)
      outcomes.push({ index: index + 1, ...(item.id ? { id: item.id } : {}), outcome: 'failed', issues: [{
        item: index + 1, code: conflict ? 'IMPORT_REVIEW_CONFLICT' : 'IMPORT_FAILED', severity: 'error',
        message: conflict ? 'The reviewed target changed. Review this item again.' : safeError(error),
      }] })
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

function rejectSensitivePaths(model: CompiledModel, paths: readonly string[]) {
  if (model.fields.some(field => field.sensitive && paths.some(path => path.split('.')[0] === field.name))) {
    throw new TypeError('Sensitive fields are unavailable for content export.')
  }
}

export function exportContent(model: CompiledModel, documents: readonly LocalDocument[], options: { locales?: readonly string[]; fields?: readonly string[]; state?: 'draft' | 'published' } = {}): ImportExportFile {
  rejectSensitivePaths(model, options.fields ?? [])
  const fields = options.fields ? new Set(options.fields) : undefined
  const tree = (definitions: CompiledModel['fields'], localized?: boolean, prefix = '', includeAll = !fields): CompiledModel['fields'] => definitions.flatMap(field => {
    const path = prefix ? `${prefix}.${field.name}` : field.name
    if (field.sensitive || field.type === 'computed' || field.type === 'generated' || field.readOnly) return []
    const selected = includeAll || fields?.has(path) === true
    if (field.type === 'group') {
      const children = tree(field.fields ?? [], localized, path, selected)
      return children.length ? [{ ...field, fields: children }] : []
    }
    return selected && (localized === undefined || field.localized === localized) ? [field] : []
  })
  const sharedFields = model.localization === 'field' ? tree(model.fields, false) : []
  const localizedFields = tree(model.fields, model.localization === 'field' ? true : undefined)
  const pick = (data: Readonly<Record<string, JsonValue>>, definitions: CompiledModel['fields']): Record<string, JsonValue> => Object.fromEntries(definitions.filter(field => Object.hasOwn(data, field.name)).map(field => [field.name, field.type === 'group' && field.fields && data[field.name] && typeof data[field.name] === 'object' && !Array.isArray(data[field.name]) ? pick(data[field.name] as Record<string, JsonValue>, field.fields) : data[field.name]!]))
  const grouped = new Map<string, { first: LocalDocument; shared: Record<string, JsonValue>; locales: Record<string, Record<string, JsonValue>> }>()
  for (const document of documents) {
    const data = document as Readonly<Record<string, JsonValue>>
    if (model.localization === 'none') { grouped.set(document.id, { first: document, shared: {}, locales: { '': pick(data, localizedFields) } }); continue }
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

function assertDistinctIdentity(seen: Set<string>, item: ImportExportDocument, match: JsonValue | undefined): void {
  const keys: string[] = []
  if (item.id) keys.push(JSON.stringify([item.model, 'id', item.id]))
  if (match !== undefined) keys.push(JSON.stringify([item.model, 'match', match]))
  if (keys.some(key => seen.has(key))) throw new TypeError('Duplicate document identity or matching value in this transfer file.')
  for (const key of keys) seen.add(key)
}

function matchValue(model: CompiledModel, item: ImportExportDocument, data: Readonly<Record<string, JsonValue>>, path: string): JsonValue {
  const parts = path.split('.')
  if (parts.length !== 1) throw new Error('Matching currently supports top-level fields only.')
  const field = model.fields.find(candidate => candidate.name === parts[0])
  if (!field?.unique || field.type === 'computed' || field.type === 'generated' || field.readOnly || field.sensitive) throw new Error(`Field "${path}" is not an eligible unique matching field.`)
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
