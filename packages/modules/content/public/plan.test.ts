import { describe, expect, test, vi } from 'vite-plus/test'
import type { CompiledField, CompiledModel, CompiledSchema } from 'aonida/models/schema'
import { createContentQueryPlan, isDraftResourceGranted } from './plan.js'
import { ContentError, type ContentFieldAccess } from './types.js'

const text = (
  name: string,
  access: ContentFieldAccess,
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
  idPrefix: 'aut',
  lifecycle: { drafts: { autosave: false }, revisions: false },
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
  idPrefix: 'art',
  lifecycle: { drafts: { autosave: false }, revisions: false },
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

const schemaWithTitleAccess = (access: ContentFieldAccess): CompiledSchema => ({
  ...schema,
  models: schema.models.map(model => model.id === 'articles'
    ? { ...model, fields: model.fields.map(field => field.name === 'title' ? text('title', access) : field) }
    : model),
})

describe('Content query relationship planning', () => {
  test('normalizes canonical page, cursor, and disabled pagination requests', () => {
    expect(createContentQueryPlan(schema, { model: 'articles' }).queries[0]?.pagination).toMatchObject({
      mode: 'page', page: 1, limit: 20, offset: 0, total: false,
    })
    expect(createContentQueryPlan(schema, { model: 'articles', pagination: { page: 2, limit: 5, total: true } }).queries[0]?.pagination)
      .toMatchObject({ mode: 'page', page: 2, limit: 5, offset: 5, total: true })
    expect(createContentQueryPlan(schema, { model: 'articles', pagination: { mode: 'cursor', before: 'opaque' } }).queries[0]?.pagination)
      .toMatchObject({ mode: 'cursor', before: 'opaque', limit: 20 })
    expect(createContentQueryPlan(schema, { model: 'authors', pagination: false }).queries[0]?.pagination).toMatchObject({ mode: 'off' })
  })

  test('plans the shared ascending and descending null-order sort matrix', () => {
    const cases: { sort: string; direction: 'asc' | 'desc'; nulls?: 'first' | 'last' }[] = [
      { sort: 'title', direction: 'asc' },
      { sort: '-title', direction: 'desc' },
      { sort: 'title:nulls-first', direction: 'asc', nulls: 'first' },
      { sort: 'title:nulls-last', direction: 'asc', nulls: 'last' },
      { sort: '-title:nulls-first', direction: 'desc', nulls: 'first' },
      { sort: '-title:nulls-last', direction: 'desc', nulls: 'last' },
    ] as const

    for (const { sort, direction, nulls } of cases) {
      expect(createContentQueryPlan(schema, { model: 'articles', sort }).queries[0]?.sort[0]).toMatchObject({
        path: ['title'], direction, ...(nulls ? { nulls } : {}),
      })
    }
  })

  test('rejects unknown or repeated null-order suffixes', () => {
    for (const sort of [
      'title:nulls-middle',
      'title:nulls-first:nulls-last',
      'title:nulls-last:nulls-first',
      ['title:nulls-first', '-title:nulls-last'],
    ]) {
      expect(() => createContentQueryPlan(schema, { model: 'articles', sort })).toThrow(
        expect.objectContaining({ code: 'INVALID_SORT' }),
      )
    }
  })

  test('rejects pagination bounds and unknown options', () => {
    for (const pagination of [
      { page: 0 }, { limit: 0 }, { limit: 101 }, { page: Number.MAX_SAFE_INTEGER },
      { mode: 'cursor', after: 'a', before: 'b' }, { includeTotal: true },
    ]) {
      expect(() => createContentQueryPlan(schema, { model: 'articles', pagination })).toThrow(ContentError)
    }
  })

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

  test('rejects nested filters when the relationship target model is removed', () => {
    const articlesOnly: CompiledSchema = { ...schema, models: [article] }

    expect(() => createContentQueryPlan(articlesOnly, {
      operation: 'find',
      model: 'articles',
      where: { author: { name: { equals: 'Ada' } } },
    })).toThrow(expect.objectContaining({ code: 'INVALID_FILTER' }))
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

test('rejects a public field request when only its matching capability is removed', () => {
  const original = schemaWithTitleAccess({ public: true, filter: ['equals', 'contains'], sort: true })
  const selectTitle = { model: 'articles', select: { title: true } }
  const filterTitle = { model: 'articles', where: { title: { contains: 'A' } } }
  const sortTitle = { model: 'articles', sort: 'title' }

  expect(() => createContentQueryPlan(original, selectTitle)).not.toThrow()
  expect(() => createContentQueryPlan(original, filterTitle)).not.toThrow()
  expect(() => createContentQueryPlan(original, sortTitle)).not.toThrow()

  expect(() => createContentQueryPlan(
    schemaWithTitleAccess({ public: true, filter: ['equals', 'contains'], sort: false }),
    sortTitle,
  )).toThrow(expect.objectContaining({ code: 'INVALID_SORT' }))
  expect(() => createContentQueryPlan(
    schemaWithTitleAccess({ public: true, filter: ['equals'], sort: true }),
    filterTitle,
  )).toThrow(expect.objectContaining({ code: 'INVALID_FILTER' }))
  expect(() => createContentQueryPlan(
    schemaWithTitleAccess({ public: false, filter: ['equals', 'contains'], sort: true }),
    selectTitle,
  )).toThrow(expect.objectContaining({ code: 'INVALID_SELECTION' }))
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
