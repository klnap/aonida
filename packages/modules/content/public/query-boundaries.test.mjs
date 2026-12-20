import { expect, test } from 'vite-plus/test'
import { createContentQueryPlan } from './plan.js'

const content = { public: true, filter: ['equals', 'in', 'gte'], sort: true }
const field = (name, type = 'text', extra = {}) => ({
  name,
  path: name,
  type,
  dataType: type === 'text' ? 'string' : type,
  content,
  ...extra,
})
const model = { singleton: false, contentPublic: true, localization: 'none', orderable: true }
const topics = { ...model, id: 'topics', hierarchy: true, path: {}, fields: [field('title')] }
const children = [field('caption'), field('notes', 'text', { content: { public: false } })]
const news = {
  ...model,
  id: 'news',
  fields: [
    field('headline'),
    field('topic', 'relationship', { relationTo: 'topics', inverse: 'articles' }),
    field('starts', 'datetime'),
    field('day', 'date'),
    field('sequence', 'bigInteger', { precision: 18, minValue: '0', maxValue: '9007199254740993' }),
    field('amount', 'decimal', { precision: 6, scale: 2, minValue: '-1.10', maxValue: '99.99' }),
    field('hero', 'assetUsage', { content: { public: true, media: ['url', 'alt'] } }),
    field('slides', 'array', { fields: children }),
    field('sections', 'blocks', { blocks: [{ id: 'quote', fields: children }] }),
  ],
}
const plan = (input, schema = { models: [news, topics] }) =>
  createContentQueryPlan(schema, { model: 'news', select: { id: true }, ...input }).queries[0]
const invalid = { status: 400, code: 'INVALID_REQUEST' }
test('manual ranking accepts only public direct or declared inverse sources and excludes field sort', () => {
  const contextId = 'doc_01ar8z5nr9rdqag8m75zcdr001'
  const order = { scope: 'context', contextId, relationship: 'topic' }
  expect(plan({ order }).order).toEqual({ ...order, relationship: 'out:news:topic' })
  expect(plan({ model: 'topics', order: { ...order, relationship: 'news.topic' } }).order).toEqual({
    ...order,
    relationship: 'in:news:topic',
  })
  expect(plan({ order: { scope: 'global' } }).order).toEqual({ scope: 'global' })
  for (const bad of [
    { scope: 'global', contextId },
    { ...order, contextId: 'bad id' },
    { ...order, extra: true },
  ]) {
    expect(() => plan({ order: bad })).toThrow(expect.objectContaining(invalid))
  }
  expect(() => plan({ order, sort: 'headline' })).toThrow(expect.objectContaining(invalid))
  expect(() => plan({ order: { ...order, relationship: 'headline' } })).toThrow(
    expect.objectContaining({ code: 'INVALID_ORDER' }),
  )
  expect(() => plan({ order }, { models: [{ ...news, orderable: false }, topics] })).toThrow(
    expect.objectContaining({ code: 'INVALID_ORDER' }),
  )
})
test('hierarchy paths, bounded descendants and inverse subtree filters retain distinct traversal rules', () => {
  const select = {
    path: true,
    parent: true,
    descendants: { title: true, $where: { title: { equals: 'World' } }, $limit: 3 },
    articles: { scope: 'subtree', headline: true, $sort: 'headline', $limit: 2 },
  }
  const query = plan({
    model: 'topics',
    operation: 'findOne',
    where: { path: { equals: '/news' } },
    select,
  })
  expect(query.where).toMatchObject({ kind: 'hierarchy-path', value: '/news' })
  expect(query.projection.fields).toMatchObject([
    { hierarchyOperation: 'path' },
    { hierarchyOperation: 'parent' },
    { hierarchyOperation: 'descendants', limit: 3, where: { value: 'World' } },
    { hierarchyOperation: 'inverse', hierarchyScope: 'subtree', limit: 2, target: { id: 'news' } },
  ])
  expect(
    plan({ where: { topic: { subtree: { title: { equals: 'World' } } } } }).where,
  ).toMatchObject({
    kind: 'hierarchy-relation',
    target: { id: 'topics' },
  })
  for (const selection of [
    { path: { id: true } },
    { ancestors: { id: true, $limit: 1 } },
    { children: { id: true, $sort: 'title' } },
    { children: { scope: 'subtree', id: true } },
  ]) {
    expect(() => plan({ model: 'topics', select: selection })).toThrow(
      expect.objectContaining(invalid),
    )
  }
  expect(() =>
    plan(
      { model: 'topics', select: { articles: true } },
      { models: [topics, { ...news, contentPublic: false }] },
    ),
  ).toThrow(expect.objectContaining({ code: 'INVALID_SELECTION' }))
})
test('array and block selections omit internal fields and narrow the media property allowlist', () => {
  const query = plan({
    operation: 'findOne',
    select: { slides: { $limit: 2, caption: true }, sections: true, hero: { alt: true } },
  })
  expect(query.projection.fields).toMatchObject([
    { limit: 2, projection: { fields: [{ name: 'caption' }] } },
    { blocks: { quote: { fields: [{ name: 'caption' }] } } },
    { media: ['alt'] },
  ])
  for (const select of [
    { hero: { filename: true } },
    { hero: { url: false } },
    { slides: { caption: true, $sort: 'caption' } },
    { sections: { caption: true } },
  ]) {
    expect(() => plan({ select })).toThrow(expect.objectContaining(invalid))
  }
  for (const select of [
    { slides: { notes: true } },
    { sections: { $on: { quote: { notes: true } } } },
  ]) {
    expect(() => plan({ select })).toThrow(expect.objectContaining({ code: 'INVALID_SELECTION' }))
  }
})
test('date and exact numeric filters validate every member without truncation or clock normalization', () => {
  for (const [name, valid, rejected] of [
    [
      'starts',
      '2024-02-29T23:59:59.123456+05:30',
      [
        '2024-02-29T12:00:00',
        '2024-02-29T24:00:00Z',
        '2023-02-29T10:00:00Z',
        '2024-02-29T00:00:00+16:00',
      ],
    ],
    ['day', '2024-02-29', ['0000-01-01', '2025-02-29', '2024-04-31']],
    ['sequence', '9007199254740993', ['9007199254740994', '-1', 42]],
    ['amount', '-1.10', ['-1.11', '100.00', '1.001']],
  ]) {
    const where = (values) => ({ [name]: { in: values } })
    expect(plan({ where: where([valid]) }).where).toMatchObject({ value: [valid] })
    for (const value of rejected)
      expect(() => plan({ where: where([valid, value]) })).toThrow(expect.objectContaining(invalid))
  }
})

test('public search rejects plural selectors even alongside a valid target', () => {
  expect(() => plan({ search: 'design', models: ['topics'] })).toThrow('Unknown query option')
})
