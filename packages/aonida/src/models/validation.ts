export { canonicalTelephone } from './telephone.js'
import { nativeSchema, nativeObject } from "./field-schema.js"
export type { FieldValidation } from "./field-schema.js"
import { conditionValue, evaluateCondition } from '../contracts/dashboard/field-condition.js'
import { z } from 'zod'
import { normalizeDashboardText } from './i18n.js'
import type { JsonValue } from '../contracts/wire-types.js'
import { ValidationError, validationIssuesFrom, isValidOperationMessage, type OperationMessage } from '../errors.js'
import type { ValidationIssue } from '../errors.js'

import type { CompiledField, CompiledModel } from './schema.js'


type DocumentData = Readonly<Record<string, JsonValue>>
interface CandidateContext {
  readonly model: string
  readonly operation: 'create' | 'update' | 'publish' | 'restore' | 'discard'
  readonly locale: string | undefined
  readonly previousDocument: DocumentData | undefined
}

type Actor = { readonly type: 'user' | 'system' | 'integration' | 'unknown'; readonly id?: string | null }
type Advisory = { path: string; severity: 'warning' | 'info'; message: string; presentation?: OperationMessage }
export interface ValidationRuntime {
  readonly resolve?: (field: CompiledField, ids: readonly string[], keys: readonly string[], locale: string | undefined,
    stage: 'draft' | 'published') => Promise<readonly DocumentData[]>
  readonly canRead?: (model: CompiledModel, field: CompiledField) => boolean
  readonly actor?: Actor | undefined
  readonly signal?: AbortSignal | undefined
  readonly report?: (advice: Advisory) => void
  runFor?<T>(model: string, field: string | undefined, work: () => T): T
  readonly modulesFor?: (model: string, field?: string) => import('./types.js').ModuleResolver<Record<string, unknown>> | undefined
}
type ValidationApp = { readonly modules: import('./types.js').ModuleResolver<Record<string, unknown>> }
export type OptionSource = (context: Pick<ValidationContext, 'app' | 'model' | 'document' | 'locale' | 'signal' | 'actor'> & {
  readonly parent: DocumentData
  readonly path: string
}) => readonly (string | import('./types.js').SelectOption)[] | Promise<readonly (string | import('./types.js').SelectOption)[]>
export interface ValidationContext extends CandidateContext {
  readonly app: ValidationApp | undefined
  readonly warning: (message: string, presentation?: OperationMessage) => void
  readonly info: (message: string, presentation?: OperationMessage) => void
  readonly signal: AbortSignal | undefined
  readonly actor: { readonly type: Actor['type']; readonly id: string | null }
  readonly stage: 'published' | 'draft'
  readonly z: typeof z
  readonly document: DocumentData
  readonly data: DocumentData
}

export type ModelValidation = z.ZodType | ((context: ValidationContext & {
  readonly schema: ReturnType<typeof nativeObject>
}) => z.ZodType)

const planned = new WeakMap<readonly CompiledField[], readonly CompiledField[]>()
function validators(fields: readonly CompiledField[]): readonly CompiledField[] {
  const cached = planned.get(fields)
  if (cached) return cached
  const active = fields.filter(field => field.validate || field.requiredWhen || field.required || field.resolveOptions ||
    field.fields && validators(field.fields).length ||
    field.columns && validators(field.columns).length ||
    field.blocks?.some(block => validators(block.fields).length))
  planned.set(fields, active)
  return active
}

