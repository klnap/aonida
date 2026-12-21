import { z } from 'zod'
import type { JsonValue } from '../contracts/wire-types.js'
import { ValidationError, validationIssuesFrom } from '../errors.js'
import type { ValidationIssue } from '../errors.js'

const documentSchema = z.record(z.string(), z.json())
type DocumentData = Readonly<Record<string, JsonValue>>
export type ModelValidation = z.ZodType | ((context: {
  readonly z: typeof z
  readonly schema: typeof documentSchema
  readonly document: DocumentData
}) => z.ZodType)

export function validateModelData(validate: ModelValidation | undefined, document: DocumentData, allowMissing = false): void {
  if (!validate) return
  if (typeof validate !== 'function') return validateRules(validate, document, 'document', allowMissing)
  let schema: z.ZodType
  try {
    schema = validate({ z, schema: documentSchema, document: structuredClone(document) })
    if (!schema || typeof schema.safeParse !== 'function') throw new TypeError('Expected a Zod schema.')
  } catch {
    throw new ValidationError('The model validate factory must return a Zod schema.')
  }
  validateRules(schema, document, 'document', allowMissing)
}

/** Applies a Zod rule and deliberately discards its parsed output so model data is never rewritten. */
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
  return prefix ? path ? `${prefix}.${path}` : prefix : path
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
