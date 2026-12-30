import { normalizePagination } from 'aonida/internal'
import type { AccessControlDatabaseOperations, AccessUserRecord, AccessUserState } from './persistence.js'

const pageSize = 100
const maximumCandidates = 10_000
const identity = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,159}$/

export type ReviewerSelector = { readonly type: 'team' | 'user' | 'role'; readonly id: string }
export interface ResolvedReviewerPool { readonly principalKeys: readonly string[] }

function hasPermission(state: AccessUserState, permission: string): boolean {
  return state.status === 'active' && (state.superAdmin ||
    state.effectiveRoleAssignments.some(assignment => assignment.role.permissions.includes(permission)))
}

function matchesSelector(state: AccessUserState, selector: ReviewerSelector): boolean {
  if (selector.type === 'user') return state.userId === selector.id
  if (selector.type === 'team') return state.teamMemberships.some(team => team.id === selector.id)
  return state.effectiveRoleAssignments.some(assignment => assignment.role.id === selector.id)
}

function windowFor(page: number) {
  return { plan: normalizePagination({ mode: 'page', page, limit: pageSize, total: true }, undefined, pageSize),
    binding: { operation: 'editorial-reviewer-pool' }, secret: undefined }
}

/** Resolve a reviewer selector against live Auth state, returning opaque active principals only. */
export async function resolveReviewerPool(
  store: Pick<AccessControlDatabaseOperations, 'listUsers' | 'getUserAuthorization'>,
  selector: ReviewerSelector,
  permission: string,
): Promise<ResolvedReviewerPool | undefined> {
  if (!selector || (selector.type !== 'team' && selector.type !== 'user' && selector.type !== 'role') ||
    typeof selector.id !== 'string' || !identity.test(selector.id) ||
    typeof permission !== 'string' || !identity.test(permission)) return undefined

  if (selector.type === 'user') {
    const userId = selector.id.replace(/^user:/, '')
    if (!identity.test(userId)) return undefined
    const state = await store.getUserAuthorization(userId)
    return state && state.userId === userId && hasPermission(state, permission)
      ? { principalKeys: [state.userId] } : undefined
  }

  const filter = selector.type === 'team'
    ? { teamId: selector.id }
    : { roleId: selector.id, roleAssignment: 'effective' as const }
  const first = await store.listUsers({ status: 'active', ...filter, window: windowFor(1) })
  const pagination = first.pagination
  const total = pagination && typeof pagination === 'object' && 'total' in pagination
    ? pagination.total?.items : undefined
  if (!Number.isSafeInteger(total) || total! < 0 || total! > maximumCandidates) return undefined

  const candidates: AccessUserRecord[] = [...first.results]
  const pageCount = Math.ceil(total! / pageSize)
  if (first.results.length !== Math.min(pageSize, total!) ||
    !pagination || typeof pagination !== 'object' || pagination.nav.has.next !== (pageCount > 1)) return undefined
  for (let page = 2; page <= pageCount; page++) {
    const result = await store.listUsers({ status: 'active', ...filter, window: windowFor(page) })
    const metadata = result.pagination
    if (!metadata || typeof metadata !== 'object' || !('total' in metadata) || metadata.total?.items !== total ||
      result.results.length !== Math.min(pageSize, total! - candidates.length) ||
      metadata.nav.has.next !== (page < pageCount)) return undefined
    candidates.push(...result.results)
  }
  if (candidates.length !== total || new Set(candidates.map(user => user.userId)).size !== candidates.length) return undefined

  const principals: string[] = []
  for (const candidate of candidates) {
    const current = await store.getUserAuthorization(candidate.userId)
    if (!current || current.status !== 'active') continue
    if (current.userId !== candidate.userId) return undefined
    if (matchesSelector(current, selector) && hasPermission(current, permission)) principals.push(current.userId)
  }
  const unique = [...new Set(principals)].sort()
  return unique.length ? { principalKeys: unique } : undefined
}
