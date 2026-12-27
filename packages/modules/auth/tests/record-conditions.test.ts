import { expect, test } from 'vite-plus/test'
import {
  andRecordAccess,
  orRecordAccess,
  resolveRecordAccessRule,
  matchesRecordCondition,
  mergeRecordPatch,
  recordAccessContext,
} from '../services/authorization/record-access.js'

const context = recordAccessContext({ operation: 'update', model: 'post' })
const own = { owner: { eq: 'writer' } }
const local = { locale: { eq: 'fr' } }
const candidate = {
  owner: 'writer',
  locale: 'en',
  detail: { score: 4 },
  tags: ['public'],
  title: 'Alpha Beta',
}

test('composition preserves the scope of each rule and denies empty alternatives', () => {
  const resolve = (rule: Parameters<typeof resolveRecordAccessRule>[0]) =>
    resolveRecordAccessRule(rule, context)
  expect(resolve(undefined)).toBe(true)
  expect(resolve(andRecordAccess())).toBe(true)
  expect(resolve(orRecordAccess())).toBe(false)
  expect(resolve(andRecordAccess(true, own, () => local))).toEqual({ and: [own, local] })
  expect(resolve(orRecordAccess(false, own, () => local))).toEqual({ or: [own, local] })
  expect(resolve(andRecordAccess(own, () => false))).toBe(false)
  expect(resolve(orRecordAccess(local, () => true))).toBe(true)
  expect(matchesRecordCondition(candidate, { or: [local, own] })).toBe(true)
  expect(matchesRecordCondition(candidate, { and: [own, local] })).toBe(false)
})

test('only an identified human inherits the trusted super administrator flag', () => {
  const authorization = { roles: ['editor'], permissions: ['read'], superAdmin: true }
  for (const actor of [
    { type: 'user' },
    { type: 'integration', id: 'user:alice' },
    { type: 'system', id: 'alice' },
  ] as const) {
    const ctx = recordAccessContext({ ...context, context: { actor, authorization } })
    expect(ctx.user).toBeNull()
    expect(resolveRecordAccessRule(false, ctx)).toBe(false)
  }
  const input = {
    operation: 'update',
    model: 'post',
    locale: 'fr',
    stage: 'draft',
    document: candidate,
    data: { title: 'Updated' },
  } as const
  const actor = { type: 'user', id: 'user:alice' } as const
  const admin = recordAccessContext({ ...input, context: { actor, authorization } })
  expect(admin).toEqual({ ...input, user: { id: 'alice', ...authorization } })
  expect(resolveRecordAccessRule(false, admin)).toBe(true)
  expect(recordAccessContext({ ...input, context: { actor } }).user).toEqual({
    id: 'alice',
    roles: [],
    permissions: [],
    superAdmin: false,
  })
})

test('evaluate the resulting nested candidate without mutating the persisted record', () => {
  const patch = mergeRecordPatch(candidate, {
    detail: { visible: true },
    tags: ['members'],
    title: null,
  })
  expect(patch).toEqual({
    ...candidate,
    detail: { score: 4, visible: true },
    tags: ['members'],
    title: null,
  })
  expect(candidate.detail).toEqual({ score: 4 })
  expect(candidate.tags).toEqual(['public'])
  expect(
    matchesRecordCondition(patch, { 'detail.visible': { eq: true }, title: { isNull: true } }),
  ).toBe(true)
  expect(matchesRecordCondition(candidate, { 'tags.0': { eq: 'public' } })).toBe(false)
})

test.each([
  ['gt', 4, false],
  ['gt', 3, true],
  ['gte', 4, true],
  ['gte', 5, false],
  ['lt', 4, false],
  ['lt', 5, true],
  ['lte', 4, true],
  ['lte', 3, false],
  ['lt', '5', false],
  ['ne', 4, false],
  ['eq', 4, true],
  ['in', [4], true],
  ['notIn', [4], false],
  ['isNull', false, true],
  ['unknown', true, false],
] as const)('numeric permission %s with %j gives %s', (operator, value, expected) => {
  expect(matchesRecordCondition(candidate, { 'detail.score': { [operator]: value } })).toBe(
    expected,
  )
})

test.each([
  ['startsWith', 'Alpha', true],
  ['endsWith', 'Beta', true],
  ['contains', 'beta', false],
  ['containsInsensitive', 'beta', true],
  ['notContains', 'Beta', false],
  ['gt', 'Alpha', true],
  ['lte', 'Alpha Beta', true],
] as const)('text permission %s with %s gives %s', (operator, value, expected) => {
  expect(matchesRecordCondition(candidate, { title: { [operator]: value } })).toBe(expected)
})
