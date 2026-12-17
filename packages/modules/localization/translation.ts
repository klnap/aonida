import { OperationError } from "aonida/errors"
import { canonicalLocaleCode, effectiveModelLocales } from './localization.js'
import { canonicalJson } from './configuration.js'
import { isDocumentId } from 'aonida/models/identity'
import type { CompiledField, CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { ProjectAPI } from './localization.js'
import type { LocalAPI, OperationContext } from '../content/types.js'
import { validateValue } from '../content/validation.js'
import type { RichTextFeatureRegistry } from '../content/rich-text/features.js'
import type { JsonValue } from 'aonida/models'

/** One text fragment. The id is opaque and only meaningful inside one operation. */
export interface TranslationUnit {
  readonly id: string
  readonly text: string
  /** Plain text of the surrounding paragraph, for rich text fragments only. Never an instruction. */
  readonly context?: string
}

export interface TranslationRequest {
  readonly sourceLocale: string
  readonly targetLocale: string
  readonly units: readonly TranslationUnit[]
  /** Aborted on timeout or caller cancellation. Honoring it is up to the adapter. */
  readonly signal: AbortSignal
}

export interface TranslationResult {
  /** Exactly one entry per requested unit id. */
  readonly units: readonly { readonly id: string; readonly text: string }[]
}

/**
 * Developer-implemented bridge to a translation provider. Credentials stay inside the adapter,
 * the adapter returns text only, and the application decides what is written.
 */
export interface TranslationProvider {
  /** Declare local processing explicitly. External or unspecified boundaries require application opt-in. */
  readonly dataBoundary?: 'local' | 'external'
  translate(request: TranslationRequest): Promise<TranslationResult>
  /** Release provider-owned clients or connections when the application closes. */
  close?(): void | Promise<void>
}

/** @deprecated Use TranslationProvider. */
export type TranslationAdapter = TranslationProvider

export interface TranslationLimits {
  /** Default 100. */
  readonly maxUnitsPerRequest?: number
  /** Default 20000 characters of unit text per provider call. */
  readonly maxCharactersPerRequest?: number
  /** Default 200000. Larger operations are rejected before any provider call. */
  readonly maxCharactersPerOperation?: number
  /** Per provider call, default 60000. */
  readonly timeoutMs?: number
  /** Provider calls one operation may make, default 10. Larger operations are rejected before any call. */
  readonly maxRequestsPerOperation?: number
  /** Deadline for the whole operation across all calls, default 120000. */
  readonly operationTimeoutMs?: number
}

export interface TranslationConfig extends TranslationLimits {
  /** Allow content from this project to be sent to a provider outside the deployment. */
  readonly allowExternalContent?: boolean
}

export type TranslationSkipReason = 'existing-target' | 'empty-source' | 'excluded' | 'unsupported' | 'no-translatable-text'

export interface TranslationFieldResult {
  readonly field: string
  readonly status: 'proposed' | 'skipped'
  readonly reason?: TranslationSkipReason
  /** Present for proposed fields. */
  readonly source?: JsonValue
  readonly current?: JsonValue
  readonly proposed?: JsonValue
}

/** A suggestion changes nothing. Save `values` through the ordinary guarded update (scope localized). */
export interface TranslationSuggestion {
  readonly model: string
  readonly id: string
  readonly sourceLocale: string
  readonly targetLocale: string
  /** Document version the suggestion was based on; pass it as expectedVersion when saving. */
  readonly version?: number
  /** False means the target variant must first be created explicitly. */
  readonly targetExists: boolean
  readonly fields: readonly TranslationFieldResult[]
  /** Complete localized values for the proposed fields only. */
  readonly values: Readonly<Record<string, JsonValue>>
  readonly usage: { readonly units: number; readonly characters: number; readonly requests: number }
}

export interface TranslationStatus {
  readonly available: boolean
  readonly limits?: Required<TranslationLimits>
}

export interface TranslationTarget {
  readonly model: string
  readonly id: string
  readonly sourceLocale: string
  readonly targetLocale: string
  readonly signal?: AbortSignal
  /** Trusted server-derived identity and grants used by native record access rules. */
  readonly context?: OperationContext
}

export interface TranslationAPI {
  status(): TranslationStatus
  /** Top-level eligible field names; this never reads document content. */
  eligibleFields(model: string): readonly string[]
  translateField(input: TranslationTarget & { readonly field: string; readonly overwrite?: boolean }): Promise<TranslationSuggestion>
  translateDocument(input: TranslationTarget & { readonly overwrite?: boolean; readonly fields?: readonly string[] }): Promise<TranslationSuggestion>
  /** Only values missing from the target; meaningful existing content is never replaced. */
  translateMissing(input: TranslationTarget & { readonly fields?: readonly string[] }): Promise<TranslationSuggestion>
}

export function validateTranslationConfig(provider: TranslationProvider | undefined, config: TranslationConfig | undefined): void {
  if (config === undefined && provider === undefined) return
  if (!provider || typeof provider.translate !== 'function') throw new OperationError('INVALID_CONFIG', 'Configure one valid translation provider.')
  if (provider.dataBoundary !== undefined && provider.dataBoundary !== 'local' && provider.dataBoundary !== 'external') {
    throw new OperationError('INVALID_CONFIG', 'Translation provider dataBoundary must be "local" or "external".')
  }
  if (provider.dataBoundary !== 'local' && config?.allowExternalContent !== true) {
    throw new OperationError('INVALID_CONFIG', 'External translation providers require allowExternalContent: true.')
  }
}

const defaults: Required<TranslationLimits> = { maxUnitsPerRequest: 100, maxCharactersPerRequest: 20_000, maxCharactersPerOperation: 200_000, timeoutMs: 60_000, maxRequestsPerOperation: 10, operationTimeoutMs: 120_000 }

type Record_ = Record<string, JsonValue>
const isRecord = (value: unknown): value is Record_ => typeof value === 'object' && value !== null && !Array.isArray(value)

interface Operation {
  readonly units: TranslationUnit[]
  readonly apply: ((text: string) => void)[]
  readonly overwrite: boolean
  characters: number
}

export function createTranslationAPI(options: {
  readonly provider: TranslationProvider | undefined
  readonly config: TranslationConfig | undefined
  readonly schema: CompiledSchema
  readonly project: ProjectAPI
  readonly api: Pick<LocalAPI, 'transaction'>
  readonly richText: RichTextFeatureRegistry
  readonly validateCustomField: (field: CompiledField, value: JsonValue, path: string) => import("aonida/errors").OperationMessage | undefined
}): TranslationAPI {
  const { provider, config, schema, project, api, richText, validateCustomField } = options
  validateTranslationConfig(provider, config)
  const limits: Required<TranslationLimits> = { ...defaults, ...Object.fromEntries(Object.entries(config ?? {}).filter(([key, value]) => key in defaults && value !== undefined)) }
  const models = new Map(schema.models.map(model => [model.id, model]))

  async function run(input: TranslationTarget, select: (model: CompiledModel) => readonly CompiledField[], overwrite: boolean): Promise<TranslationSuggestion> {
    if (!provider) throw new OperationError('TRANSLATION_UNAVAILABLE', 'No translation provider is configured for this project.')
    const model = models.get(input.model)
    if (!model) throw new OperationError('OPERATION_NOT_FOUND', `Model "${input.model}" does not exist.`)
    if (!isDocumentId(input.id)) throw new OperationError('OPERATION_NOT_FOUND', 'The requested document does not exist.')
    if (model.localization === 'none') throw new OperationError('INVALID_LOCALIZATION', `Model "${model.id}" is not localized.`)
    const sourceLocale = canonicalLocaleCode(input.sourceLocale)
    const targetLocale = canonicalLocaleCode(input.targetLocale)
    if (sourceLocale === targetLocale) throw new OperationError('INVALID_LOCALIZATION', 'Source and target locales must differ.')
    const read = () => api.transaction(async (operations, database) => {
      await database.localization?.lockConfiguration(false)
      await database.localization?.lockModelLocalePolicy(model.id, false)
      const state = await (database.localization?.read() ?? project.get())
      if (!state.initialized) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project before translating content.')
      const allowed = effectiveModelLocales(model, state)
      for (const locale of [sourceLocale, targetLocale]) {
        if (!allowed.includes(locale)) throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not available for model "${model.id}".`, { errorReason: 'localeNotSupported' })
      }
      const identity = { model: model.id, id: input.id }
      const check = { ...identity, stage: 'draft' as const, ...(input.context ? { context: input.context } : {}) }
      await database.integrity?.lock(identity, false)
      // The target read needs its own authorization because the review returns current target values.
      await operations.assertRecordAccess({ ...check, operation: 'read', locale: sourceLocale })
      await operations.assertRecordAccess({ ...check, operation: 'read', locale: targetLocale, allowMissingLocale: true })
      await operations.assertRecordAccess({ ...check, operation: 'update', locale: targetLocale, allowMissingLocale: true })
      const [snapshot] = await database.getLifecycleSnapshots({ model: model.id, ids: [input.id] })
      if (!snapshot?.working) throw new OperationError('OPERATION_NOT_FOUND', 'The requested document does not exist.')
      const source = snapshot.locales.find(variant => variant.locale === sourceLocale)?.working?.data
      const target = snapshot.locales.find(variant => variant.locale === targetLocale)?.working?.data ?? null
      return { version: snapshot.working.version, source, target }
    })
    const before = await read()
    if (!before.source) throw new OperationError('INVALID_OPERATION', `The source locale "${sourceLocale}" has no working content to translate.`)

    const operation: Operation = { units: [], apply: [], overwrite, characters: 0 }
    const fields: TranslationFieldResult[] = []
    const values: Record_ = {}
    for (const field of select(model)) {
      const source = before.source[field.name]
      const current = before.target?.[field.name]
      const outcome = plan(field, source, current, operation, value => { values[field.name] = value })
      fields.push(outcome === 'proposed'
        ? { field: field.name, status: 'proposed', source: source as JsonValue, ...(current === undefined ? {} : { current }), proposed: values[field.name]! }
        : { field: field.name, status: 'skipped', reason: outcome })
    }
    if (operation.characters > limits.maxCharactersPerOperation) {
      throw new OperationError('INVALID_OPERATION', `This translation exceeds the ${limits.maxCharactersPerOperation} character limit. Translate fewer fields.`)
    }

    // No database transaction or lock is open here: the provider call may be slow.
    const translated = await translateUnits(provider, operation.units, sourceLocale, targetLocale, limits, input.signal)
    operation.apply.forEach((apply, index) => apply(translated.texts[index]!))
    for (const item of fields) if (item.status === 'proposed') {
      const field = model.fields.find(candidate => candidate.name === item.field)!
      values[item.field] = validateValue(field, values[item.field], item.field, {
        complete: false, defaults: false, richText, validateCustomField,
        normalizeRichTextIds: false, normalizeRichTextAnchors: false,
      })
    }
    // Proposed values hold the translated text now; copy the final snapshots into the response.
    const final = fields.map(item => item.status === 'proposed' ? { ...item, proposed: values[item.field]! } : item)

    const after = await read()
    const touched = final.filter(item => item.status === 'proposed').map(item => item.field)
    const basis = (snapshot: typeof before) => canonicalJson([snapshot.version, touched.map(name => [snapshot.source?.[name], snapshot.target?.[name], snapshot.target === null])])
    if (basis(before) !== basis(after)) {
      throw new OperationError('CONCURRENCY_CONFLICT', 'The document changed while it was being translated. Nothing was applied; request the translation again.', { errorReason: 'documentChanged' })
    }
    return {
      model: model.id, id: input.id, sourceLocale, targetLocale,
      ...(before.version === undefined ? {} : { version: before.version }),
      targetExists: before.target !== null, fields: final, values,
      usage: { units: operation.units.length, characters: operation.characters, requests: translated.requests },
    }
  }

  return {
    status: () => provider ? { available: true, limits } : { available: false },
    eligibleFields(modelId) {
      const model = models.get(modelId)
      if (!model || model.localization === 'none') return []
      return model.fields.filter(field => field.localized && fieldEligible(field)).map(field => field.name)
    },
    translateField(input) {
      return run(input, model => {
        const field = model.fields.find(candidate => candidate.name === input.field)
        if (!field) throw new OperationError('INVALID_OPERATION', `Field "${input.field}" does not exist on model "${model.id}".`)
        if (!field.localized) throw new OperationError('INVALID_OPERATION', `Field "${field.name}" is Shared and is never translated.`)
        return [field]
      }, input.overwrite === true)
    },
    translateDocument: input => run(input, model => selectFields(model, input.fields), input.overwrite === true),
    translateMissing: input => run(input, model => selectFields(model, input.fields), false),
  }
}

function selectFields(model: CompiledModel, selected?: readonly string[]): readonly CompiledField[] {
  if (selected === undefined) return model.fields.filter(field => field.localized && fieldEligible(field))
  if (!Array.isArray(selected) || selected.length < 1 || selected.length > 100 || new Set(selected).size !== selected.length) {
    throw new OperationError('INVALID_OPERATION', 'Choose between 1 and 100 distinct fields to translate.')
  }
  return selected.map(name => {
    const field = model.fields.find(candidate => candidate.name === name)
    if (!field) throw new OperationError('INVALID_OPERATION', `Field "${name}" does not exist on model "${model.id}".`)
    if (!field.localized) throw new OperationError('INVALID_OPERATION', `Field "${name}" is Shared and is never translated.`)
    return field
  })
}

function fieldEligible(field: CompiledField): boolean {
  if (excluded(field)) return false
  if (field.type === 'group' || field.type === 'array') return Boolean(field.fields?.some(child => child.localized && fieldEligible(child)))
  if (field.type === 'blocks') return Boolean(field.blocks?.some(block => block.fields.some(child => child.localized && fieldEligible(child))))
  if (field.type === 'table') return field.columns
    ? field.columns.some(column => (column.type === 'text' || column.type === 'textarea') && !excluded(column))
    : field.allowedColumnTypes === undefined || field.allowedColumnTypes.some(type => type === 'text' || type === 'textarea')
  if (field.type === 'select') return false
  return field.type === 'text' || field.type === 'textarea' || field.type === 'richText' ||
    (field.dataType === 'string' && field.admin?.translate === true)
}

/** Slugs and unique values identify content, and an explicit opt-out is respected. */
function excluded(field: CompiledField): boolean {
  return field.admin?.translate === false || field.unique || field.name === 'slug'
}

const hasText = (value: string) => value.trim().length > 0

/** Meaningful content: non-blank text, rich text with text or a non-paragraph node, a non-empty list. */
function hasContent(field: CompiledField, value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (field.type === 'text' || field.type === 'textarea') return typeof value === 'string' && hasText(value)
  if (field.type === 'richText') return richTextHasContent(value)
  if (field.type === 'array' || field.type === 'blocks') return Array.isArray(value) && value.length > 0
  if (field.type === 'table') return isRecord(value) && ((Array.isArray(value.rows) && value.rows.length > 0) || (Array.isArray(value.columns) && value.columns.length > 0))
  return true
}

function richTextHasContent(node: unknown): boolean {
  if (!isRecord(node)) return false
  if (node.type === 'text') return typeof node.text === 'string' && hasText(node.text)
  if (node.type !== 'doc' && node.type !== 'paragraph') return true
  return Array.isArray(node.content) && node.content.some(richTextHasContent)
}

/** Decides one field, registering its text units. Returns 'proposed' after calling assign with the value to be filled in. */
function plan(field: CompiledField, source: unknown, target: unknown, operation: Operation, assign: (value: JsonValue) => void): 'proposed' | TranslationSkipReason {
  if (excluded(field)) return 'excluded'
  if (field.type === 'group') {
    const result: Record_ = isRecord(target) ? structuredClone(target) : {}
    const src = isRecord(source) ? source : {}
    const outcomes = (field.fields ?? []).filter(child => child.localized).map(child =>
      plan(child, src[child.name], isRecord(target) ? target[child.name] : undefined, operation, value => { result[child.name] = value }))
    if (!outcomes.includes('proposed')) return outcomes.find(outcome => outcome === 'existing-target') ?? outcomes[0] ?? 'no-translatable-text'
    assign(result)
    return 'proposed'
  }
  if (!['text', 'textarea', 'richText', 'array', 'blocks', 'table'].includes(field.type) && !(field.dataType === 'string' && field.admin?.translate === true)) return field.type === 'json' || field.type === 'assetUsage' ? 'unsupported' : 'no-translatable-text'
  if (!field.localized) return 'excluded'
  if (!hasContent(field, source)) return 'empty-source'
  if (hasContent(field, target) && !operation.overwrite) return 'existing-target'

  const mark = { units: operation.units.length, apply: operation.apply.length, characters: operation.characters }
  const staged: { value?: JsonValue; committed: boolean } = { committed: false }
  build(field, source as JsonValue, operation, value => { staged.value = value; if (staged.committed) assign(value) })
  if (operation.units.length === mark.units) {
    operation.apply.length = mark.apply
    operation.characters = mark.characters
    return 'no-translatable-text'
  }
  staged.committed = true
  assign(staged.value as JsonValue)
  return 'proposed'
}

/** Copies the source structure, identities and non-text values, and registers every translatable string. */
function build(field: CompiledField, value: JsonValue, operation: Operation, assign: (value: JsonValue) => void): void {
  if (excluded(field)) { assign(structuredClone(value)); return }
  if (value === null || value === undefined) { assign(value); return }
  if (field.type === 'text' || field.type === 'textarea' || field.dataType === 'string' && field.admin?.translate === true) {
    if (typeof value !== 'string' || !hasText(value)) { assign(value); return }
    const lead = /^\s*/.exec(value)![0]
    const trail = /\s*$/.exec(value.slice(lead.length))![0]
    register(operation, value.trim(), undefined, text => assign(`${lead}${text}${trail}`))
    assign(value)
    return
  }
  if (field.type === 'richText') { assign(buildRichText(value, operation)); return }
  if (field.type === 'table' && isRecord(value) && Array.isArray(value.rows)) {
    const result = structuredClone(value) as Record<string, unknown> & { rows: unknown[]; columns?: unknown[] }
    const columns = Array.isArray(result.columns)
      ? result.columns.flatMap(column => isRecord(column) && typeof column.id === 'string' && typeof column.type === 'string'
        ? [{ id: column.id, type: column.type, excluded: false }] : [])
      : (field.columns ?? []).map(column => ({ id: column.name, type: column.type, excluded: excluded(column) }))
    const translatable = new Map(columns.filter(column => !column.excluded && (column.type === 'text' || column.type === 'textarea')).map(column => [column.id, column]))
    result.rows = result.rows.map(row => {
      if (!isRecord(row) || !isRecord(row.cells)) return row
      const cells: Record<string, unknown> = { ...row.cells }
      for (const [id] of translatable) {
        const cell = cells[id]
        if (typeof cell !== 'string' || !hasText(cell)) continue
        const lead = /^\s*/.exec(cell)![0]
        const trail = /\s*$/.exec(cell.slice(lead.length))![0]
        register(operation, cell.trim(), undefined, translated => { cells[id] = `${lead}${translated}${trail}` })
      }
      return { ...row, cells }
    })
    assign(result as JsonValue)
    return
  }
  if (field.type === 'group' && isRecord(value)) {
    const result: Record_ = {}
    for (const child of field.fields ?? []) if (child.localized && value[child.name] !== undefined) build(child, value[child.name]!, operation, next => { result[child.name] = next })
    assign(result)
    return
  }
  if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
    assign(value.map(item => {
      if (!isRecord(item)) return item
      // Stable item and block identities and the block type are copied, never regenerated.
      const result: Record_ = { ...(item.id === undefined ? {} : { id: item.id }), ...(field.type === 'blocks' ? { type: item.type! } : {}) }
      const children = field.type === 'blocks' ? field.blocks?.find(block => block.id === item.type)?.fields ?? [] : field.fields ?? []
      for (const child of children) if (item[child.name] !== undefined) build(child, item[child.name]!, operation, next => { result[child.name] = next })
      return result
    }))
    return
  }
  assign(structuredClone(value))
}

function register(operation: Operation, text: string, context: string | undefined, apply: (text: string) => void): void {
  const protectedText = protectPlaceholders(text, operation.units.length)
  operation.units.push({ id: `u${operation.units.length + 1}`, text: protectedText.text, ...(context ? { context } : {}) })
  operation.apply.push(translated => apply(protectedText.restore(translated)))
  operation.characters += text.length
}

const placeholderPattern = /\{\{[^{}\r\n]{1,256}\}\}|\$\{[A-Za-z_][\w.]*\}|%(?:\d+\$)?[sdif]|(?<!\\)\{[A-Za-z_][\w.]*\}|:[A-Za-z_][\w]*/g

function protectPlaceholders(text: string, unitIndex: number): { text: string; restore(translated: string): string } {
  const placeholders = [...text.matchAll(placeholderPattern)].map(match => match[0])
  if (!placeholders.length) return { text, restore: translated => translated }
  let marker = `ZXQPLH${unitIndex}QXZ`
  let collision = 0
  while (text.includes(marker)) marker = `ZXQPLH${unitIndex}X${++collision}QXZ`
  const tokens = placeholders.map((value, index) => ({ value, token: `${marker}${index}X` }))
  let output = text
  for (const item of tokens) output = output.replace(item.value, item.token)
  return {
    text: output,
    restore(translated) {
      for (const { value, token } of tokens) {
        if (translated.split(token).length - 1 !== 1) throw new OperationError('TRANSLATION_FAILED', 'The translation provider changed a protected placeholder. Nothing was applied.')
        translated = translated.replace(token, () => value)
      }
      return translated
    },
  }
}

/** Translates only text nodes. Structure, marks, attributes (links, references, media, heading anchors) and node IDs are copied unchanged. */
function buildRichText(value: JsonValue, operation: Operation): JsonValue {
  const clone = structuredClone(value)
  const visit = (node: unknown): void => {
    if (!isRecord(node)) return
    // Heading anchors are copied unchanged: internal #fragment links keep resolving in the target.
    if (node.type === 'codeBlock') return
    if (node.type === 'text') {
      const marks = Array.isArray(node.marks) ? node.marks : []
      if (typeof node.text !== 'string' || !hasText(node.text) || marks.some(mark => isRecord(mark) && mark.type === 'code')) return
      const text = node.text
      const lead = /^\s*/.exec(text)![0]
      const trail = /\s*$/.exec(text.slice(lead.length))![0]
      register(operation, text.trim(), undefined, translated => { node.text = `${lead}${translated}${trail}` })
      return
    }
    if (Array.isArray(node.content)) for (const child of node.content) visit(child)
  }
  visit(clone)
  return clone
}

async function translateUnits(adapter: TranslationAdapter, units: readonly TranslationUnit[], sourceLocale: string, targetLocale: string, limits: Required<TranslationLimits>, signal?: AbortSignal): Promise<{ texts: string[]; requests: number }> {
  const batches: TranslationUnit[][] = []
  for (let start = 0; start < units.length;) {
    // Bounded batches; a unit larger than the batch limit still travels alone.
    let end = start
    let characters = 0
    while (end < units.length && end - start < limits.maxUnitsPerRequest && (end === start || characters + units[end]!.text.length <= limits.maxCharactersPerRequest)) characters += units[end++]!.text.length
    batches.push(units.slice(start, end))
    start = end
  }
  if (batches.length > limits.maxRequestsPerOperation) {
    throw new OperationError('INVALID_OPERATION', `This translation needs ${batches.length} provider calls; at most ${limits.maxRequestsPerOperation} are allowed. Translate fewer fields.`)
  }
  const deadline = Date.now() + limits.operationTimeoutMs
  const texts: string[] = []
  for (const batch of batches) {
    // Sequential, so one overall deadline bounds the whole operation. Each call gets only the time that is left.
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new OperationError('TRANSLATION_FAILED', `The translation exceeded its ${limits.operationTimeoutMs} ms operation deadline. Nothing was applied.`)
    texts.push(...await callAdapter(adapter, batch, sourceLocale, targetLocale, Math.min(limits.timeoutMs, remaining), signal))
  }
  return { texts, requests: batches.length }
}

async function callAdapter(adapter: TranslationAdapter, batch: readonly TranslationUnit[], sourceLocale: string, targetLocale: string, timeoutMs: number, caller?: AbortSignal): Promise<string[]> {
  if (caller?.aborted) throw new OperationError('TRANSLATION_FAILED', 'The translation was cancelled before it started.')
  const controller = new AbortController()
  let abort!: () => void
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // Install cancellation before invoking the adapter, which may abort synchronously.
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => {
        reject(new OperationError('TRANSLATION_FAILED', 'The translation was cancelled. The provider may still process the request.'))
        controller.abort()
      }
      caller?.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => {
        reject(new OperationError('TRANSLATION_FAILED', `The translation provider did not respond within ${timeoutMs} ms. The request may still have been processed by the provider.`))
        controller.abort()
      }, timeoutMs)
    })
    // Keep synchronous throws inside the race, including a throw immediately after cancellation.
    const translate = async () => adapter.translate({ sourceLocale, targetLocale, units: batch, signal: controller.signal })
    const result = await Promise.race([interrupted, translate()])
    return validateResult(batch, result)
  } catch (error) {
    if (error instanceof OperationError) throw error
    throw new OperationError('TRANSLATION_FAILED', 'The translation provider failed.')
  } finally {
    clearTimeout(timer)
    caller?.removeEventListener('abort', abort)
  }
}

/** Provider output is untrusted: ids must match exactly and every text must be a bounded non-empty string. */
function validateResult(batch: readonly TranslationUnit[], result: unknown): string[] {
  const bad = (message: string): never => { throw new OperationError('TRANSLATION_FAILED', `The translation provider returned an invalid result: ${message}.`) }
  if (!isRecord(result) || !Array.isArray(result.units) || result.units.length !== batch.length) return bad('unit count does not match the request')
  const byId = new Map<string, string>()
  for (const entry of result.units as unknown[]) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.text !== 'string') return bad('malformed unit')
    if (byId.has(entry.id)) return bad('duplicate unit')
    byId.set(entry.id, entry.text)
  }
  return batch.map(unit => {
    const text = byId.get(unit.id)
    if (text === undefined) return bad('missing unit')
    if (!hasText(text)) return bad('empty translation')
    if (text.length > Math.min(unit.text.length * 8 + 200, 100_000)) return bad('oversized translation')
    return text.trim()
  })
}
