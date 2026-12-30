import { compileLifecycle } from 'aonida/models/lifecycle'
import { expect, test } from 'vite-plus/test'
import { formatQuerySource, parseQuerySource, variableNames, QuerySyntaxError } from './syntax.js'
import { examples, validateQuery } from './validation.js'
import { publicQuerySchema } from '../../public/query-presets.js'
import { createContentQueryPlan } from '../../public/plan.js'
import { ContentError } from '../../public/types.js'

const text = (name) => ({
  name,
  path: name,
  type: 'text',
  dataType: 'string',
  localized: false,
  content: { public: true, filter: ['equals', 'in', 'exists'], sort: true },
})
const relation = (name, hasMany) => ({
  ...text(name),
  type: 'relationship',
  dataType: 'relationship',
  relationTo: 'people',
  hasMany,
})
const model = (id, fields, singleton = false) => ({
  id,
  fields,
  singleton,
  contentPublic: true,
  publishing: true,
  lifecycle: compileLifecycle({ drafts: true }, { singleton }),
  localization: 'none',
})
const schema = {
  version: 1,
  models: [
    model('news', [
      text('slug'),
      relation('author', false),
      relation('reviewers', true),
      { ...text('body'), type: 'richText', content: { public: true } },
      {
        ...text('sections'),
        type: 'blocks',
        content: { public: true },
        blocks: [{ id: 'quote', fields: [text('caption')] }],
      },
      { ...text('internal'), content: { public: false } },
    ]),
    model('people', [text('name')]),
    model('settings', [text('title')], true),
    { ...model('private', [text('email')]), contentPublic: false },
  ],
}
const visible = publicQuerySchema(schema, true, { locales: ['en', 'pl'] })

test('formatting preserves comments and structural variables without interpreting their text as code', () => {
  const source =
    '{ // browse\n model:"news", where:{slug:{in:$slugs}}, pagination:{mode:"page",limit:$size}, }'
  const variables = '{slugs:["a", "b", "$size"],size:2}'
  const formatted = formatQuerySource(source, 'query')
  expect(formatted).toContain('// browse')
  expect(variableNames(variables)).toEqual(['slugs', 'size'])
  expect(variableNames('{x:')).toEqual([])
  expect(JSON.parse(parseQuerySource(formatted, variables))).toEqual({
    model: 'news',
    where: { slug: { in: ['a', 'b', '$size'] } },
    pagination: { mode: 'page', limit: 2 },
  })
  expect(JSON.parse(parseQuerySource('{a: [-1, null, false, true]}', '{}'))).toEqual({
    a: [-1, null, false, true],
  })
})

test('duplicate keys, executable expressions and oversized variable expansions fail before dispatch', () => {
  for (const source of [
    '{a:1,"a":2}',
    '{a:fn()}',
    '{a:1+2}',
    '{a:[,]}',
    '{a:1e400}',
    '{a:$missing}',
    '{a:{constructor:1}}',
    '{["key"]:true}',
    '{a:true} {}',
    '[]',
    '{a:' + '['.repeat(25) + ']'.repeat(25) + '}',
  ])
    expect(() => parseQuerySource(source, '{}'), source).toThrow(QuerySyntaxError)
  expect(() => parseQuerySource('{a:$x}', JSON.stringify({ x: 'ż'.repeat(8200) }))).toThrow('limit')
  expect(() =>
    parseQuerySource('{a:[$x,$x,$x,$x,$x]}', JSON.stringify({ x: 'a'.repeat(14000) })),
  ).toThrow('limit')
  expect(() => parseQuerySource('{a:[$x,$x]}', JSON.stringify({ x: Array(510).fill(1) }))).toThrow(
    'limit',
  )
})

test('public schema examples remain executable and never recommend hidden fields or models', () => {
  expect(visible.models.map((m) => m.id)).toEqual(['news', 'people', 'settings'])
  expect(visible.models[0].fields.map((f) => f.name)).not.toContain('internal')
  const choices = examples(visible)
  expect(choices.map((c) => c.name)).toEqual(
    expect.arrayContaining(['variables', 'composite', 'cursor', 'relationship', 'lookup']),
  )
  for (const { source, variables } of choices) {
    const input = JSON.parse(parseQuerySource(source, variables ?? '{}'))
    validateQuery(input, visible)
    expect(createContentQueryPlan(schema, input).queries.map((q) => q.model.id)).toEqual(
      input.queries ? ['news', 'settings', 'news'] : [input.model],
    )
  }
  expect(examples({ ...visible, cursor: false }).some((item) => item.name === 'cursor')).toBe(false)
})

