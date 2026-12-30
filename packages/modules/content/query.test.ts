import { expect, test } from 'vite-plus/test'
import { validatePage } from './query.js'

test('resolves default and boundary pagination inputs', () => {
  expect(validatePage(undefined, undefined)).toEqual({ page: 1, limit: 20, offset: 0 })
  expect(validatePage(3, 100)).toEqual({ page: 3, limit: 100, offset: 200 })
  expect(validatePage(Number.MAX_SAFE_INTEGER, 1)).toEqual({
    page: Number.MAX_SAFE_INTEGER, limit: 1, offset: Number.MAX_SAFE_INTEGER - 1,
  })
})

test.each([[0, 20], [1.5, 20], [NaN, 20], [1, 0], [1, 101], [1, 1.5], [Number.MAX_SAFE_INTEGER, 2]])(
  'rejects invalid pagination (%s, %s)', (page, limit) => {
    expect(() => validatePage(page, limit)).toThrow()
  },
)

test('rejects an unsafe page even when subtracting one produces a safe offset', () => {
  expect(() => validatePage(Number.MAX_SAFE_INTEGER + 1, 1)).toThrow('page must be a positive integer')
})

test('reports the supported-range failure when only the offset overflows', () => {
  expect(() => validatePage(Number.MAX_SAFE_INTEGER, 2)).toThrow('pagination offset exceeds the supported range')
})

import { compileReadWhere, compileSort, validateFindInput, validateStoredPredicate } from './query.js'
import type { CompiledModel } from 'aonida/models/schema'

const model: CompiledModel = {
  idPrefix: 'aut', lifecycle: { drafts: false, revisions: false },
  id: 'authors', singleton: false, publishing: false, contentPublic: true, localization: 'none',
  fields: [{ name: 'name', path: 'name', type: 'text', dataType: 'string', localized: false,
    required: false, unique: false, trackChanges: true }],
}

test('local ordering normalizes scalar and composite specifications before attaching an id tie-breaker', () => {
  const id = { path: ['id'], direction: 'asc', localized: false }
  expect(compileSort(model)).toEqual([{ path: ['createdAt'], direction: 'desc', localized: false }, id])
  expect(compileSort(model, 'name:nulls-first')).toEqual([
    { path: ['name'], direction: 'asc', localized: false, nulls: 'first' }, id,
  ])
  expect(compileSort(model, ['-name:nulls-last', 'id'])).toEqual([
    { path: ['name'], direction: 'desc', localized: false, nulls: 'last' }, id,
  ])
  expect(() => compileSort(model, '')).toThrow('non-empty')
  expect(() => compileSort(model, 'name:nulls-middle')).toThrow('unknown field')
  expect(() => compileSort(model, 'unknown')).toThrow('unknown field')
})

test('legacy list options cannot silently bypass pagination or localization validation', () => {
  for (const extra of [{ page: 1 }, { limit: 5 }]) {
    expect(() => validateFindInput(model, { model: model.id, ...extra })).toThrow('Use pagination')
  }
  expect(() => validateFindInput(model, { model: model.id, translation: 'published' })).toThrow('publishing model')
  expect(() => validateFindInput(model, { model: model.id, allLocales: true })).toThrow('localization')
  expect(() => validateFindInput(model, { model: model.id, publication: 'draft' })).toThrow('working status')
  expect(() => validateFindInput(model, { model: model.id, pagination: false })).not.toThrow()
})

test('validates stored predicates against the current model fields and operators', () => {
  const current: CompiledModel = {
    ...model,
    fields: [
      ...model.fields,
      { name: 'weight', path: 'weight', type: 'number', dataType: 'number', localized: false,
        required: false, unique: false, trackChanges: true },
      { name: 'secret', path: 'secret', type: 'text', dataType: 'string', localized: false,
        required: false, unique: false, trackChanges: true, sensitive: true },
    ],
  }
  const predicate = { and: [{ weight: { gte: 10 } }, { name: { contains: 'editorial' } }] }

  expect(validateStoredPredicate(current, predicate)).toBe(predicate)
  expect(() => validateStoredPredicate(current, { or: [{ retired: { eq: true } }] }))
    .toThrow('unknown field "retired" on model "authors" at where.or[0].retired')
  expect(() => validateStoredPredicate(current, { weight: { contains: '10' } }))
    .toThrow('contains is only supported for string fields')
  expect(() => validateStoredPredicate(current, { secret: { eq: 'private' } }))
    .toThrow('Sensitive fields cannot be filtered or sorted.')
  expect(() => validateStoredPredicate(current, { weight: { equals: 10 } }))
    .toThrow('unknown operator "equals" at where.weight')
})

