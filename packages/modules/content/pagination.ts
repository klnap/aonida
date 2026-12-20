import { OperationError } from 'aonida/errors'
import type { PaginationConfig, PaginationInput, PaginationResult } from '@aonida/sdk/contracts'

export interface NormalizedPagination {
  readonly mode: 'page' | 'cursor' | 'off'
  readonly limit: number
  readonly page: number
  readonly offset: number
  readonly total: boolean
  readonly after?: string
  readonly before?: string
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

const defaults = { defaultLimit: 20, maxLimit: 100, maxUnpaginatedItems: 1000 }
function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

export function paginationLimits(config: PaginationConfig = {}): Required<PaginationConfig> {
  if (!plain(config) || Object.entries(config).some(([name, value]) => !Object.hasOwn(defaults, name) || !positive(value)))
    throw new OperationError('INVALID_CONFIG', 'Pagination limits must be positive safe integers.')
  const limits = { ...defaults, ...config }
  if (limits.defaultLimit > limits.maxLimit)
    throw new OperationError('INVALID_CONFIG', 'pagination.defaultLimit cannot exceed pagination.maxLimit.')
  return limits
}

export function normalizePagination(input: unknown, config?: PaginationConfig, maxLimit = Number.MAX_SAFE_INTEGER): NormalizedPagination {
  const limits = paginationLimits(config)
  if (input === false) return { mode: 'off', page: 1, offset: 0, limit: Math.min(limits.maxUnpaginatedItems, maxLimit), total: false }
  const value = input === undefined || input === true ? {} : input
  const invalid = () => new OperationError('INVALID_PAGINATION', 'Invalid pagination options or limit.')
  if (!plain(value)) throw invalid()
  const { mode = 'page', page = 1, limit = Math.min(limits.defaultLimit, maxLimit), total = false, before, after } = value
  const keys = mode === 'page' ? ['page', 'mode', 'limit', 'total'] : ['mode', 'limit', 'total', 'before', 'after']
  if ((mode !== 'page' && mode !== 'cursor') || Object.keys(value).some(key => !keys.includes(key)) ||
      typeof total !== 'boolean' || !positive(page) || !positive(limit) || limit > Math.min(limits.maxLimit, maxLimit) ||
      !Number.isSafeInteger(page * limit) || (before !== undefined && after !== undefined)) throw invalid()
  for (const token of [before, after]) {
    if (token !== undefined && (typeof token !== 'string' || !token || token.length > 4096 || !/^[\w.-]+$/.test(token))) throw invalid()
  }
  return { mode, page, limit, total, offset: (page - 1) * limit,
    ...(typeof before === 'string' ? { before } : {}), ...(typeof after === 'string' ? { after } : {}) }
}

export interface PageEvidence {
  readonly total?: number
  readonly prev: boolean
  readonly next: boolean
  readonly prevCursor?: string | null
  readonly nextCursor?: string | null
}

export function pageMetadata(plan: NormalizedPagination, size: number, evidence: PageEvidence): PaginationResult<PaginationInput> {
  const { mode, page, offset, limit } = plan
  if (mode === 'off') {
    if (size > limit || evidence.next) throw new OperationError('UNPAGINATED_RESULT_LIMIT_EXCEEDED', 'Too many matching resources. Use pagination or automatic iteration.')
    return false
  }
  const items = plan.total ? evidence.total : undefined
  if (plan.total && (items === undefined || !Number.isSafeInteger(items) || items < 0))
    throw new OperationError('DATABASE_OPERATION_ERROR', 'Missing exact pagination total.')
  if (mode === 'cursor') {
    const prev = evidence.prev ? evidence.prevCursor ?? null : null
    const next = evidence.next ? evidence.nextCursor ?? null : null
    if (evidence.prev !== Boolean(prev) || evidence.next !== Boolean(next))
      throw new OperationError('INVALID_CURSOR', 'Missing pagination boundary.')
    return { mode, limit, ...(items !== undefined ? { total: { items } } : {}),
      nav: { has: { prev: Boolean(prev), next: Boolean(next) }, cursors: { prev, next } } }
  }
  const prev = page > 1 && (items === undefined ? size > 0 || evidence.prev : items > offset - limit)
  const next = items === undefined ? size > 0 && evidence.next : offset + size < items
  return { mode, page, limit, range: { from: size ? offset + 1 : 0, to: size ? offset + size : 0 },
    ...(items !== undefined ? { total: { items, pages: Math.ceil(items / limit) } } : {}),
    nav: { has: { prev, next }, pages: { prev: prev ? page - 1 : null, next: next ? page + 1 : null } } }
}