test('relationship filters, block projections and nested limits survive planning', () => {
  const input = {
    model: 'news',
    select: {
      id: true,
      body: { toc: true },
      sections: { $on: { quote: { caption: true } } },
      reviewers: { name: true, $sort: '-name', $limit: 2, $where: { name: { equals: 'Ada' } } },
    },
    where: {
      and: [
        { reviewers: { some: { name: { equals: 'Ada' } } } },
        { not: { slug: { in: ['old', null] } } },
      ],
    },
    pagination: { mode: 'page', page: 5001, limit: 20, total: true },
  }
  validateQuery(input, visible)
  const [plan] = createContentQueryPlan(schema, input).queries
  expect(plan.pagination).toMatchObject(input.pagination)
  expect(plan.where.kind).toBe('and')
  expect(plan.projection.fields).toEqual(
    expect.arrayContaining([expect.objectContaining({ limit: 2 })]),
  )
  expect(() =>
    createContentQueryPlan(schema, { ...input, pagination: { mode: 'page', limit: 100 } }),
  ).toThrow(/budget/)
})

test('editor and server both reject unauthorized projections, invalid operators and out-of-budget pages', () => {
  const bad = [
    ['badModel', { model: 'private' }],
    ['badField', { select: { internal: true } }],
    ['badField', { select: { author: { email: true } } }],
    ['badSelection', { select: { author: { $limit: 1, id: true } } }],
    ['badSelection', { select: { body: { html: true } } }],
    ['badField', { select: { sections: { $on: { other: { caption: true } } } } }],
    ['badPagination', { select: { reviewers: { id: true, $limit: 101 } } }],
    ['badFilter', { where: { id: { in: ['wrong'] } } }],
    ['badOperator', { where: { reviewers: { name: { equals: 'A' } } } }],
    ['badFilter', { where: { slug: { exists: 1 } } }],
    ['badOperator', { where: { slug: { gt: 'x' } } }],
    ['badFilter', { where: { slug: { in: [] } } }],
    ['badSort', { sort: 'author.name' }],
    ['badPagination', { pagination: { mode: 'page', page: 1002, limit: 100 } }],
    ['badPagination', { pagination: { mode: 'cursor', after: 'ż'.repeat(1025) } }],
    ['invalidQuery', { operation: 'count', select: { id: true } }],
    ['invalidQuery', { operation: 'findById', id: 'invalid' }],
    ['queryBudget', { where: { or: Array(101).fill({ slug: { equals: 'item' } }) } }],
  ]
  for (const [code, patch] of bad) {
    const input = { model: 'news', ...patch }
    expect(() => validateQuery(input, visible), JSON.stringify(patch)).toThrow(code)
    expect(() => createContentQueryPlan(schema, input), JSON.stringify(patch)).toThrow(ContentError)
  }
  for (const input of [
    { queries: {} },
    { queries: { bad: { model: 'news', draft: true } } },
    { queries: { 'bad key': { model: 'news' } } },
    { queries: { a: { queries: {} } } },
  ]) {
    expect(() => validateQuery(input, visible)).toThrow()
    expect(() => createContentQueryPlan(schema, input)).toThrow(ContentError)
  }
})

test('Playground preserves exact numeric filter strings through parsing and server planning', () => {
  const numeric = (name, type) => ({
    ...text(name),
    type,
    dataType: type,
    content: { public: true, filter: ['in', 'gte', 'equals'] },
  })
  const prices = {
    version: 1,
    models: [model('prices', [numeric('cost', 'decimal'), numeric('serial', 'bigInteger')])],
  }
  const schema = publicQuerySchema(prices, true, { locales: ['en'] })
  for (const where of [
    { cost: { gte: '-123.4500' } },
    { serial: { in: ['9007199254740993', '+42', null] } },
    { and: [{ cost: { in: ['0.25', '10', null] } }, { serial: { equals: '-1' } }] },
  ]) {
    const query = JSON.parse(
      parseQuerySource('{model:"prices",where:$filter}', JSON.stringify({ filter: where })),
    )
    expect(query.where).toEqual(where)
    expect(createContentQueryPlan(prices, query).queries).toHaveLength(1)
    expect.soft(() => validateQuery(query, schema)).not.toThrow()
  }
  for (const where of [
    { serial: { equals: 1 } },
    { cost: { in: ['1', 1.25] } },
    { serial: { equals: '1.0' } },
    { cost: { gte: '1e2' } },
  ]) {
    const query = { model: 'prices', where }
    expect(() => createContentQueryPlan(prices, query)).toThrow(ContentError)
    expect(() => validateQuery(query, schema)).toThrow('badFilter')
  }
})