function record(value: JsonValue | undefined): value is DocumentData {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function immutableSnapshot<T>(value: T): T {
  function freeze(item: unknown) {
    if (!item || typeof item !== 'object' || Object.isFrozen(item)) return
    Object.freeze(item)
    for (const child of Object.values(item)) freeze(child)
  }
  const copy = structuredClone(value)
  freeze(copy)
  return copy
}

// Only compare JSON candidate data. Object key order can change during Zod parsing.
function sameCandidate(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' ||
      Array.isArray(a) !== Array.isArray(b) || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false
  if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return false
  const keys = Object.keys(b)
  return Object.keys(a).length === keys.length &&
    keys.every(key => Object.hasOwn(a, key) && sameCandidate(Reflect.get(a, key), Reflect.get(b, key)))
}

async function parseCandidate(schema: z.ZodType, input: unknown, path: string, allowMissing: boolean, redact: boolean) {
  let result
  try {
    result = await schema.safeParseAsync(input !== null && typeof input === 'object' ? structuredClone(input) : input)
  } catch {
    throw new ValidationError('The validation callback failed.')
  }
  if (result.success && !sameCandidate(result.data, input)) {
    throw new ValidationError('validate must preserve the value. Move transformations to the field normalization chain.', {
      validation: { path, reason: 'invalid' },
    })
  }
  if (!result.success) {
    const error = validationError(result.error, undefined, path, allowMissing, input)
    if (error && redact) throw new ValidationError('The supplied value does not satisfy its validation rules.', {
      validation: { path, reason: 'invalid' }, validationIssues: [{ path, code: 'custom', message: 'Invalid value.' }],
    })
    if (error) throw error
  }
}

function resolveSchema(factory: () => z.ZodType): z.ZodType {
  try {
    const schema = factory()
    if (schema && typeof schema.safeParseAsync === 'function') return schema
  } catch {
    // Factory exceptions can include protected application data.
  }
  throw new ValidationError('A validate factory must return a Zod schema.')
}

/** One sequential pass per effective candidate. No speculative synchronous parse of async refinements. */
export async function validateCandidate(model: CompiledModel, data: DocumentData, operation: CandidateContext['operation'],
  locale?: string, previousDocument?: DocumentData, runtime: ValidationRuntime = {}): Promise<void> {
  const fields = validators(model.fields)
  if (!fields.length && !model.validate) return
  const draft = model.publishing && operation !== 'publish'
  runtime.signal?.throwIfAborted()
  const restricted = (field: CompiledField): boolean => !!field.sensitive || !!field.encrypted ||
    runtime.canRead?.(model, field) === false || !!field.fields?.some(restricted) ||
    !!field.blocks?.some(block => block.fields.some(restricted))
  const redact = model.fields.some(restricted)
  let reported = 0
  function feedback(path: string) {
    const report = (severity: Advisory['severity']) => (message: string, presentation?: OperationMessage) => {
      if (redact || !runtime.report || reported >= 50 || typeof message !== 'string' || !message.trim() || message.length > 500) return
      reported++
      runtime.report({ path, severity, message, ...(presentation && isValidOperationMessage(presentation) &&
        { presentation: { key: presentation.key, ...(presentation.params && { params: { ...presentation.params } }) } }) })
    }
    return { warning: report('warning'), info: report('info') }
  }
  const runFor = <T>(field: string | undefined, work: () => T) =>
    runtime.runFor ? runtime.runFor(model.id, field, work) : work()
  const appFor = (path?: string): ValidationApp | undefined => {
    const modules = runtime.modulesFor?.(model.id, path)
    return modules && Object.freeze({ modules })
  }
  let context: ValidationContext | undefined
  const snapshot = () => context ??= { z, model: model.id, operation, locale, app: undefined, signal: runtime.signal,
    stage: draft && model.publishing ? 'draft' : 'published', ...feedback('document'),
    actor: Object.freeze({ type: runtime.actor?.type ?? 'unknown', id: runtime.actor?.id ?? null }),
    data: immutableSnapshot(data), document: immutableSnapshot(data), previousDocument: previousDocument && immutableSnapshot(previousDocument) }

  // Predicates and option lists affect visible state even when their diagnostics are redacted.
  let dependencySnapshot: DocumentData | undefined
  function dependencies() {
    if (!redact) return snapshot().document
    if (!dependencySnapshot) {
      const copy = { ...snapshot().document }
      for (const field of model.fields) if (restricted(field)) delete copy[field.name]
      dependencySnapshot = Object.freeze(copy)
    }
    return dependencySnapshot
  }

  async function visit(plan: readonly CompiledField[], parent: DocumentData, prefix: string) {
    for (const field of plan) {
      runtime.signal?.throwIfAborted()
      const path = prefix + '.' + field.name
      const value = Object.hasOwn(parent, field.name) ? parent[field.name] : undefined
      const requirement = field.requiredWhen
      if (requirement && (!draft || !model.publishing)) {
        let required: boolean
        try {
          required = typeof requirement === 'function'
            ? runFor(field.path, () => requirement({ data: dependencies(), path, locale }, parent === data ? dependencies() : immutableSnapshot(parent)))
            : evaluateCondition(requirement, leaf => conditionValue(leaf, parent, data))
          if (typeof required !== 'boolean') throw new TypeError()
        } catch { throw new ValidationError('The required predicate must return a boolean.') }
        if (required && (value == null || typeof value === 'string' && !value.trim() || Array.isArray(value) && !value.length)) {
          throw new ValidationError('A required field is missing.', { validation: { path, reason: 'required' },
            validationIssues: [{ path, code: 'custom', message: 'A required field is missing.' }] })
        }
      }
      if (field.resolveOptions && value != null) {
        const ready = field.dependsOn?.every(key => {
          const dependency = conditionValue({ field: key }, parent, data)
          return dependency !== undefined && dependency !== null && dependency !== ''
        })
        let accepted = false
        if (ready) {
          const { actor, signal } = snapshot()
          const document = dependencies()
          const choices = await runFor(field.path, () => loadFieldOptions(field.resolveOptions!, { document, actor, signal, path, locale, model: model.id,
            parent: parent === data ? document : immutableSnapshot(parent), app: appFor(field.path) }))
          const available = new Set(choices.map(choice => choice.value))
          accepted = field.type === 'multiSelect' || field.type === 'checkboxGroup'
            ? Array.isArray(value) && value.every(item => available.has(item))
            : typeof value === 'string' && available.has(value)
        }
        if (!accepted) throw new ValidationError('Unavailable selection.', { validation: { path, reason: 'invalid' },
          validationIssues: [{ path, code: 'custom', message: 'Select an available option.' }] })
      }
      const validate = field.validate
      if (value === undefined && (draft || !field.required) || value === null && field.nullable) continue
      if (validate || field.required) {
        await runFor(field.path, async () => {
          const schema = nativeSchema(field, validate ? field.fields : undefined, draft)
          await parseCandidate(schema, value, path, false, redact)
          if (!validate) return
          if (typeof validate !== 'function' && 'safeParseAsync' in validate)
            return parseCandidate(validate, value, path, false, redact)
          const portable = { schema, data: snapshot().document, locale, value: immutableSnapshot(value), path,
            parent: parent === data ? snapshot().document : immutableSnapshot(parent) }
          if (typeof validate !== 'function') {
            await parseCandidate(resolveSchema(() => validate.shared(portable)), value, path, false, redact)
            runtime.signal?.throwIfAborted()
          }
          const factory = typeof validate === 'function' ? validate : validate.server
          const resolve = async (input: string | readonly string[], options: { select: readonly string[] }) => {
            runtime.signal?.throwIfAborted()
            const ids = typeof input === 'string' ? [input] : input
            const allowed = new Set(Array.isArray(value) ? value : [value])
            if (!runtime.resolve || !Array.isArray(ids) || ids.length > 1000 ||
                ids.some(id => typeof id !== 'string' || !allowed.has(id))) throw new Error('Unavailable relationship.')
            const rows = await runtime.resolve(field, ids, options.select, locale, operation === 'publish' ? 'published' : 'draft')
            runtime.signal?.throwIfAborted()
            return typeof input === 'string' ? rows[0] : rows
          }
          const assertion = resolveSchema(() => factory({ ...snapshot(), ...portable, ...feedback(path), app: appFor(field.path),
            ...(field.type === 'relationship' && { resolve }) }))
          await parseCandidate(assertion, value, path, false, redact)
          runtime.signal?.throwIfAborted()
        })
      }
      if (field.type === 'group' && field.fields && record(value)) {
        await visit(validators(field.fields), value, path)
      } else if (Array.isArray(value) && (field.type === 'array' || field.type === 'blocks')) {
        for (const [index, row] of value.entries()) {
          if (!record(row)) continue
          const children = field.type === 'array' ? field.fields : field.blocks?.find(block => block.id === row.type)?.fields
          if (children) await visit(validators(children), row, path + '[' + index + ']')
        }
      } else if (field.columns && record(value) && Array.isArray(value.rows)) {
        for (const [index, row] of value.rows.entries()) {
          if (record(row) && record(row.cells)) await visit(validators(field.columns), row.cells, path + '.rows[' + index + '].cells')
        }
      }
    }
  }
  if (fields.length) await visit(fields, data, 'document')
  runtime.signal?.throwIfAborted()
  const validate = model.validate
  if (validate && (!draft || typeof validate !== 'function' || model.fields.every(f => !f.required || data[f.name] !== undefined))) {
    await runFor(undefined, async () => {
      const schema = typeof validate === 'function' ? resolveSchema(() => validate({ ...snapshot(), app: appFor(), schema: nativeObject(model.fields, draft) })) : validate
      await parseCandidate(schema, data, 'document', draft, redact)
    })
    runtime.signal?.throwIfAborted()
  }
}

export function validateRules(rules: import('zod').ZodType | undefined, value: unknown, pathPrefix = '', allowMissing = false): void {
  if (!rules) return
  let result: ReturnType<typeof rules.safeParse>
  try { result = rules.safeParse(value !== null && typeof value === 'object' ? structuredClone(value) : value) }
  catch (cause) { const error = validationError(cause, undefined, pathPrefix, allowMissing, value); if (error) throw error; return }
  if (!result.success) {
    const error = validationError(result.error, undefined, pathPrefix, allowMissing, value)
    if (error) throw error
    return
  }
}

export function validationError(cause: unknown, issues?: readonly ValidationIssue[], pathPrefix = '', allowMissing = false, input?: unknown): ValidationError | undefined {
  // Check each original path before applying the public issue limit. Messages can repeat across rows.
  if (allowMissing && cause && typeof cause === 'object' && 'issues' in cause && Array.isArray(cause.issues)) {
    const supplied = cause.issues.filter(issue => !isMissingValueIssue(issue, input))
    if (cause.issues.length && !supplied.length) return
    issues ??= validationIssuesFrom({ issues: supplied })
  }
  const formatted = (issues ?? validationIssuesFrom(cause)).map(issue => ({ ...issue, path: prefixPath(pathPrefix, issue.path) }))
  if (!formatted.length) return new ValidationError('The supplied value does not satisfy its validation rules.', { cause })
  const first = formatted[0]
  return new ValidationError('The supplied value does not satisfy its validation rules.', {
    ...(cause === undefined ? {} : { cause }),
    validationIssues: formatted,
    ...(first ? { validation: { path: first.path, reason: 'invalid', literalMessage: first.message } } : {}),
  })
}

function prefixPath(prefix: string, path: string): string {
  if (!prefix || !path) return prefix || path
  return prefix + (path.startsWith('[') ? '' : '.') + path
}

function isMissingValueIssue(source: unknown, input: unknown): boolean {
  if (!source || typeof source !== 'object' || !('code' in source) || source.code !== 'invalid_type' ||
      !('message' in source) || typeof source.message !== 'string' ||
      !('path' in source) || !Array.isArray(source.path) || !source.path.length) return false
  let current = input
  for (const segment of source.path) {
    if (typeof segment !== 'string' && !Number.isSafeInteger(segment)) return false
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, segment)) return true
    current = (current as Record<string | number, unknown>)[segment]
  }
  return current === undefined
}