test('rejects empty or malformed stored predicates instead of treating them as match-all', () => {
  expect(() => validateStoredPredicate(model, {})).toThrow('at least one condition')
  expect(() => validateStoredPredicate(model, { or: [{}] })).toThrow('cannot be empty')
  expect(() => validateStoredPredicate(model, { model: 'authors', where: { name: { eq: 'A' } } }))
    .toThrow('where.model must contain operator conditions')
})

test('stored system ID predicates require valid document IDs through relations and negation', () => {
  const related: CompiledModel = { ...model, fields: [{ ...model.fields[0]!, name: 'name', path: 'name' }] }
  const owner: CompiledModel = {
    ...model,
    id: 'articles',
    fields: [{ name: 'authors', path: 'authors', type: 'relationship', dataType: 'relationship',
      relationTo: 'authors', hasMany: true, localized: false, required: false, unique: false, trackChanges: true }],
  }
  const resolve = () => ({ model: related, visibility: { stage: 'draft' as const } })
  const valid = 'authors_01h455vb4pex5vsknk084sn02q'

  expect(validateStoredPredicate(owner, { authors: { some: { id: { eq: valid } } } }, resolve)).toBeDefined()
  expect(() => validateStoredPredicate(owner, { authors: { some: { id: { eq: 'invalid' } } } }, resolve))
    .toThrow('where.authors.some.id.eq must use valid document IDs')
  expect(() => validateStoredPredicate(owner, { not: { authors: { some: { id: { in: [valid, 'invalid'] } } } } }, resolve))
    .toThrow('where.not.authors.some.id.in must use valid document IDs')
  expect(() => validateStoredPredicate(owner, { authors: { some: { not: { id: { ne: 'invalid' } } } } }, resolve))
    .toThrow('where.authors.some.not.id.ne must use valid document IDs')
  expect(() => compileReadWhere(owner, { authors: { some: { id: { eq: 'invalid' } } } }, undefined, resolve)).not.toThrow()
})

test('stored direct references recheck target availability even under negation', () => {
  const owner: CompiledModel = {
    ...model, id: 'articles',
    fields: [{ name: 'author', path: 'author', type: 'relationship', dataType: 'relationship',
      relationTo: 'authors', localized: false, required: false, unique: false, trackChanges: true }],
  }
  const predicate = { not: { author: { eq: 'authors_01h455vb4pex5vsknk084sn02q' } } }
  const available = () => ({ model, visibility: { stage: 'draft' as const } })
  expect(validateStoredPredicate(owner, predicate, available)).toBe(predicate)
  expect(() => validateStoredPredicate(owner, predicate)).toThrow('where.not.author')
  expect(() => validateStoredPredicate(owner, predicate, () => { throw new Error('Target disabled') }))
    .toThrow('Target disabled')
  const wrongTarget = () => ({ ...available(), model: owner })
  expect(() => validateStoredPredicate(owner, predicate, wrongTarget)).toThrow('where.not.author')
  expect(() => validateStoredPredicate(owner, { author: { name: { eq: 'A' } } }, wrongTarget))
    .toThrow('where.author')
  const protectedOwner: CompiledModel = { ...owner, fields: [{ ...owner.fields[0]!, sensitive: true }] }
  expect(() => validateStoredPredicate(protectedOwner, predicate, () => { throw new Error('Unexpected resolution') }))
    .toThrow('Sensitive fields cannot be filtered')
  expect(validateStoredPredicate(owner, predicate, available)).toBe(predicate)
  expect(() => compileReadWhere(owner, predicate)).not.toThrow()
})