test('array limits and media selections follow the server projection contract', () => {
  const structured = (name, type) => ({
    ...text(name),
    type,
    dataType: type,
    content: { public: true },
    fields: [text('caption')],
  })
  const collection = {
    version: 1,
    models: [
      model('stories', [
        structured('rows', 'array'),
        structured('summary', 'group'),
        {
          ...text('cover'),
          type: 'assetUsage',
          dataType: 'json',
          content: { public: true, media: ['alt'] },
        },
      ]),
    ],
  }
  const exposed = publicQuerySchema(collection, true, { locales: ['en'] })
  for (const select of [
    { rows: { $limit: 1, caption: true }, cover: { alt: true } },
    { summary: { caption: true }, cover: true },
  ]) {
    const query = { model: 'stories', select }
    expect(createContentQueryPlan(collection, query).queries).toHaveLength(1)
    expect.soft(() => validateQuery(query, exposed)).not.toThrow()
  }
  for (const select of [
    { rows: { $limit: 0, caption: true } },
    { rows: { $limit: 1 } },
    { rows: { $sort: 'caption', caption: true } },
    { rows: { $where: { caption: { equals: 'x' } }, caption: true } },
    { summary: { $limit: 1, caption: true } },
    { cover: { url: true } },
    { cover: { alt: false } },
    { cover: {} },
  ]) {
    const query = { model: 'stories', select }
    expect(() => createContentQueryPlan(collection, query), JSON.stringify(select)).toThrow(
      ContentError,
    )
    expect.soft(() => validateQuery(query, exposed), JSON.stringify(select)).toThrow()
  }
})

test('Playground preserves hierarchy order and limits traversal independently from selection depth', () => {
  const tree = { version: 1, models: [{ ...model('topics', [text('title')]), hierarchy: true }] }
  const exposed = publicQuerySchema(tree, true, { locales: ['en'] })
  const traversal = (depth) =>
    Array.from({ length: depth }).reduce((select) => ({ parent: select }), { id: true })
  const predicate = { title: { equals: 'A' } }
  for (const select of [
    { children: { id: true, $limit: 1, $where: predicate } },
    { descendants: { title: true, $where: predicate }, ancestors: { id: true } },
    traversal(4),
  ]) {
    const query = { model: 'topics', select }
    expect(createContentQueryPlan(tree, query).queries).toHaveLength(1)
    validateQuery(query, exposed)
  }
  for (const select of [
    { children: { id: true, $sort: 'title' } },
    { descendants: { id: true, $sort: '-title' } },
    { ancestors: { title: true, $limit: 1 } },
    { ancestors: { id: true, $where: predicate } },
    { parent: { id: true, $limit: 1 } },
    traversal(5),
  ]) {
    const query = { model: 'topics', select }
    expect(() => createContentQueryPlan(tree, query)).toThrow(ContentError)
    expect.soft(() => validateQuery(query, exposed), JSON.stringify(select)).toThrow()
  }
})

test('sort fields cannot repeat in opposite directions at either query level', () => {
  for (const patch of [
    { sort: ['slug', '-slug'] },
    { sort: ['slug:nulls-first', '-slug:nulls-last'] },
    { sort: 'slug:nulls-first:nulls-last' },
    { sort: 'slug:nulls-other' },
    { select: { reviewers: { name: true, $sort: ['-name', 'name'] } } },
  ]) {
    const query = { model: 'news', ...patch }
    expect(() => createContentQueryPlan(schema, query)).toThrow(ContentError)
    expect.soft(() => validateQuery(query, visible)).toThrow('badSort')
  }
})

test('Playground accepts null ordering suffixes in either sort direction', () => {
  const articles = { version: 1, models: [model('articles', [text('title')])] }
  const exposed = publicQuerySchema(articles, true, { locales: ['en'] })

  for (const [sort, direction, nulls] of [
    ['title:nulls-first', 'asc', 'first'],
    ['title:nulls-last', 'asc', 'last'],
    ['-title:nulls-first', 'desc', 'first'],
    ['-title:nulls-last', 'desc', 'last'],
  ]) {
    const query = { model: 'articles', sort }
    expect(createContentQueryPlan(articles, query).queries[0]?.sort[0]).toMatchObject({
      path: ['title'],
      direction,
      nulls,
    })
    expect(() => validateQuery(query, exposed)).not.toThrow()
  }
})
