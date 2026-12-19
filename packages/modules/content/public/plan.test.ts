import { describe, expect, test, vi } from 'vite-plus/test'
import type { CompiledField, CompiledModel, CompiledSchema } from 'aonida/models/schema'
import { createContentQueryPlan, isDraftResourceGranted } from './plan.js'
import { ContentError } from './types.js'

const text = (
  name: string,
  access: { public: boolean; filter?: readonly string[]; sort?: boolean },
): CompiledField => ({
  name,
  path: name,
  type: 'text',
  dataType: 'string',
  localized: false,
  required: false,
  unique: false,
  trackChanges: true,
  content: access,
})

const author: CompiledModel = {
  id: 'authors',
  singleton: false,
  publishing: true,
  contentPublic: true,
  localization: 'none',
  fields: [text('name', { public: true, filter: ['equals'], sort: true })],
}
const relation = (name: string, many: boolean): CompiledField => ({
  name,
  path: name,
  type: 'relationship',
  dataType: 'relationship',
  relationTo: 'authors',
  hasMany: many,
  localized: false,
  required: false,
  unique: false,
  trackChanges: true,
  content: { public: true, filter: ['equals', 'exists'] },
})
const article: CompiledModel = {
  id: 'articles',
  singleton: false,
  publishing: true,
  contentPublic: true,
  localization: 'none',
  fields: [
    text('title', { public: true, filter: ['equals'], sort: true }),
    relation('author', false),
    relation('reviewers', true),
  ],
}
const schema: CompiledSchema = { version: 1, models: [author, article] }

describe('Content query relationship planning', () => {
  test('plans nested single-reference filters against the target model', () => {
    const planned = createContentQueryPlan(schema, {
      operation: 'find',
      model: 'articles',
      where: { author: { name: { equals: 'Ada' } } },
    }).queries[0]!

    expect(planned.where).toMatchObject({
      kind: 'relation',
      field: { name: 'author' },
      target: { id: 'authors' },
      predicate: {
        kind: 'condition',
        field: { name: 'name' },
        operator: 'equals',
        value: 'Ada',
      },
    })
  })

  test('requires explicit quantifiers for many-reference filters', () => {
    const planned = createContentQueryPlan(schema, {
      operation: 'find',
      model: 'articles',
      where: { reviewers: { some: { name: { equals: 'Ada' } } } },
    }).queries[0]!

    expect(planned.where).toMatchObject({
      kind: 'quantifier',
      quantifier: 'some',
      field: { name: 'reviewers', hasMany: true },
      target: { id: 'authors' },
    })
    expect(() =>
      createContentQueryPlan(schema, {
        operation: 'find',
        model: 'articles',
        where: { reviewers: { name: { equals: 'Ada' } } },
      }),
    ).toThrow(ContentError)
  })

  test('rejects sorting through both single and many references instead of choosing an ambiguous value', () => {
    for (const field of ['author', 'reviewers']) {
      expect(() =>
        createContentQueryPlan(schema, {
          operation: 'find',
          model: 'articles',
          sort: `${field}.name`,
        }),
      ).toThrow(expect.objectContaining({ code: 'INVALID_SORT' }))
    }
  })
})

test('single queries require matching model cardinality and reject obsolete target keys', () => {
  const models = [...schema.models, { ...article, id: 'homepage', singleton: true }]
  const current = { ...schema, models }
  expect(createContentQueryPlan(current, { operation: 'single', model: 'homepage' }).queries[0]?.model.id).toBe('homepage')
  expect(() => createContentQueryPlan(current, { operation: 'single', model: 'articles' })).toThrow()
  expect(() => createContentQueryPlan(current, { model: 'homepage' })).toThrow()
  expect(() => createContentQueryPlan(current, { collection: 'articles' } as never)).toThrow()
})

test('organizational filters are unavailable on ordinary and composite public queries', () => {
  const request = { model:'articles', tags:{ untagged:true } }
  expect(() => createContentQueryPlan(schema, request)).toThrow(ContentError)
  expect(() => createContentQueryPlan(schema, { queries:{ articles:request } })).toThrow(ContentError)
})

test('draft grants expire at the deadline and remain constrained to their resources', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    const grant = { expiresAt: 1001, resources: [{ model: 'articles', ids: ['first'], locales: ['pl'] }] }
    expect(isDraftResourceGranted(grant, 'articles', 'first', 'pl')).toBe(true)
    expect(isDraftResourceGranted(grant, 'articles', 'other', 'pl')).toBe(false)
    expect(isDraftResourceGranted(grant, 'articles', 'first', 'en')).toBe(false)
    expect(isDraftResourceGranted(grant, 'authors', 'first', 'pl')).toBe(false)
    expect(isDraftResourceGranted(undefined, 'articles', 'first', 'pl')).toBe(false)
    expect(isDraftResourceGranted({ ...grant, expiresAt: 1000 }, 'articles', 'first', 'pl')).toBe(false)
    expect(isDraftResourceGranted({ ...grant, resources: [{ model: 'articles', ids: 'all', locales: 'all' }] }, 'articles', 'other', 'en')).toBe(true)
  } finally { clock.mockRestore() }
})

test('validated membership lists cannot be changed between cache key creation and execution', () => {
  const values = ['articles_01ma4s8p5qeqr90d7100000001']
  const expected = [...values]
  const plan = createContentQueryPlan(schema, { model: 'articles', where: { id: { in: values } } })
  values[0] = 'articles_01ma4s8p5qeqr90d7100000002'
  expect(plan.queries[0]!.where).toMatchObject({ kind: 'identity', value: expected })
})
