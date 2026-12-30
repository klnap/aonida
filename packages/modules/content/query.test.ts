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

import { compileSort, validateFindInput } from './query.js'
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
