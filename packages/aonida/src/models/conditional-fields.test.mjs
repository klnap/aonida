import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../application/app-services.js'
import { splitAndValidateDocument } from '../../../modules/content/validation.js'

function compile(...fields) {
  return compileAppSchema({
    models: [
      {
        id: 'survey',
        localization: 'field',
        fields: [{ name: 'region', type: 'text' }, ...fields],
      },
    ],
  }).models[0].fields
}
const validate = (fields, data) =>
  splitAndValidateDocument(fields, data, {
    complete: true,
    defaults: true,
    respectConditions: true,
  })
const invalid = expect.objectContaining({ code: 'INVALID_FIELD' })
const choices = (...values) => values.map((value) => ({ value, label: value.toUpperCase() }))
const optionsFrom = {
  field: 'region',
  choices: { eu: choices('rail', 'air', 'road'), island: choices('sea', 'air') },
}
const travel = {
  type: 'multiSelect',
  name: 'travel',
  optionsFrom,
  minSelections: 1,
  maxSelections: 2,
}

test('dynamic choices accept shared options but enforce the current sibling, uniqueness and bounds', () => {
  const fields = compile(travel)
  for (const region of ['eu', 'island'])
    expect(validate(fields, { region, travel: ['air'] }).document).toEqual({
      region,
      travel: ['air'],
    })
  expect(validate(fields, { region: 'island', travel: ['sea', 'air'] }).document.travel).toEqual([
    'sea',
    'air',
  ])
  for (const [region, travel] of [
    ['eu', ['sea']],
    ['island', ['rail']],
    ['eu', ['air', 'air']],
    ['eu', []],
    ['eu', ['rail', 'air', 'road']],
    ['other', ['sea']],
  ]) {
    expect(() => validate(fields, { region, travel })).toThrow(
      expect.objectContaining({
        code: 'INVALID_OPERATION',
        validation: expect.objectContaining({ path: 'document.travel' }),
      }),
    )
  }
})
test('invalid choices and cross-scope dependencies fail before the editor can be opened', () => {
  for (const bad of [
    { field: 'missing', choices: optionsFrom.choices },
    { field: 'region', choices: { eu: choices('rail', 'rail') } },
    { field: 'region', choices: { eu: [] } },
  ]) {
    expect(() => compile({ ...travel, optionsFrom: bad })).toThrow(invalid)
  }
  for (const config of [
    { localized: true },
    { minSelections: 3 },
    { maxSelections: 0 },
    { defaultValue: ['space'] },
    { defaultValue: [] },
  ]) {
    expect(() => compile({ ...travel, ...config })).toThrow(invalid)
  }
})
const explanation = (condition) => ({
  type: 'text',
  name: 'reason',
  localized: true,
  required: true,
  admin: { condition },
})
test('conditional localized requirements respect root values while validating supplied input', () => {
  const fields = compile(explanation({ field: '$root.region', in: ['eu', 'island'] }))
  expect(validate(fields, { region: 'other' }).locale).toEqual({})
  expect(validate(fields, { region: 'eu', reason: 'Conference' }).locale).toEqual({
    reason: 'Conference',
  })
  expect(() => validate(fields, { region: 'island' })).toThrow(
    expect.objectContaining({ validation: expect.objectContaining({ reason: 'required' }) }),
  )
  expect(() => validate(fields, { region: 'other', reason: 42 })).toThrow(
    expect.objectContaining({ code: 'INVALID_OPERATION' }),
  )
})
test('conditions reject non-JSON values, ambiguous comparisons and nonexistent paths', () => {
  const cycle = {}
  cycle.self = cycle
  for (const condition of [
    { field: 'region', equals: 'eu', in: ['eu'] },
    { field: 'region', in: [] },
    { field: 'region', notIn: [{ n: Infinity }] },
    { field: 'region', equals: cycle },
    { field: 'region', equals: new Date(0) },
    { field: 'region.name', equals: 'eu' },
    { field: 'region', unknown: 'eu' },
  ]) {
    expect(() => compile(explanation(condition))).toThrow(invalid)
  }
})
test('bounded identifiers reject malformed patterns at configuration and invalid values at write time', () => {
  const code = (pattern) => compile({ type: 'text', name: 'code', pattern })
  const fields = code('^[A-Z]{2,4}-EU$')
  for (const value of ['AB-EU', 'ABCD-EU'])
    expect(validate(fields, { code: value }).document.code).toBe(value)
  for (const value of ['A-EU', 'ABCDE-EU', 'XX-US'])
    expect(() => validate(fields, { code: value })).toThrow(
      expect.objectContaining({ code: 'INVALID_OPERATION' }),
    )
  for (const pattern of [
    '[a-z',
    '[z-a]',
    'abc{4097}',
    '^a+b+$',
    '(abc)',
    'a{4,2}',
    'a'.repeat(257),
  ])
    expect(() => code(pattern)).toThrow(invalid)
})

test('dynamic single choices validate the current selection even without a static option list', () => {
  const fields = compile({ type: 'select', name: 'mode', optionsFrom })
  expect(validate(fields, { region: 'eu', mode: 'rail' }).document.mode).toBe('rail')
  expect(() => validate(fields, { region: 'island', mode: 'rail' })).toThrow(
    expect.objectContaining({ validation: expect.objectContaining({ reason: 'invalidOption' }) }),
  )
})
test('multi-choice defaults cannot contain duplicates that would prevent a first write', () => {
  const settings = { type: 'checkboxGroup', name: 'activities', options: choices('run', 'swim') }
  const fields = compile({ ...settings, defaultValue: ['run', 'swim'] })
  expect(validate(fields, {}).document.activities).toEqual(['run', 'swim'])
  expect(() => compile({ ...settings, defaultValue: 'run' })).toThrow(invalid)
  expect(() => compile({ ...settings, defaultValue: ['run', 'run'] })).toThrow(invalid)
})

test('checks condition operators, paths, cycles and depth before activation', () => {
  const required = condition => ({ type: 'text', name: 'reason', required: condition })
  for (const condition of [
    { field: 'unknown', exists: true }, { field: 'region', greaterThan: 2 },
    { and: [] }, { field: 'region', exists: 1 },
  ]) expect(() => compile(required(condition))).toThrow(invalid)
  const tree = {}
  tree.not = tree
  expect(() => compile(required(tree))).toThrow(invalid)
  expect(() => compile(required({ field: 'other', exists: true }),
    { name: 'other', type: 'text', admin: { readOnly: { field: 'reason', exists: true } } })).not.toThrow()
  expect(() => compile(required({ field: 'reason', exists: false }))).not.toThrow()
})

test('composes sibling and root comparisons without treating zero or false as missing', async () => {
  const { comparisons, conditionValue, evaluateCondition } = await import('../contracts/dashboard/field-condition.js')
  const tree = { and: [
    { field: 'count', greaterThanOrEqual: 0 },
    { field: 'count', lessThan: 2 },
    { field: 'enabled', exists: true },
    { or: [{ field: '$root.category', contains: 'car' }, { field: 'count', greaterThan: 10 }] },
    { not: { field: 'enabled', equals: true } },
  ] }
  expect(comparisons(tree)).toHaveLength(6)
  const check = (count, enabled) => evaluateCondition(tree, leaf => conditionValue(leaf, { count, enabled }, { category: 'cars' }))
  expect(check(0, false)).toBe(true)
  expect(check(2, false)).toBe(false)
  expect(check(0, null)).toBe(false)
  expect(check(0, true)).toBe(false)
})