export function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}
export function validDateTime(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !validDate(value.slice(0, 10))) return false
  const [hour, minute, second] = value.slice(11, 19).split(':').map(Number)
  const zone = value.endsWith('Z') ? undefined : value.slice(-6)
  return hour! <= 23 && minute! <= 59 && second! <= 59 && (!zone || Number(zone.slice(1, 3)) <= 15 && Number(zone.slice(4, 6)) <= 59) && Number.isFinite(Date.parse(value))
}


export async function loadFieldOptions(source: OptionSource, context: Parameters<OptionSource>[0]) {
  const { signal } = context
  signal?.throwIfAborted()
  try {
    const choices = await source(context)
    signal?.throwIfAborted()
    if (!Array.isArray(choices) || choices.length > 500) throw new TypeError()
    const seen = new Set<string>()
    return choices.map(choice => {
      const value: unknown = typeof choice === 'string' ? choice : choice.value
      if (typeof value !== 'string' || !value.trim() || value.length > 512 || seen.has(value)) throw new TypeError()
      seen.add(value)
      const label = normalizeDashboardText(typeof choice === 'string' ? choice : choice.label, 'select.options')
      if (JSON.stringify(label).length > 4096) throw new TypeError()
      return { value, label }
    })
  } catch {
    signal?.throwIfAborted()
    throw new ValidationError('The option source failed or returned an invalid choice list.')
  }
}
