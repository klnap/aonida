import { createContentQueryPlan } from './public/plan.js'
import { expect, test } from 'vite-plus/test'
import { whereFieldNames } from '../auth/field-access.js'
import { compileReadWhere, compileWhere, includesMissingLocale } from './query.js'

const field = (name, dataType) => ({ name, path: name, type: dataType === 'string' ? 'text' : dataType, dataType })
const model = { id: 'item', localization: 'none', fields: [field('weight', 'number'), field('retired', 'boolean'), field('title', 'string')] }

test('read groups retain zero and false and expose every nested field to authorization', () => {
  const input = { or: [{ weight: { gte: 0, lt: 12 } }, { not: { retired: { eq: false } } }] }
  expect([...whereFieldNames(input, model.fields)]).toEqual(['weight', 'retired'])
  expect(compileReadWhere(model, input)).toMatchObject({
    kind: 'or',
    predicates: [
      { kind: 'and', predicates: [{ value: 0 }, { value: 12 }] },
      { kind: 'not', predicates: [{ value: false }] },
    ],
  })
  expect(() => compileWhere(model, input)).toThrow(/unknown field/)
  expect(() => compileReadWhere(model, { not: { weight: { gt: '0' } } })).toThrow(/where.not.weight.gt/)
})

test('legacy not fields keep their ordinary operator and field access semantics', () => {
  const legacy = { ...model, fields: [field('not', 'boolean')] }
  const input = { not: { eq: false } }
  expect(compileReadWhere(legacy, input)).toEqual(compileWhere(legacy, input))
  expect([...whereFieldNames(input, legacy.fields)]).toEqual(['not'])
  expect(() => compileReadWhere(legacy, { not: { retired: { eq: true } } })).toThrow()
})

test('rejects invalid branches, non-JSON input and excessive work before traversal', () => {
  const cycle = {}
  cycle.not = cycle
  for (const where of [
    cycle, { not: {} }, { not: [] }, { not: null }, { or: [] }, { and: [{}] },
    { or: [{ weight: { eq: 0 } }, { not: { removed: { eq: 1 } } }] },
    { weight: { contains: 1 } }, { weight: { eq: undefined } }, { title: { eq: () => 'x' } },
    { weight: { in: Array(1001).fill(1) } }, { title: { contains: 'ę'.repeat(33000) } },
    { or: Array(700).fill({ retired: { eq: false } }) },
    JSON.parse('{"__proto__":{}}'),
  ]) expect(() => compileReadWhere(model, where)).toThrow()
  expect(() => [...whereFieldNames(cycle, model.fields)]).toThrow(/bounded/)
  expect(compileReadWhere(model, {})).toBeUndefined()
})

test('read authorization rejects a restricted branch even under nested negation', async () => {
  const { authorizeApplicationDocument } = await import('../auth/application-documents.js')
  const actor = {
    type: 'user', id: 'editor', superAdmin: false,
    permissions: ['documents:read', 'model.item:read', 'field.item.title:read'],
  }
  const visible = { title: { eq: 'shown' } }
  for (const method of ['find', 'count']) {
    const authorize = where => authorizeApplicationDocument(method, { model: model.id, where }, actor, [model])
    expect(() => authorize({ not: visible })).not.toThrow()
    expect(() => authorize({ or: [visible, { not: { weight: { gt: 0 } } }] })).toThrow(/cannot filter/)
  }
})

test('negating translation existence includes absent locales only at odd depth', () => {
  const localized = { ...model, localization: 'document', publishing: true }
  for (const eq of ['exists', 'published']) {
    const rule = { not: { $translation: { eq } } }
    expect(includesMissingLocale(compileReadWhere(localized, rule))).toBe(true)
    expect(includesMissingLocale(compileReadWhere(localized, { not: rule }))).toBe(false)
  }
  expect(() => compileReadWhere(model, { or: [{ not: { removed: { eq: 0 } } }] }))
    .toThrow('where.or[0].not.removed')
})

const visible = { public: true, filter: ['equals'] }
const reference = (name, hasMany) => ({ ...field(name, 'relationship'), hasMany, relationTo: 'item', content: visible })
const related = { ...model, singleton: false, contentPublic: true, fields: [
  { ...field('title', 'string'), content: visible }, reference('children', true), reference('parent', false),
  { ...reference('mixed', true), type: 'polymorphicRelationship', targets: ['item', 'other'] },
] }
const compile = where => compileReadWhere(related, where, 'draft', () => ({ model: related, visibility: { stage: 'draft' } }))

test('document and public planners retain the same quantified boundaries', () => {
  for (const quantifier of ['some', 'none', 'every']) {
    const where = { children: { [quantifier]: { title: { eq: 'Gold' } } } }
    const plan = createContentQueryPlan({ version: 1, models: [related] }, { model: 'item', where })
    expect(plan.queries[0].where).toMatchObject({ kind: 'quantifier', quantifier })
    expect(compile(where)).toMatchObject({ kind: 'reference', quantifier, field: 'children', predicates: [{ path: ['title'], value: 'Gold' }] })
  }
  expect(compile({ parent: { eq: 'doc_01arz3ndektsv4rrffq69g5fav' } })).toMatchObject({ kind: 'condition' })
  expect(compile({ children: { some: { parent: { title: { eq: 'Gold' } } } } })).toMatchObject({ predicates: [{ field: 'parent' }] })
})

test('rejects invalid reference inputs and keeps record grants closed', () => {
  const match = { title: { eq: 'Gold' } }
  for (const value of [{}, match, { some: match, none: match }, { every: {} }, { some: [] }])
    expect(() => compile({ children: value })).toThrow(/where.children/)
  expect(() => compile({ mixed: { some: match } })).toThrow(/Polymorphic/)
  expect(() => compile({ parent: { parent: { parent: { parent: match } } } })).toThrow(/depth/)
  const cycle = { children: {} }
  cycle.children.some = cycle
  expect(() => compile(cycle)).toThrow(/bounded/)
  expect(() => compileWhere(related, { children: { some: match } })).toThrow()
})
