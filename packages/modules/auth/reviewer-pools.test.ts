import { expect, test } from 'vite-plus/test'
import type { AccessControlDatabaseOperations, AccessRoleRecord, AccessUserRecord, AccessUserState } from './persistence.js'
import { resolveReviewerPool } from './reviewer-pools.js'

const role = (id: string, permissions: readonly string[]): AccessRoleRecord => ({
  id, name: id, description: '', permissions, version: 1, createdAt: '', updatedAt: '',
})
function state(userId: string, options: {
  status?: 'active' | 'inactive'; superAdmin?: boolean; roles?: readonly AccessRoleRecord[]; teams?: readonly string[]
} = {}): AccessUserState {
  const roles = options.roles ?? []
  return {
    userId, status: options.status ?? 'active', superAdmin: options.superAdmin ?? false,
    roles: roles.filter(item => item.id.startsWith('direct-')),
    teamMemberships: (options.teams ?? []).map(id => ({ id, name: id })),
    effectiveRoleAssignments: roles.map(item => ({ role: item, direct: item.id.startsWith('direct-'), teams: [] })),
  }
}
const record = (value: AccessUserState): AccessUserRecord => ({
  ...value, email: `${value.userId}@example.test`, name: value.userId, firstName: '', lastName: '',
  profile: {}, version: 1, createdAt: '', updatedAt: '',
})

function storeFor(values: readonly AccessUserState[], options: { reportedTotal?: number; current?: ReadonlyMap<string, AccessUserState | null> } = {}) {
  const calls: number[] = []
  const store = {
    async getUserAuthorization(id: string) {
      return options.current?.has(id) ? options.current.get(id) ?? null : values.find(item => item.userId === id) ?? null
    },
    async listUsers(query: { status?: string; roleId?: string; roleAssignment?: string; teamId?: string; window: { plan: { page: number; limit: number } } }) {
      calls.push(query.window.plan.page)
      const candidates = values.filter(item => item.status === 'active' &&
        (!query.teamId || item.teamMemberships.some(team => team.id === query.teamId)) &&
        (!query.roleId || item.effectiveRoleAssignments.some(assignment => assignment.role.id === query.roleId)))
      const { page, limit } = query.window.plan
      const total = options.reportedTotal ?? candidates.length
      return {
        results: candidates.slice((page - 1) * limit, page * limit).map(record),
        pagination: { mode: 'page' as const, page, limit, range: { from: (page - 1) * limit + 1, to: Math.min(page * limit, total) },
          total: { items: total, pages: Math.ceil(total / limit) },
          nav: { has: { prev: page > 1, next: page * limit < total }, pages: { prev: page > 1 ? page - 1 : null, next: page * limit < total ? page + 1 : null } } },
      }
    },
  } as unknown as AccessControlDatabaseOperations
  return { store, calls }
}

test('resolves an active direct user only when the current identity has the permission', async () => {
  const allowed = state('01h4y9s0w6j6z61k1s3j9qs6zz', { roles: [role('direct-editor', ['content:review'])] })
  const disabled = state('disabled', { status: 'inactive', roles: [role('direct-editor', ['content:review'])] })
  const { store } = storeFor([allowed, disabled])
  expect(await resolveReviewerPool(store, { type: 'user', id: allowed.userId }, 'content:review')).toEqual({ principalKeys: [allowed.userId] })
  expect(await resolveReviewerPool(store, { type: 'user', id: 'disabled' }, 'content:review')).toBeUndefined()
  expect(await resolveReviewerPool(store, { type: 'user', id: allowed.userId }, 'content:publish')).toBeUndefined()
})

test('accepts base64url identities beginning with underscore or hyphen', async () => {
  for (const userId of ['_reviewer', '-reviewer']) {
    const active = state(userId, { roles: [role('direct-reviewer', ['content:review'])] })
    const { store } = storeFor([active])
    expect(await resolveReviewerPool(store, { type: 'user', id: userId }, 'content:review'))
      .toEqual({ principalKeys: [userId] })
  }
})

test('uses effective inherited role assignments and rechecks active permission grants', async () => {
  const inherited = state('inherited', { roles: [role('reviewer', ['content:review'])] })
  const unrelated = state('unrelated', { roles: [role('other', ['content:review'])] })
  const { store } = storeFor([inherited, unrelated])
  expect(await resolveReviewerPool(store, { type: 'role', id: 'reviewer' }, 'content:review')).toEqual({ principalKeys: ['inherited'] })
  expect(await resolveReviewerPool(store, { type: 'role', id: 'reviewer' }, 'content:publish')).toBeUndefined()

  const revoked = storeFor([inherited], { current: new Map([['inherited', null]]) })
  expect(await resolveReviewerPool(revoked.store, { type: 'role', id: 'reviewer' }, 'content:review')).toBeUndefined()
})

test('filters team membership, allows protected super administrators, and deduplicates principals', async () => {
  const member = state('member', { teams: ['editors'], roles: [role('direct-editor', ['content:review'])] })
  const admin = state('admin', { teams: ['editors'], superAdmin: true })
  const elsewhere = state('elsewhere', { teams: ['design'], roles: [role('direct-editor', ['content:review'])] })
  const { store } = storeFor([member, admin, elsewhere])
  expect(await resolveReviewerPool(store, { type: 'team', id: 'editors' }, 'content:review'))
    .toEqual({ principalKeys: ['admin', 'member'] })
  expect(await resolveReviewerPool(store, { type: 'team', id: 'editors' }, 'content:publish'))
    .toEqual({ principalKeys: ['admin'] })
})

test('paginates complete pools and fails closed at the configured work bound', async () => {
  const values = Array.from({ length: 205 }, (_, index) => state(`user-${index}`, {
    teams: ['reviewers'], roles: [role('direct-editor', ['content:review'])],
  }))
  const paginated = storeFor(values)
  const result = await resolveReviewerPool(paginated.store, { type: 'team', id: 'reviewers' }, 'content:review')
  expect(result?.principalKeys).toHaveLength(205)
  expect(paginated.calls).toEqual([1, 2, 3])

  const tooLarge = storeFor(values, { reportedTotal: 10_001 })
  expect(await resolveReviewerPool(tooLarge.store, { type: 'team', id: 'reviewers' }, 'content:review')).toBeUndefined()
  expect(tooLarge.calls).toEqual([1])
})

test('returns no partial pool when pagination metadata is inconsistent', async () => {
  const { store } = storeFor([state('a', { teams: ['reviewers'], roles: [role('direct-editor', ['content:review'])] })], { reportedTotal: 2 })
  expect(await resolveReviewerPool(store, { type: 'team', id: 'reviewers' }, 'content:review')).toBeUndefined()
})

test('rejects a pool if the refreshed identity differs from the listed principal', async () => {
  const members = ['first', 'second', 'other'].map(id => state(id, { teams: ['editors'], superAdmin: true }))
  const { store } = storeFor(members.slice(0, 2), { current: new Map([['second', members[2]!]]) })
  expect(await resolveReviewerPool(store, { type: 'team', id: 'editors' }, 'content:review')).toBeUndefined()
})
